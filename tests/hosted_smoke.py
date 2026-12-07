"""Check a real hosted harness using the offline HTTP provider in tests/provider.py."""

import json
import os
from pathlib import Path
import time
import urllib.request

base = os.environ["RALLY_URL"]
token = ""


def api(path, data):
    request = urllib.request.Request(
        base + path,
        json.dumps(data).encode(),
        {"Content-Type": "application/json", "Authorization": "Bearer " + token},
    )
    return json.load(urllib.request.urlopen(request, timeout=30))


token = api(
    "/auth/login",
    {
        "email": os.environ["RALLY_TEST_EMAIL"],
        "password": os.environ["RALLY_TEST_PASSWORD"],
        "cli": True,
    },
)["token"]
suffix = str(int(time.time()))
topic = api(
    "/api/topic.create", {"slug": "live" + suffix, "name": "Hosted runtime " + suffix}
)["slug"]
mission = api(
    "/api/mission.create", {"topic": topic, "title": "Verify native runtime continuity"}
)["id"]
git_origin = os.environ.get("RALLY_TEST_GIT_ORIGIN")
if git_origin:
    connection = api(
        "/api/connection.create",
        {
            "name": "Smoke forge " + suffix,
            "host": git_origin,
            "username": "alice",
            "token": "alice-fixture",
        },
    )
    attached = api(
        "/api/repo.add",
        {
            "mission": mission,
            "name": "project",
            "branch": "main",
            "remote": git_origin + "/project.git",
            "connection": connection["id"],
            "confirm": True,
        },
    )
    assert attached[0]["status"]["state"] == "current", attached[0]["status"]

agent = api(
    "/api/agent.create",
    {
        "name": "runtime-" + suffix,
        "model": "gpt-6-luna",
        "instructions": "Reply concisely.",
    },
)["id"]


def set_secret(target, key, value, previous=None):
    previous = previous or {}
    return api(
        "/api/secrets.apply",
        {
            "target": target,
            "changes": {
                key: {
                    "value": value,
                    "base": previous.get("checksum"),
                    "source": previous.get("source"),
                }
            },
        },
    )[key]


mission_secret = set_secret(mission, "MISSION_SMOKE_TOKEN", "first")
set_secret(agent, "AGENT_SMOKE_TOKEN", "agent")
session = None
for message in [
    "RALLY_WORKSPACE_PROBE: verify a workspace edit.",
    "RALLY_FOLLOWUP_PROBE: verify the updated mission environment.",
]:
    rid = api(
        "/api/post",
        {
            "thread": mission,
            "body": message + (" RALLY_GIT_PROBE" if git_origin else ""),
            "mentions": [agent],
            "confirm": True,
            "silent": True,
        },
    )["runs"][0]
    for _ in range(100):
        run = api("/api/run.show", {"run": rid})
        if run["status"] in {"failed", "stopped", "done"}:
            assert run["status"] == "done", run["error"]
            assert "container runtime verified" in run["partial"], run["partial"]
            if session:
                assert session == run["session"]
            if "RALLY_TEST_WORKSPACES" in os.environ:
                path = (
                    Path(os.environ["RALLY_TEST_WORKSPACES"])
                    / mission
                    / "rally-probe.txt"
                )
                assert path.read_text() == (
                    "verified-second" if session else "verified-first"
                )
            if session is None:
                api("/api/agent.update", {"agent": agent, "instructions": "RALLY_REVISED_PREFERENCE"})
                set_secret(mission, "MISSION_SMOKE_TOKEN", "second", mission_secret)
            session = run["session"]
            break
        time.sleep(0.7)
    else:
        raise AssertionError("Hosted turn timed out")
assert all(
    "RALLY_WORKSPACE_PROBE" not in m["body"]
    for m in api("/api/read", {"thread": mission})["messages"]
)
side = api("/api/thread.side", {"thread": mission})["id"]
rid = api("/api/post", {"thread": side, "body": "RALLY_NATIVE_FORK_PROBE", "mentions": [agent]})["runs"][0]
for _ in range(100):
    result = api("/api/run.show", {"run": rid})
    if result["status"] in {"done", "failed", "stopped"}:
        assert result["status"] == "done", result["error"]
        assert result["final"] == "Native fork verified.", result["final"]
        assert api("/api/thread.show", {"thread": side})["thread"]["archived"]
        break
    time.sleep(0.7)
else:
    raise AssertionError("Native fork timed out")
print("Passed: real Codex turns, revised instructions and a native side conversation with the offline provider")
