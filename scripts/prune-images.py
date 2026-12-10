"""Delete the server and worker image versions that no kept tag needs from GHCR.

Release and channel tags are kept, along with the newest edge builds so a deployment can
roll back. A version survives if a kept tag reaches it, or if it indexes images a kept tag
reaches, as each worker build context does. Anything pushed within the last day survives
so running builds keep the images they have yet to tag. Pass --dry-run to list deletions.
"""

import base64
from datetime import datetime, timedelta, timezone
import json
import os
import re
import sys
import urllib.error
import urllib.request

KEEP_EDGE = 10
GRACE = timedelta(days=1)
EDGE_BUILD = re.compile(r"v0\.0\.0-edge\.([0-9]+)\.g[0-9a-f]+")
BUILD_CONTEXT = re.compile(r"tree-[0-9a-f]+-[0-9a-z]+")
MANIFESTS = ", ".join([
    "application/vnd.oci.image.index.v1+json",
    "application/vnd.docker.distribution.manifest.list.v2+json",
    "application/vnd.oci.image.manifest.v1+json",
    "application/vnd.docker.distribution.manifest.v2+json",
])


def edge_build(version):
    """The number of the edge build a version is tagged as, if any."""
    numbers = [int(match[1]) for tag in version["tags"] if (match := EDGE_BUILD.fullmatch(tag))]
    return max(numbers, default=None)


def doomed(versions, children, now):
    """Return the versions to delete, where `children(digest)` lists the digests an index names."""
    if not any("edge" in version["tags"] for version in versions):
        raise SystemExit("No version is tagged edge, so refusing to prune")
    builds = sorted((v for v in versions if edge_build(v) is not None), key=edge_build, reverse=True)
    recent = {version["name"] for version in builds[:KEEP_EDGE]}
    pending = [
        version["name"] for version in versions
        if version["name"] in recent
        or any(not EDGE_BUILD.fullmatch(tag) and not BUILD_CONTEXT.fullmatch(tag) for tag in version["tags"])
    ]
    reached = set()
    while pending:
        digest = pending.pop()
        if digest not in reached:
            reached.add(digest)
            pending.extend(children(digest))

    def needed(version):
        if version["name"] in reached:
            return True
        if edge_build(version) is not None:
            return False
        return now - version["created_at"] < GRACE or not reached.isdisjoint(children(version["name"]))

    return [version for version in versions if not needed(version)]


def request(url, headers, method="GET"):
    with urllib.request.urlopen(urllib.request.Request(url, headers=headers, method=method)) as response:
        body = response.read()
    return json.loads(body) if body else None


def list_versions(api, headers):
    page = 1
    while batch := request(f"{api}?per_page=100&page={page}", headers):
        for version in batch:
            yield {
                "id": version["id"],
                "name": version["name"],
                "tags": version["metadata"]["container"]["tags"],
                "created_at": datetime.fromisoformat(version["created_at"]),
            }
        page += 1


def registry_children(repository, actor, token):
    """List an index's children from the registry, treating missing manifests as leaves."""
    basic = base64.b64encode(f"{actor}:{token}".encode()).decode()
    pull = f"https://ghcr.io/token?service=ghcr.io&scope=repository:{repository}:pull"
    bearer = request(pull, {"Authorization": f"Basic {basic}"})["token"]
    headers = {"Authorization": f"Bearer {bearer}", "Accept": MANIFESTS}
    cache = {}

    def children(digest):
        if digest not in cache:
            try:
                manifest = request(f"https://ghcr.io/v2/{repository}/manifests/{digest}", headers)
            except urllib.error.HTTPError as error:
                if error.code != 404:
                    raise
                manifest = {}
            cache[digest] = [entry["digest"] for entry in manifest.get("manifests", [])]
        return cache[digest]

    return children


def main():
    dry_run = sys.argv[1:] == ["--dry-run"]
    token = os.environ["GITHUB_TOKEN"]
    _, owner, name = os.environ["IMAGE"].split("/")
    owners = "orgs" if os.environ.get("OWNER_TYPE") == "Organization" else "users"
    github = os.environ.get("GITHUB_API_URL", "https://api.github.com")
    headers = {"Authorization": f"Bearer {token}", "Accept": "application/vnd.github+json"}
    now = datetime.now(timezone.utc)
    for package in (name, f"{name}-runtime"):
        api = f"{github}/{owners}/{owner}/packages/container/{package}/versions"
        children = registry_children(f"{owner}/{package}", os.environ.get("GITHUB_ACTOR", owner), token)
        for version in doomed(list(list_versions(api, headers)), children, now):
            print(f"Deleting {package}@{version['name']}", *version["tags"])
            if not dry_run:
                request(f"{api}/{version['id']}", headers, method="DELETE")


if __name__ == "__main__":
    main()
