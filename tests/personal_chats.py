"""Integration contracts for personal conversations and delegated Rally access."""

import json
import os
import pathlib
import subprocess
import tempfile


def contract(s, wait):
    api = s.req

    def create(kind, token):
        return api("mission.create", {
            "topic": "dev", "title": "Personal " + kind, "kind": kind, "agent": s.agent,
        }, token)

    def run(rid):
        return api("run.show", {"run": rid})

    def completed(rid, status="done"):
        def check():
            result = run(rid)
            if result["status"] in ("done", "stopped", "failed"):
                assert result["status"] == status, result["error"]
                return result
        return wait(check, f"{rid} did not finish")

    workspace = create("workspace", s.bob)
    mid, chat = workspace["id"], workspace["thread"]
    api("read", {"thread": chat}, denied=True)
    assert mid not in {m["id"] for m in api("mission.list")}
    def agent_targets(token=None):
        return {t["id"] for t in api("resource.privacy", {"target": s.agent}, token)["targets"]}
    assert mid not in agent_targets()
    owner = api("whoami")["id"]
    api("member.add", {"mission": mid, "principal": owner}, s.bob, denied=True)
    api("member.add", {"mission": mid, "principal": owner, "share": True}, s.bob)
    assert not api("mission.show", {"mission": mid})["private"]
    assert mid in agent_targets()
    editor = api("token.create", {"name": "Agent settings", "role": "editor", "target": s.agent})["token"]
    assert mid not in agent_targets(editor)

    active = api("post", {"thread": chat, "body": "HOLD"}, s.bob)["runs"][0]
    wait(lambda: run(active)["partial"], "Workspace chat did not start")
    for op, data in [
        ("post", {"thread": chat, "body": "reply"}),
        ("run.steer", {"run": active, "body": "steer"}),
        ("run.stop", {"run": active}),
        ("thread.model", {"thread": chat, "agent": s.agent, "model": "x", "effort": "low"}),
    ]:
        api(op, data, denied=True)
    api("run.steer", {"run": active, "body": "FINISH"}, s.bob)
    completed(active)
    assert not any(n["thread"] == chat for n in api("inbox.list"))
    assert any(n["thread"] == chat and n["reason"] == "done" for n in api("inbox.list", token=s.bob))
    api("thread.subscribe", {"thread": chat, "mode": "all"})
    api("post", {"thread": chat, "body": "Another message"}, s.bob)
    assert any(n["thread"] == chat for n in api("inbox.list"))

    mine = api("thread.fork", {"thread": chat, "title": "My fork"})["id"]
    assert api("read", {"thread": mine})["thread"]["creator"] == owner
    fork_run = api("post", {"thread": mine, "body": "Read earlier context"})["runs"][0]
    home = s.root / "data/sessions" / completed(fork_run)["session"]
    assert "Completed after steering" in (home / "last-input.txt").read_text()

    reader = api("token.create", {"name": "Fork reader", "role": "reader", "target": mine})["token"]
    assert api("read", {"thread": mine}, reader)["thread"]["id"] == mine
    api("read", {"thread": chat}, reader, denied=True)
    search_only = api("token.create", {
        "name": "Search one chat", "permission": "search", "target": mine,
    })["token"]
    hits = api("search", {"query": "Completed after steering"}, search_only)
    assert hits and all(h["thread"] == mine for h in hits)
    api("read", {"thread": mine}, search_only, denied=True)
    api("routine.create", {"name": "Missing target", "command": "true", "policy": []}, denied=True)
    api("thread.create", {"mission": mid}, reader, denied=True)
    api("access.request", {"role": "reader", "target": mine, "reason": "Context"}, denied=True)

    fresh = json.loads(s.cli("--json", "thread", "side", "--thread", mine, "--fresh"))["id"]
    assert api("read", {"thread": fresh})["messages"] == []
    posted = api("post", {"thread": fresh, "body": "Separate task", "refs": ["#" + mine]})
    fresh_run = posted["runs"][0]
    assert api("read", {"thread": fresh})["messages"][0]["links"][0]["target"] == mine
    fresh_home = s.root / "data/sessions" / completed(fresh_run)["session"]
    assert not (fresh_home / "fork-used").exists()
    assert api("thread.show", {"thread": fresh})["thread"]["archived"]

    side = api("thread.side", {"thread": mine})["id"]
    assert side not in {t["id"] for t in api("thread.list", {"mission": mid})}
    side_run = api("post", {"thread": side, "body": "HOLD side question"})["runs"][0]
    wait(lambda: run(side_run)["partial"], "Side conversation did not start")
    home = s.root / "data/sessions" / run(side_run)["session"]
    assert (home / "fork-used").exists()
    assert "Read earlier context" not in (home / "last-input.txt").read_text()
    s.stop()
    s.server()
    completed(side_run)
    assert api("thread.show", {"thread": side})["thread"]["archived"]

    page = api("thread.show", {"thread": chat, "limit": 1})
    boundary = page["messages"][0]["id"]
    earlier = api("thread.show", {"thread": chat, "limit": 1, "before": boundary})
    previous = earlier["messages"][0]["id"]
    assert json.loads(s.cli("--json", "read", chat, "--limit", "1", "--before", str(boundary)))["messages"] == earlier["messages"]
    assert previous < boundary
    assert api("thread.show", {"thread": chat, "limit": 1, "after": previous})["messages"] == page["messages"]

    titles = []
    for i, title in enumerate(["Notes", "Notes", "Notes #2"]):
        local = api("capture", {
            "mission": mid, "source": "codex", "session": str(i), "role": "user",
            "body": "Captured", "key": "first", "native_title": title,
        })
        titles.append(api("read", {"thread": local["thread"]})["thread"]["title"])
        api("post", {"thread": local["thread"], "body": "cannot write here"}, denied=True)
    assert titles == ["Notes", "Notes #2", "Notes #3"]
    api("thread.rename", {"thread": mine, "title": "Notes"}, denied=True)
    assert api("thread.show", {"thread": chat})["thread"]["title"] == "Planning"
    for title in ["Planning notes", "Planning notes #2"]:
        new = api("thread.create", {"mission": mid})["id"]
        api("post", {"thread": new, "body": "Please help me plan tomorrow"})
        wait(lambda: api("thread.show", {"thread": new})["thread"]["title"] == title,
             f"Expected generated title {title!r}")

    bot = create("bot", s.token)
    bot_chat = bot["thread"]
    api("read", {"thread": bot_chat}, s.bob, denied=True)
    api("thread.create", {"mission": bot["id"]}, denied=True)
    api("member.add", {"mission": bot["id"], "principal": s.bob_id, "share": True}, denied=True)
    token = api("token.create", {"name": "Bot reader", "role": "reader", "target": bot_chat})["token"]
    api("token.create", {"name": "Expanded"}, token, denied=True)

    def latest():
        return api("read", {"thread": bot_chat})

    def tell_bot(body):
        return api("post", {"thread": bot_chat, "body": body})["runs"][0]

    completed(tell_bot("ACCESS_FIXTURE " + s.secret))
    request = latest()["requests"][0]
    assert request["reason"] == "Read the release decision for this chat" and request["role"] == "reader"
    api("access.decide", {"request": request["id"], "decision": "thread"})
    wait(lambda: any(m["body"] == "Mission work complete." for m in latest()["messages"]),
         "Grant did not continue the conversation")
    assert any(m["source"] == "event" and "granted reader" in m["body"] for m in latest()["messages"])

    held = tell_bot("ACCESS_FIXTURE " + s.secret + " HOLD")
    wait(lambda: "Permission pending" in run(held)["partial"], "Live request not submitted")
    api("access.decide", {"request": latest()["requests"][0]["id"], "decision": "turn"})
    wait(lambda: "Access granted during turn" in run(held)["partial"], "Grant did not steer active turn")
    api("run.steer", {"run": held, "body": "FINISH"})
    completed(held)

    origin_run = tell_bot("BOT_JOB_FIXTURE " + s.agent)
    wait(lambda: any(m["body"] == "Scoped routine delivered" for m in latest()["messages"]),
         "Scoped routine did not return its side-chat result")
    routine = next(r for r in api("routine.list") if r["name"] == "Scoped delivery")
    job = api("routine.show", {"routine": routine["id"]})["jobs"][0]
    assert job["root_event"] == run(origin_run)["trigger"]

    previous_budget = api("models.settings")["loop_budget"]
    api("models.settings", {"loop_budget": 1})
    try:
        loop = api("thread.create", {"mission": mid})["id"]
        api("access.grant", {"origin": loop, "role": "reader", "target": s.secret})
        participant = api("token.create", {"name": "Loop participant", "role": "participant", "target": loop})["token"]
        def held_message():
            return api("thread.show", {"thread": loop})["held"]
        api("post", {"thread": loop, "body": f"LOOP_FIXTURE {s.agent} {s.secret}"}, participant)
        first = wait(held_message, "Dispatch did not stop at the organisation budget")
        pending = next(r for r in api("read", {"thread": loop})["runs"] if r["trigger"] == first)
        assert pending["status"] == "held"
        released = api("loop.continue", {"thread": loop, "message": first})
        assert released["id"] == first and released["runs"] == [pending["id"]]
        second = wait(held_message, "Second loop did not stop")
        assert second != first
        assert completed(pending["id"])["root_event"] == first
        api("post", {"thread": loop, "body": "Continue with a different task"})
        api("loop.continue", {"thread": loop, "message": second}, denied=True)
    finally:
        api("models.settings", {"loop_budget": previous_budget})

    options = {"thread": mine, "agent": s.agent, "effort": "low"}
    api("thread.model", dict(options, model="unsupported-fixture"))
    failed = api("post", {"thread": mine, "body": "Try the selected model"})["runs"][0]
    completed(failed, "failed")
    assert api("read", {"thread": mine})["messages"][-1]["source"] == "error"
    api("thread.model", dict(options, model="fixture-model"))
    recovered = api("post", {"thread": mine, "body": "COMPACT_FIXTURE"})["runs"][0]
    assert any(m["source"] == "event" and m["body"] == "Context compacted" for m in completed(recovered)["activity"])

    revision = api("instructions.read", {"agent": s.agent})
    completed(tell_bot("UPDATE_INSTRUCTIONS_FIXTURE"))
    api("instructions.update", dict(revision, agent=s.agent), denied=True)
    other_run = api("post", {"thread": mine, "body": "Check the new instructions"})["runs"][0]
    home = s.root / "data/sessions" / completed(other_run)["session"]
    assert "Use the new bot preference" in (home / "developer-instructions.txt").read_text()
    local_chat(s, mid)
    print("Passed: chat ownership, watches, forks, paging, titles, scope approvals, bot routines and local harnesses", flush=True)


def local_chat(s, mid):
    with tempfile.TemporaryDirectory(dir=s.root) as temp:
        root = pathlib.Path(temp)
        target = root / "explicit workspace"
        s.cli("open", mid, "--path", str(target))
        s.cli("sync", "--path", str(target))
        binary = root / "native-bin"
        binary.mkdir()
        env = dict(s.env, PATH=str(binary) + os.pathsep + s.env["PATH"], TMPDIR=str(root))
        for name in ["codex", "claude"]:
            harness = binary / name
            harness.write_text(
                "#!/usr/bin/env python3\nimport json, os, sys\n"
                "print(json.dumps([os.getcwd(), sys.argv[1:]]))\n"
            )
            harness.chmod(0o755)
            env["RALLY_LOCAL_HARNESS"] = name
            path, args = json.loads(s.cli("chat", mid, env=env))
            assert any("Use the new bot preference" in v for v in args)
            resumed, args = json.loads(s.cli("chat", mid, "--resume", "native-session-id", env=env))
            prefix = "resume" if name == "codex" else "--resume"
            assert path == resumed and path != str(target) and args[:2] == [prefix, "native-session-id"]
            assert pathlib.Path(path, ".rally/mission.json").is_file()
        denied = subprocess.run(["rally", "access", "roles"], env=env, capture_output=True)
        assert denied.returncode and b"hosted agent run" in denied.stderr
