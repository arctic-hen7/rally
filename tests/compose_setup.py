"""Verify installation setup with the same podman-compose resolver used at startup."""

import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import tomllib

import yaml


root = Path(__file__).resolve().parents[1]
env = {k: v for k, v in os.environ.items() if not k.startswith(("RALLY_", "COMPOSE_"))}
with tempfile.TemporaryDirectory(prefix="rally setup ") as tmp:
    checkout = Path(tmp)
    shutil.copy(root / "compose.yml", checkout)
    shutil.copytree(root / "examples", checkout / "examples")

    def setup():
        subprocess.run(
            ["sh", root / "scripts/setup-compose.sh"], cwd=checkout, env=env, check=True
        )

    def compose():
        result = subprocess.run(
            ["podman-compose", "-p", "rally_setup_test", "config"],
            cwd=checkout,
            env=env,
            capture_output=True,
            text=True,
        )
        result.check_returncode()
        return yaml.safe_load(result.stdout)["services"]["server"]

    setup()
    config = checkout / "config"
    settings = tomllib.loads((config / "rally.toml").read_text())
    assert settings["engine"]["data"] == str(checkout / ".rally-data")
    assert settings["harness"]["config"] == "codex.toml"
    assert (config / "codex.toml").read_bytes() == (checkout / "examples/codex.toml").read_bytes()
    server = compose()
    mounts = {v.split(":")[1]: v.split(":")[0] for v in server["volumes"] if isinstance(v, str)}
    assert (checkout / mounts["/etc/rally"]).resolve() == config.resolve()
    assert mounts["/var/lib/rally"] == settings["engine"]["data"]
    assert "RALLY_HOST_DATA" not in server["environment"]

    edited = (config / "rally.toml").read_text().replace("localhost:8787", "rally.example.test")
    (config / "rally.toml").write_text(edited)
    (config / "codex.toml").unlink()
    dotenv = (checkout / ".env").read_bytes()
    setup()
    assert (config / "rally.toml").read_text() == edited
    assert (config / "codex.toml").exists() and (checkout / ".env").read_bytes() == dotenv
    print("Passed fresh setup, matching config and mounts, and repeat setup preserving edits")
