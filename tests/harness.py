#!/usr/bin/env python3
"""Deterministic Codex wire peer for exercising Rally's orchestration in CI."""

import json
import os
import pathlib
import shlex
import subprocess
import sys
import urllib.request

home = pathlib.Path(os.environ["CODEX_HOME"])
native = "test-thread-" + home.name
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


if "--ephemeral" in sys.argv:
    print("Planning" if "Do not use" not in sys.argv[-1] else "Planning notes")
    sys.exit(0)

for line in sys.stdin:
    item = json.loads(line)
    method = item.get("method")
    params = item.get("params", {})
    req = item.get("id")
    if method == "initialize":
        send({"id": req, "result": {"userAgent": "Rally test fixture"}})
    elif method in ("thread/start", "thread/resume", "thread/fork"):
        if params.get("model") == "unsupported-fixture":
            send({"id": req, "error": {"code": -32602, "message": "Unsupported fixture model"}})
            continue
        rollout = home / "sessions" / ("rollout-" + native + ".jsonl")
        rollout.parent.mkdir(exist_ok=True)
        if method == "thread/fork":
            source = pathlib.Path(params["path"])
            assert source.is_relative_to(home / "sessions") and source.name.startswith("rollout-")
            assert source.read_text() == "fixture rollout"
            (home / "fork-used").touch()
        rollout.write_text("fixture rollout")
        if method == "thread/resume":
            assert params["threadId"] == native
        send({"id": req, "result": {"thread": {"id": native, "turns": [], "path": str(rollout)}}})
    elif method == "model/list":
        effort = lambda e: {"reasoningEffort": e, "description": e.title()}
        send({"id": req, "result": {"nextCursor": None, "data": [
            {"model": "gpt-6.2-sol", "displayName": "GPT-6.2-Sol", "description": "Everyday work",
             "hidden": False, "isDefault": True, "defaultReasoningEffort": "medium",
             "supportedReasoningEfforts": [effort(e) for e in ("low", "medium", "high", "xhigh", "max", "ultra")]},
            {"model": "fixture-hidden", "displayName": "Hidden", "description": "", "hidden": True,
             "isDefault": False, "defaultReasoningEffort": "low", "supportedReasoningEfforts": []},
        ]}})
    elif method == "account/login/start":
        assert params["type"] == "chatgptAuthTokens"
        send({"id": req, "result": {"type": "chatgptAuthTokens"}})
    elif method == "turn/start":
        text = params["input"][0]["text"]
        instructions = params["additionalContext"]["rally_instructions"]
        assert instructions["kind"] == "application"
        (home / "developer-instructions.txt").write_text(instructions["value"])
        turn = "turn-" + os.environ["RALLY_RUN"]
        (home / "last-input.txt").write_text(text)
        (home / "last-effort.txt").write_text(params["effort"])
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
                    for k in ["MISSION_SAMPLE", "ONLY_ROLE", "CALENDAR_TOKEN"]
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
                    for k in ["MISSION_SAMPLE", "ONLY_ROLE", "CALENDAR_TOKEN"]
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
