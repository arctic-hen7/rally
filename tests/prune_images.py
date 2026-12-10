"""Verify which registry versions pruning deletes after an edge build."""

from datetime import datetime, timedelta, timezone
import importlib.util
from pathlib import Path

root = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location("prune_images", root / "scripts/prune-images.py")
prune = importlib.util.module_from_spec(spec)
spec.loader.exec_module(prune)

now = datetime(2026, 12, 10, tzinfo=timezone.utc)
versions, indexes = [], {}


def push(name, *tags, days=30, children=()):
    versions.append({"id": len(versions), "name": name, "tags": list(tags), "created_at": now - timedelta(days=days)})
    indexes[name] = list(children)


# A release keeps its platform images however old they are
push("release", "v0.1.0-rc.3", children=["release-amd64"])
push("release-amd64")
# Twelve edge builds keep the newest ten. The oldest has one image pushed too recently to delete
for build in range(1, 13):
    tags = [f"v0.0.0-edge.{build}.g{build:07x}"] + (["edge"] if build == 12 else [])
    platform = "edge-1-recent" if build == 1 else f"edge-{build}-amd64"
    push(f"edge-{build}", *tags, children=[platform, f"worker-{min(build, 3)}"])
    push(platform, days=0.5 if build == 1 else 30)
# A worker build context survives while a kept build uses it, or while it is new
for context in (1, 3):
    push(f"context-{context}", f"tree-{context:012x}-amd64", children=[f"worker-{context}"])
    push(f"worker-{context}")
push("context-new", "tree-00000000000f-amd64", days=0.2, children=["worker-new"])
push("worker-new", days=0.2)
# Untagged pushes survive a day, and unknown tags are kept
push("orphan-old")
push("orphan-new", days=0.1)
push("custom", "hand-pushed")

deleted = {version["name"] for version in prune.doomed(versions, indexes.__getitem__, now)}
assert deleted == {"edge-1", "edge-2", "edge-2-amd64", "context-1", "worker-1", "orphan-old"}, deleted

try:
    prune.doomed([v for v in versions if "edge" not in v["tags"]], indexes.__getitem__, now)
except SystemExit:
    pass
else:
    raise AssertionError("Pruning without an edge tag should refuse to run")
print("Verified pruning keeps releases, recent edge builds, used worker contexts and new pushes")
