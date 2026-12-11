"""Exercise hosted agents end to end against real Codex in the Podman runtime.

The other suites use a scripted harness, which can't notice a broken worker image,
a changed Codex protocol or instructions the model misreads. This one runs a few
short, low-effort turns through the real path: image build, Codex login, model
catalogue, skills, tools and the Rally CLI inside the container.

It needs Podman, built binaries (`cargo build`), a PostgreSQL admin URL and a Codex
login, and costs a handful of model turns, so it runs locally rather than in CI:

    RALLY_TEST_ADMIN_URL=postgresql://rally:rally@127.0.0.1:5433/postgres python3 tests/live.py

The login defaults to the development server's (`.rally-dev/codex/auth.json`, from
`just dev-setup`). Set RALLY_LIVE_AUTH to use another credential file and
RALLY_LIVE_MODEL to pick a model instead of the catalogue's default.
"""

import json
import os
import pathlib
import secrets
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request

import rally_config
from integration import BIN, EMAIL, OWNER, PASSWORD, ROOT, free_port, wait

TURN_TIMEOUT = 300
MARKER = "LIVE-OK"


class Live:
    def __init__(self, root, database):
        self.root = root
        port = free_port()
        self.url = f"http://127.0.0.1:{port}"
        self.data = root / "data"
        auth = pathlib.Path(os.environ.get("RALLY_LIVE_AUTH", ROOT / ".rally-dev/codex/auth.json"))
        if not auth.is_file():
            sys.exit(f"No Codex login at {auth}. Run `just dev-setup` or set RALLY_LIVE_AUTH.")
        self.env = {
            key: value
            for key, value in os.environ.items()
            if not key.startswith(("RALLY_", "CODEX_")) or key == "RALLY_LIVE_MODEL"
        }
        self.env.update(
            RALLY_BOOTSTRAP_SECRET=secrets.token_hex(16),
            RALLY_WEB_DIR=str(ROOT / "web/dist"),
            DATABASE_URL=database,
        )
        config = rally_config.write(
            root / "rally.toml",
            {
                "url": self.url,
                "listen": f"127.0.0.1:{port}",
                "data": str(self.data),
                # Workers reach the server on the host through pasta's loopback forwarding
                "engine": {"network": f"pasta:-T,{port}"},
                "runtime": {
                    "image": "localhost/rally-runtime:live",
                    "mode": "build",
                    "build": str(ROOT / "runtime"),
                },
                "harness": {
                    "config": str(ROOT / "examples/codex.toml"),
                    "credentials": str(auth),
                },
            },
        )
        self.log = open(root / "server.log", "ab")
        self.process = subprocess.Popen(
            [BIN / "rally-server", "--config", config],
            cwd=ROOT,
            env=self.env,
            stdout=self.log,
            stderr=self.log,
        )
        self.token = None

    def ready(self):
        if self.process.poll() is not None:
            raise AssertionError(self.tail())
        try:
            return urllib.request.urlopen(self.url + "/health", timeout=1).status == 200
        except OSError:
            return False

    def tail(self):
        return (self.root / "server.log").read_text()[-4000:]

    def stop(self):
        if self.process.poll() is None:
            self.process.terminate()
            self.process.wait(timeout=30)

    def req(self, op, data=None):
        headers = {"Content-Type": "application/json"}
        if self.token:
            headers["Authorization"] = "Bearer " + self.token
        path = op if op.startswith("/") else "/api/" + op
        request = urllib.request.Request(self.url + path, json.dumps(data or {}).encode(), headers)
        try:
            with urllib.request.urlopen(request, timeout=60) as response:
                return json.load(response)
        except urllib.error.HTTPError as e:
            raise AssertionError(f"{op}: {e.code} {json.load(e)}") from e

    def ask(self, thread, body):
        """Address the agent and return the finished run."""
        rid = self.req(
            "post", {"thread": thread, "body": body, "mentions": [self.agent], "confirm": True}
        )["runs"][0]

        def finished():
            run = self.req("run.show", {"run": rid})
            return run if run["status"] in {"done", "failed", "stopped"} else None

        run = wait(finished, f"Run for {body!r} never finished", TURN_TIMEOUT)
        assert run["status"] == "done", f"{body!r} {run['status']}: {run['error']}\n{self.tail()}"
        assert run["final"], f"{body!r} produced no reply"
        return run

    def tool_calls(self, run):
        """Commands and tool calls in the native thread that served a run."""
        calls = []
        for rollout in (self.data / "codex/home").glob("sessions/**/rollout-*.jsonl"):
            lines = rollout.read_text()
            if run["native_turn"] not in lines:
                continue
            for line in lines.splitlines():
                payload = json.loads(line).get("payload", {})
                if payload.get("type", "").endswith("call"):
                    calls.append(json.dumps(payload))
        return calls

    def boot(self):
        wait(self.ready, "Server never became healthy (the first image build can take minutes)", 900)
        self.token = self.req(
            "/auth/bootstrap",
            {
                "email": EMAIL,
                "password": PASSWORD,
                "name": OWNER,
                "code": self.env["RALLY_BOOTSTRAP_SECRET"],
                "cli": True,
            },
        )["token"]
        models = wait(lambda: self.req("models.list"), "Codex never reported its models", 180)
        chosen = os.environ.get("RALLY_LIVE_MODEL") or next(
            (m for m in models if m["default"]), models[0]
        )["id"]
        efforts = next((m["efforts"] for m in models if m["id"] == chosen), [])
        effort = "low" if any(e["id"] == "low" for e in efforts) else efforts[0]["id"]
        self.agent = self.req(
            "agent.create",
            {
                "name": "live",
                "model": chosen,
                "effort": effort,
                "instructions": f"End every reply with the token {MARKER} on its own line.",
            },
        )["id"]
        self.mission = self.req("mission.create", {"title": "Live runtime check"})
        print(f"Passed: image, login and catalogue ({len(models)} models, using {chosen} at {effort})")

    def greeting(self):
        run = self.ask(self.mission["thread"], "Hello!")
        assert run["final"].rstrip().endswith(MARKER), run["final"]
        calls = self.tool_calls(run)
        assert not any("SKILL.md" in call for call in calls), calls
        print("Passed: a greeting is answered directly with the agent's instructions and no skills")

    def tools(self):
        nonce = "probe-" + secrets.token_hex(4)
        self.ask(
            self.mission["thread"],
            f"Create a file named live-probe.txt in the current directory containing exactly `{nonce}`, "
            "then run `cat live-probe.txt` and confirm.",
        )
        written = self.data / "missions" / self.mission["id"] / "live-probe.txt"
        assert written.read_text().strip() == nonce, written.read_text()
        print("Passed: shell tools run in the worker and write the mission workspace")

    def recall(self):
        codename = "heron-" + secrets.token_hex(3)
        other = self.req("thread.create", {"mission": self.mission["id"], "title": "Launch logistics"})
        self.req("post", {"thread": other["id"], "body": f"The launch codename is {codename}."})
        run = self.ask(
            self.mission["thread"],
            "Another thread in this mission mentions the launch codename. Find it and tell me what it is.",
        )
        assert codename in run["final"], run["final"]
        calls = self.tool_calls(run)
        assert any(".agents/skills/rally/SKILL.md" in call for call in calls), calls
        assert any("rally " in call for call in calls), calls
        print("Passed: the agent loads the Rally skill and uses the CLI to search other threads")

    def continuity(self):
        run = self.ask(self.mission["thread"], "What was the name of the file you created earlier?")
        assert "live-probe.txt" in run["final"], run["final"]
        print("Passed: later turns continue the same native session")

    def instructions(self):
        marker = "LIVE-REVISED"
        self.req("agent.update", {"agent": self.agent, "instructions": f"End every reply with the token {marker} on its own line."})
        run = self.ask(self.mission["thread"], "Remind me which file you created earlier.")
        assert "live-probe.txt" in run["final"], run["final"]
        assert run["final"].rstrip().endswith(marker), run["final"]
        print("Passed: revised instructions reach the warm session as developer instructions")


def main():
    if not shutil.which("podman"):
        sys.exit("The live suite needs Podman")
    admin = os.environ["RALLY_TEST_ADMIN_URL"]
    name = "rally_live_" + secrets.token_hex(6)
    database = urllib.parse.urlunsplit(urllib.parse.urlsplit(admin)._replace(path="/" + name))
    subprocess.run(["psql", admin, "-X", "-q", "-c", f"CREATE DATABASE {name}"], check=True)
    started = time.monotonic()
    try:
        with tempfile.TemporaryDirectory(prefix="rally-live-") as tmp:
            live = Live(pathlib.Path(tmp), database)
            try:
                live.boot()
                live.greeting()
                live.tools()
                live.recall()
                live.continuity()
                live.instructions()
            except Exception:
                print(live.tail())
                raise
            finally:
                live.stop()
    finally:
        subprocess.run(["psql", admin, "-X", "-q", "-c", f"DROP DATABASE IF EXISTS {name}"], check=False)
    print(f"Live suite passed in {time.monotonic() - started:.0f}s")


if __name__ == "__main__":
    main()
