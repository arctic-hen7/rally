"""Verify each ref's build plan and that published artifacts take its version from the ref."""

import json
import os
from pathlib import Path
import shutil
import subprocess
import tarfile
import tempfile
import tomllib

root = Path(__file__).resolve().parents[1]


def run_plan(checkout, ref, check=True):
    outputs = checkout.parent / "outputs"
    outputs.write_text("")
    env = dict(os.environ, GITHUB_REF=ref, GITHUB_REPOSITORY="Example/Rally", GITHUB_OUTPUT=str(outputs))
    result = subprocess.run(["python3", root / "scripts/build-plan.py"], cwd=checkout, env=env, check=check)
    return result.returncode, dict(line.split("=", 1) for line in outputs.read_text().splitlines())


def plan(checkout, ref):
    return run_plan(checkout, ref)[1]


def git(checkout, *args):
    return subprocess.run(
        ["git", "-c", "user.name=Rally", "-c", "user.email=rally@example.test", "-c", "commit.gpgSign=false", *args],
        cwd=checkout, check=True, capture_output=True, text=True,
    ).stdout.strip()


def assert_stamped(checkout, version, original_lock):
    packages = tomllib.loads((checkout / "Cargo.lock").read_text())["package"]
    assert {p["name"]: p["version"] for p in packages if "source" not in p} == {
        "rally-cli": version, "rally-server": version,
    }
    assert [p for p in packages if "source" in p] == [p for p in original_lock if "source" in p]
    subprocess.run(
        ["cargo", "package", "--locked", "--no-verify", "--allow-dirty", "-p", "rally-cli", "--target-dir", "target"],
        cwd=checkout, check=True,
    )
    with tarfile.open(checkout / f"target/package/rally-cli-{version}.crate") as archive:
        manifest = archive.extractfile(f"rally-cli-{version}/Cargo.toml")
        assert tomllib.load(manifest)["package"]["version"] == version


with tempfile.TemporaryDirectory() as tmp:
    checkout = Path(tmp) / "rally"
    checkout.mkdir()
    for file in ("Cargo.toml", "Cargo.lock", "LICENSE-MIT", "LICENSE-APACHE"):
        shutil.copy(root / file, checkout)
    for directory in ("src", "docs", "runtime"):
        shutil.copytree(root / directory, checkout / directory)
    git(checkout, "init", "--quiet", "--initial-branch", "main")
    git(checkout, "add", ".")
    git(checkout, "commit", "--quiet", "--message", "first")
    git(checkout, "commit", "--quiet", "--allow-empty", "--message", "second")
    original_manifest = (checkout / "Cargo.toml").read_text()
    original_lock = tomllib.loads((checkout / "Cargo.lock").read_text())["package"]

    assert plan(checkout, "refs/heads/feature") == {"channel": "none"}
    assert plan(checkout, "refs/tags/other") == {"channel": "none"}
    assert (checkout / "Cargo.toml").read_text() == original_manifest
    assert run_plan(checkout, "refs/tags/vnext", check=False)[0] != 0

    edge = plan(checkout, "refs/heads/main")
    version = f"0.0.0-edge.2.g{git(checkout, 'rev-parse', 'HEAD')[:7]}"
    assert edge["channel"] == "edge"
    assert edge["version"] == version
    assert edge["tags"] == f"v{version} edge"
    assert edge["image"] == "ghcr.io/example/rally"
    assert edge["runtime-tag"] == "tree-" + git(checkout, "rev-parse", "HEAD:runtime")[:12]
    assert [build["arch"] for build in json.loads(edge["matrix"])["include"]] == ["amd64"]
    assert_stamped(checkout, version, original_lock)

    for version, floating in (("0.1.0-rc.2", ""), ("1.2.3-RC.7", ""), ("1.2.3", " latest")):
        release = plan(checkout, f"refs/tags/v{version}")
        assert release["channel"] == "release"
        assert release["tags"] == f"v{version}{floating}"
        assert [build["platform"] for build in json.loads(release["matrix"])["include"]] == [
            "linux-x86_64", "linux-aarch64", "darwin-aarch64", "darwin-x86_64",
        ]
        assert_stamped(checkout, version, original_lock)
    print("Verified untested refs, edge builds from main and tag-derived releases, including the crates.io package")
