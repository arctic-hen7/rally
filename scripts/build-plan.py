"""Plan a CI build from the pushed Git ref and stamp its version into the Cargo workspace.

A v-prefixed tag publishes a release, main publishes an edge build and any other ref is
only tested. Each published build names its version, image tags and native builds.
"""

import json
import os
from pathlib import Path
import re
import subprocess
import sys

LINUX_X86_64 = {
    "runner": "ubuntu-24.04", "platform": "linux-x86_64",
    "target": "x86_64-unknown-linux-gnu", "arch": "amd64",
}
LINUX_AARCH64 = {
    "runner": "ubuntu-24.04-arm", "platform": "linux-aarch64",
    "target": "aarch64-unknown-linux-gnu", "arch": "arm64",
}
MACOS = [
    {"runner": "macos-15", "platform": "darwin-aarch64", "target": "aarch64-apple-darwin"},
    {"runner": "macos-15", "platform": "darwin-x86_64", "target": "x86_64-apple-darwin"},
]


def git(*args):
    return subprocess.run(["git", *args], check=True, capture_output=True, text=True).stdout.strip()


def plan(ref):
    """Return the channel, version, floating image tags and native builds for a ref."""
    if ref.startswith("refs/tags/v"):
        match = re.fullmatch(r"refs/tags/v([0-9][0-9A-Za-z.-]*)", ref)
        if not match or len(match[1]) + 1 > 128:
            raise SystemExit("Expected a v-prefixed Cargo version usable as a container tag")
        version = match[1]
        floating = [] if "-" in version else ["latest"]
        return "release", version, floating, [LINUX_X86_64, LINUX_AARCH64, *MACOS]
    if ref == "refs/heads/main":
        # The commit count orders edge builds and the hash identifies them
        version = f"0.0.0-edge.{git('rev-list', '--count', 'HEAD')}.g{git('rev-parse', 'HEAD')[:7]}"
        return "edge", version, ["edge"], [LINUX_X86_64]
    return "none", None, [], []


def stamp(version):
    manifest = Path("Cargo.toml")
    lines = manifest.read_text().splitlines(keepends=True)
    in_workspace_package = False
    for i, line in enumerate(lines):
        if line.startswith("["):
            in_workspace_package = line.strip() == "[workspace.package]"
        elif in_workspace_package and re.match(r"^version\s*=", line):
            lines[i] = f'version = "{version}"\n'
            break
    else:
        raise SystemExit("Missing workspace.package.version in Cargo.toml")
    manifest.write_text("".join(lines))
    # Cargo validates the version and updates workspace entries in the lockfile
    subprocess.run(["cargo", "update", "--workspace"], check=True)


def main():
    channel, version, floating, builds = plan(os.environ.get("GITHUB_REF", ""))
    outputs = {"channel": channel}
    if version:
        stamp(version)
        outputs |= {
            "version": version,
            "tags": " ".join([f"v{version}", *floating]),
            "image": "ghcr.io/" + os.environ["GITHUB_REPOSITORY"].lower(),
            # The worker is published per build context so unchanged workers keep their digest
            "runtime-tag": "tree-" + git("rev-parse", "HEAD:runtime")[:12],
            "matrix": json.dumps({"include": builds}),
        }
    text = "".join(f"{key}={value}\n" for key, value in outputs.items())
    if path := os.environ.get("GITHUB_OUTPUT"):
        with open(path, "a") as out:
            out.write(text)
    else:
        sys.stdout.write(text)


if __name__ == "__main__":
    main()
