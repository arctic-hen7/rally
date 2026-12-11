#!/usr/bin/env python3
"""Deterministic Codex peer for exercising Rally's orchestration in CI.

As `app-server` it plays the shared harness: it keeps native threads and forwards each turn to the
environment Rally attaches over WebSocket. As `exec-server` it plays one run's environment and
runs the fixture behaviour below with that run's own variables, credentials and workspace.
"""

import base64
import itertools
import json
import os
import pathlib
import shlex
import socket
import subprocess
import sys
import threading
import urllib.parse
import urllib.request
import uuid

native = None
turn = ""
active = False


def send(value):
    print(json.dumps(value), flush=True)


def emit(method, params):
    send({"method": method, "params": params})


def delta(text):
    emit("item/agentMessage/delta", {"threadId": native, "turnId": turn, "delta": text})


def finish(text):
    global active
    delta(text)
    emit(
        "item/completed",
        {
            "item": {
                "type": "agentMessage",
                "id": turn,
                "phase": "final_answer",
                "text": text,
            }
        },
    )
    emit("turn/completed", {"turn": {"id": turn, "status": "completed"}})
    active = False


def probe(query):
    request = urllib.request.Request(
        os.environ["RALLY_URL"] + "/api/search",
        json.dumps({"query": query}).encode(),
        {
            "Content-Type": "application/json",
            "Authorization": "Bearer " + os.environ["RALLY_TOKEN"],
        },
    )
    with urllib.request.urlopen(request) as response:
        return sorted({item["mission"] for item in json.load(response) if query in item["body"]})


class Socket:
    """A minimal WebSocket client for the relay Rally serves to its harness."""

    def __init__(self, url):
        parts = urllib.parse.urlsplit(url)
        self.sock = socket.create_connection((parts.hostname, parts.port))
        key = base64.b64encode(os.urandom(16)).decode()
        self.sock.sendall(
            f"GET {parts.path} HTTP/1.1\r\nHost: {parts.netloc}\r\nUpgrade: websocket\r\n"
            f"Connection: Upgrade\r\nSec-WebSocket-Key: {key}\r\nSec-WebSocket-Version: 13\r\n\r\n".encode()
        )
        self.file = self.sock.makefile("rb")
        status = self.file.readline()
        assert b" 101 " in status, status
        while self.file.readline() not in (b"\r\n", b""):
            pass
        self.lock = threading.Lock()

    def write(self, value, opcode=1):
        data = json.dumps(value).encode() if opcode == 1 else value
        size = len(data)
        if size < 126:
            length = bytes([0x80 | size])
        elif size < 65536:
            length = bytes([0x80 | 126]) + size.to_bytes(2, "big")
        else:
            length = bytes([0x80 | 127]) + size.to_bytes(8, "big")
        mask = os.urandom(4)
        masked = bytes(b ^ mask[i % 4] for i, b in enumerate(data))
        with self.lock:
            self.sock.sendall(bytes([0x80 | opcode]) + length + mask + masked)

    def read(self):
        while True:
            head = self.file.read(2)
            if len(head) < 2:
                return None
            opcode, size = head[0] & 0x0F, head[1] & 0x7F
            if size == 126:
                size = int.from_bytes(self.file.read(2), "big")
            elif size == 127:
                size = int.from_bytes(self.file.read(8), "big")
            data = self.file.read(size)
            if opcode == 1:
                return json.loads(data)
            if opcode == 8:
                return None
            if opcode == 9:
                self.write(data, 10)


def serve():
    """Plays the shared harness, recording each native thread under its home."""
    home = pathlib.Path(os.environ["CODEX_HOME"])

    def lifecycle(event):
        with (home / "harness.log").open("a") as log:
            log.write(event + "\n")

    lifecycle("start")
    lock = threading.Lock()
    urls, threads, sockets, bound, pending, loaded = {}, {}, {}, {}, {}, set()
    ids = itertools.count(10_000)

    def reply(value):
        with lock:
            print(json.dumps(value), flush=True)

    def relay(env):
        while (message := sockets[env].read()) is not None:
            thread = bound[env]
            if message.get("method") == "fixture/run":
                (home / "runs").mkdir(exist_ok=True)
                (home / "runs" / message["params"]["run"]).write_text(thread)
                continue
            if "method" in message:
                message.setdefault("params", {}).setdefault("threadId", thread)
                if "id" in message:
                    request = next(ids)
                    pending[request] = (env, message["id"])
                    message["id"] = request
            reply(message)

    def forward(thread, item):
        env = threads[thread]
        if env not in sockets:
            bound[env] = thread
            sockets[env] = Socket(urls[env])
            threading.Thread(target=relay, args=(env,), daemon=True).start()
        sockets[env].write(item)

    for line in sys.stdin:
        item = json.loads(line)
        method = item.get("method")
        params = item.get("params", {})
        req = item.get("id")
        if method is None:
            if req in pending:
                env, original = pending.pop(req)
                sockets[env].write(dict(item, id=original))
        elif method == "initialize":
            reply({"id": req, "result": {"userAgent": "Rally test fixture"}})
        elif method == "account/login/start":
            assert params["type"] == "chatgptAuthTokens"
            reply({"id": req, "result": {"type": "chatgptAuthTokens"}})
        elif method == "model/list":
            effort = lambda e: {"reasoningEffort": e, "description": e.title()}
            reply({"id": req, "result": {"nextCursor": None, "data": [
                {"model": "gpt-6.2-sol", "displayName": "GPT-6.2-Sol", "description": "Everyday work",
                 "hidden": False, "isDefault": True, "defaultReasoningEffort": "medium",
                 "supportedReasoningEfforts": [effort(e) for e in ("low", "medium", "high", "xhigh", "max", "ultra")]},
                {"model": "fixture-hidden", "displayName": "Hidden", "description": "", "hidden": True,
                 "isDefault": False, "defaultReasoningEffort": "low", "supportedReasoningEfforts": []},
            ]}})
        elif method == "environment/add":
            urls[params["environmentId"]] = params["execServerUrl"]
            reply({"id": req, "result": {}})
        elif method in ("thread/start", "thread/resume", "thread/fork"):
            if params.get("model") == "unsupported-fixture":
                reply({"id": req, "error": {"code": -32602, "message": "Unsupported fixture model"}})
                continue
            if params.get("ephemeral"):
                assert params["environments"] == []
                thread = "ephemeral-" + uuid.uuid4().hex
                reply({"id": req, "result": {"thread": {"id": thread, "turns": []}}})
                continue
            thread = params["threadId"] if method == "thread/resume" else "test-thread-" + uuid.uuid4().hex[:12]
            state = home / "threads" / thread
            state.mkdir(parents=True, exist_ok=True)
            rollout = home / "sessions" / ("rollout-" + thread + ".jsonl")
            rollout.parent.mkdir(exist_ok=True)
            if method == "thread/fork":
                source = pathlib.Path(params["path"])
                assert source.is_relative_to(home / "sessions") and source.name.startswith("rollout-")
                assert source.read_text() == "fixture rollout"
                (state / "fork-used").touch()
            if method == "thread/resume":
                # Codex reattaches a loaded thread and keeps its old settings
                assert thread not in loaded, "Resumed a thread that was still loaded"
                assert pathlib.Path(params["path"]) == rollout
            rollout.write_text("fixture rollout")
            # Like Codex, a thread takes developer instructions only when it starts
            if method == "thread/start":
                (state / "developer-instructions.txt").write_text(params.get("developerInstructions") or "")
            else:
                assert "developerInstructions" not in params
            threads[thread] = (params.get("environments") or [{}])[0].get("environmentId")
            loaded.add(thread)
            reply({"id": req, "result": {"thread": {"id": thread, "turns": [], "path": str(rollout)}}})
        elif method == "thread/settings/update":
            threads[params["threadId"]] = params["environments"][0]["environmentId"]
            reply({"id": req, "result": {}})
        elif method == "thread/unsubscribe":
            loaded.discard(params["threadId"])
            reply({"id": req, "result": {"status": "unsubscribed"}})
        elif method == "thread/loaded/list":
            reply({"id": req, "result": {"data": sorted(loaded), "nextCursor": None}})
        elif method == "turn/start" and params["threadId"].startswith("ephemeral-"):
            thread = params["threadId"]
            reply({"id": req, "result": {"turn": {"id": "turn-" + thread}}})
            text = "Planning" if "Do not use" not in params["input"][0]["text"] else "Planning notes"
            reply({"method": "item/completed", "params": {"threadId": thread, "item": {
                "type": "agentMessage", "id": "answer", "text": text}}})
            reply({"method": "turn/completed", "params": {"threadId": thread, "turn": {
                "id": "turn-" + thread, "status": "completed"}}})
        elif method == "turn/start":
            thread = params["threadId"]
            threads[thread] = params["environments"][0]["environmentId"]
            revision = (params.get("additionalContext") or {}).get("rally_instructions")
            if revision:
                assert revision["kind"] == "application"
                (home / "threads" / thread / "developer-instructions.txt").write_text(revision["value"])
            (home / "threads" / thread / "last-input.txt").write_text(params["input"][0]["text"])
            (home / "threads" / thread / "last-effort.txt").write_text(params["effort"])
            forward(thread, item)
        elif method == "turn/steer":
            forward(params["threadId"], item)
        elif method == "turn/interrupt":
            reply({"id": req, "result": {}})
        elif req is not None:
            reply({"id": req, "error": {"code": -32601, "message": "Unsupported fixture method"}})
    lifecycle("stop")


if "app-server" in sys.argv:
    # The shared harness receives the operator's harness settings and none of agent work's
    assert os.environ.get("HARNESS_SAMPLE") == "harness", "Missing harness environment"
    assert "WORKER_SAMPLE" not in os.environ, "The harness received agent environment"
    serve()
    sys.exit(0)

# The environment of one run, reached over Rally's relay
send({"method": "fixture/run", "params": {"run": os.environ["RALLY_RUN"]}})

for line in sys.stdin:
    item = json.loads(line)
    method = item.get("method")
    params = item.get("params", {})
    req = item.get("id")
    if method == "turn/start":
        native = params["threadId"]
        text = params["input"][0]["text"]
        turn = "turn-" + os.environ["RALLY_RUN"]
        send({"id": req, "result": {"turn": {"id": turn}}})
        if text == "We got interrupted, continue":
            finish("Continued in the same native session.")
        elif "ASYNC_CARD" in text.rsplit("### Addressed by", 1)[-1]:
            emit(
                "item/completed",
                {
                    "item": {
                        "type": "agentMessage",
                        "id": "ask-colour",
                        "text": "Pick a highlight.",
                        "questions": [
                            {"title": "Which colour?", "options": ["Amber", "Blue"]}
                        ],
                    }
                },
            )
            finish("I can continue once you choose.")
        elif "<send_user_message_question_reply>" in text:
            assert (
                '"questionItemId":"ask-colour"' in text and '"answer":"Amber"' in text
            )
            finish("Applied the queued answer.")
        elif "UPDATE_INSTRUCTIONS_FIXTURE" in text.rsplit("### Addressed by", 1)[-1]:
            role = json.loads(subprocess.check_output(["rally", "--json", "instructions", "read"]))
            subprocess.run([
                "rally", "instructions", "update", "--revision", str(role["revision"]),
                "--instructions", role["instructions"] + "\nUse the new bot preference",
            ], check=True, stdout=subprocess.DEVNULL)
            finish("Updated.")
        elif "ACCESS_FIXTURE " in text.rsplit("### Addressed by", 1)[-1]:
            resource = text.rsplit("ACCESS_FIXTURE ", 1)[1].split()[0]
            request = ["rally", "access", "request", "--target", resource]
            invalid = subprocess.run([*request, "--reason", "Missing role"], capture_output=True)
            assert invalid.returncode != 0
            subprocess.run([*request, "--role", "reader", "--reason", "Read the release decision for this chat"],
                           check=True, stdout=subprocess.DEVNULL)
            if "HOLD" in text.rsplit("### Addressed by", 1)[-1]:
                active = True
                delta("Permission pending. ")
            else:
                finish("Waiting for the release decision.")
        elif "COMPACT_FIXTURE" in text.rsplit("### Addressed by", 1)[-1]:
            emit("item/completed", {"item": {"id": "compact", "type": "contextCompaction"}})
            emit("thread/compacted", {"threadId": native, "turnId": turn})
            finish("Compacted.")
        elif "BOT_JOB_FIXTURE " in text.rsplit("### Addressed by", 1)[-1]:
            agent = text.rsplit("BOT_JOB_FIXTURE ", 1)[1].split()[0]
            create = ["rally", "--json", "routine", "create"]
            too_broad = json.dumps([{"target": "*", "actions": ["post"]}])
            denied = subprocess.run([*create, "--name", "Too broad", "--command", "true", "--policy", too_broad],
                                    capture_output=True)
            assert denied.returncode != 0
            select_id = shlex.quote('import sys,json; print(json.load(sys.stdin)["id"])')
            command = (
                f'side=$(rally --json thread side --thread "$RALLY_THREAD" | python3 -c {select_id})'
                f' && rally post --thread "$side" --mention {shlex.quote(agent)} --body "SIDE_RESULT_FIXTURE $RALLY_THREAD"'
            )
            job = json.loads(subprocess.check_output([*create, "--name", "Scoped delivery", "--command", command]))
            subprocess.run(["rally", "routine", "trigger", "--routine", job["id"]], stdout=subprocess.DEVNULL, check=True)
            finish("Scheduled scoped delivery.")
        elif "SIDE_RESULT_FIXTURE " in text.rsplit("### Addressed by", 1)[-1]:
            dest = text.rsplit("SIDE_RESULT_FIXTURE ", 1)[1].split()[0]
            subprocess.run(["rally", "post", "--thread", dest, "--body", "Scoped routine delivered"],
                           stdout=subprocess.DEVNULL, check=True)
            finish("Delivered.")
        elif "LOOP_FIXTURE " in text.rsplit("### Addressed by", 1)[-1]:
            agent, other = text.rsplit("LOOP_FIXTURE ", 1)[1].split()[:2]
            # Releasing the loop preserves the dispatcher's restriction to the original chat
            read = subprocess.run(["rally", "read", other], capture_output=True)
            assert read.returncode != 0 and b"Access denied" in read.stderr, "Unexpected cross-mission read"
            subprocess.run(["rally", "post", "--mention", agent, "--body", f"LOOP_FIXTURE {agent} {other}"],
                           stdout=subprocess.DEVNULL, check=True)
            finish("")
        elif "ROUTING_FIXTURE " in text.rsplit("### Addressed by", 1)[-1]:
            from git_routing import worker_probe

            data, _ = json.JSONDecoder().raw_decode(text.rsplit("ROUTING_FIXTURE ", 1)[-1])
            finish(worker_probe(data))
        elif "GIT_MISSION_PROBE" in text.rsplit("### Addressed by", 1)[-1]:
            subprocess.run(
                [
                    "git",
                    "-C",
                    "project",
                    "push",
                    "origin",
                    "HEAD:refs/heads/mission-probe",
                ],
                check=True,
            )
            finish("Mission Git access verified.")
        elif "CHECK_ENV" in text.rsplit("### Addressed by", 1)[-1]:
            finish(
                "scope="
                + ",".join(
                    os.environ.get(k, "")
                    for k in ["MISSION_SAMPLE", "ONLY_ROLE", "CALENDAR_TOKEN", "HARNESS_SAMPLE", "WORKER_SAMPLE"]
                )
            )
        elif "HOLD" in text.rsplit("### Addressed by", 1)[-1]:
            active = True
            delta("Working. ")
            if "QUESTION" in text.rsplit("### Addressed by", 1)[-1]:
                emit("item/agentMessage/delta", {"delta": "Reviewing scope. "})
                send(
                    {
                        "id": 500,
                        "method": "item/tool/requestUserInput",
                        "params": {
                            "isBlocking": False,
                            "questions": [
                                {
                                    "id": "scope",
                                    "question": "Which scope?",
                                    "options": [{"label": "Small"}],
                                }
                            ],
                        },
                    }
                )
        else:
            finish("Mission work complete.")
    elif method == "turn/steer":
        send({"id": req, "result": {"turnId": turn}})
        text = params["input"][0]["text"]
        if "CHECK_ENV" in text:
            finish(
                "scope="
                + ",".join(
                    os.environ.get(k, "")
                    for k in ["MISSION_SAMPLE", "ONLY_ROLE", "CALENDAR_TOKEN", "HARNESS_SAMPLE", "WORKER_SAMPLE"]
                )
            )
        if "REFRESH_AUTH" in text:
            send(
                {
                    "id": 800,
                    "method": "account/chatgptAuthTokens/refresh",
                    "params": {"reason": "unauthorized"},
                }
            )
        if "granted reader" in text:
            delta("Access granted during turn. ")
        if "PROBE" in text:
            delta("Sources=" + ",".join(probe("privatebudgetmarker")) + "; ")
        if "FINISH" in text:
            finish("Completed after steering.")
    elif req == 500 and "result" in item:
        delta("Question answered. ")
    elif req == 800 and "result" in item:
        assert item["result"]["accessToken"] == "refreshed-test-access"
        finish("Refreshed worker credential.")
    elif req == 800:
        # Codex fails the turn when its client cannot renew the login
        emit("turn/completed", {"turn": {"id": turn, "status": "failed", "error": item["error"]}})
