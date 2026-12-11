"""Host folders: configuration, ownership by verified email, sharing, attachment and mounting."""

import os


def contract(s, wait):
    api = s.req
    teammate = lambda op, data=None, denied=False: api(op, data, denied=denied, opener=s.teammate)
    root = s.root / "folders"
    notes = root / "notes"
    (notes / "projects/rally").mkdir(parents=True)
    (notes / "projects/rally/context.md").write_text("Prefer small, reviewed changes.\n")
    (notes / ".stversions").mkdir()
    (notes / "diary.md").write_text("Private thoughts\n")
    # A link inside the folder must never lead a mount elsewhere on the host
    os.symlink(s.root / "data", notes / "escape")
    (root / "transcripts").mkdir()
    folders = [
        {"name": "notes", "path": str(notes), "owner": "Morgan@rally.test", "writable": True},
        {"name": "transcripts", "path": str(root / "transcripts"), "owner": "teammate@rally.test"},
        {"name": "pending", "path": str(root / "transcripts"), "owner": "nobody@rally.test"},
    ]
    s.settings["folders"] = folders
    s.configure()
    listed = lambda **who: {f["name"]: f for f in api("folder.list", **who)}
    wait(lambda: "notes" in listed(), "Configured folders did not load")
    assert listed()["notes"]["manage"] and listed()["notes"]["private"]
    # Private folders are their owner's alone, even beside the organisation owner and admins
    assert set(listed()) == {"notes"}
    assert api("folder.list", token=s.bob) == []
    assert [f["name"] for f in teammate("folder.list")] == ["transcripts"]

    # Ownership binds to the account, so a later change to its verified email keeps it
    s.issuer.claims["email"] = "renamed@rally.test"
    s.teammate.open(s.url + "/auth/oidc/start").read()
    assert [f["name"] for f in teammate("folder.list")] == ["transcripts"]
    s.issuer.claims["email"] = "teammate@rally.test"

    browse = lambda path, **who: api("folder.browse", {"folder": "notes", "path": path}, **who)
    assert browse("")["directories"] == ["projects"]
    assert browse("projects")["directories"] == ["rally"]
    for path in ("escape", "../data", "diary.md", "absent"):
        assert browse(path, denied=True)["error"], path
    browse("", token=s.bob, denied=True)

    mid = api("mission.create", {"title": "Use my notes"})["id"]
    api("member.add", {"mission": mid, "principal": s.bob_id})
    attach = dict(mission=mid, folder="notes", path="projects/rally", name="context", writable=True)
    assert "read and change" in api("folder.add", attach, denied=True)["error"]
    assert "Unknown or inaccessible" in api("folder.add", dict(attach, confirm=True), s.bob, denied=True)["error"]
    assert "symbolic link" in api("folder.add", dict(attach, path="escape", confirm=True), denied=True)["error"]
    attached = api("folder.add", dict(attach, confirm=True))
    assert attached[0]["name"] == "context" and attached[0]["state"] == "writable", attached
    assert "already named" in api("folder.add", dict(attach, confirm=True), denied=True)["error"]
    # Members use the attached directory without gaining the rest of the folder
    shown = api("mission.show", {"mission": mid}, s.bob)["folders"]
    assert [(f["name"], f["path"], f["contributor_name"]) for f in shown] == [
        ("context", "projects/rally", "Morgan Lee")
    ]
    own = teammate("mission.create", {"title": "Review transcripts"})["id"]
    review = {"mission": own, "folder": "transcripts", "confirm": True}
    assert "read-only" in teammate("folder.add", dict(review, writable=True), denied=True)["error"]
    assert [f["state"] for f in teammate("folder.add", review)] == ["read-only"]

    # Runs mount the attachment in their workspace
    api("post", {"thread": mid, "body": "Read the context", "mentions": [s.agent], "confirm": True})
    link = s.root / "data/missions" / mid / "context"
    wait(lambda: link.is_symlink(), "The run did not mount the folder")
    assert (link / "context.md").read_text().startswith("Prefer small")

    # Sharing works like mission membership, and losing access pauses what someone attached
    share = lambda **d: api("folder.share", dict(folder="notes", **d))
    assert "Share the folder" in api("folder.share", {"folder": "notes", "invites": [s.bob_id]}, denied=True)["error"]
    share(private=False, invites=[s.bob_id])
    assert [f["name"] for f in api("folder.list", token=s.bob)] == ["notes"]
    other = api("mission.create", {"title": "Bob's research", "private": True}, s.bob)["id"]
    api("folder.add", {"mission": other, "folder": "notes", "confirm": True}, s.bob)
    api("folder.add", {"mission": mid, "folder": "notes", "name": "shared", "confirm": True}, s.bob)
    preview = api("member.remove", {"mission": mid, "principal": s.bob_id, "preview": True})
    assert preview["affected"] == [f"{mid} / shared"], preview
    uses = share()["uses"]
    assert {(u["mission"], u["name"], u["title"]) for u in uses} == {
        (mid, "context", "Use my notes"),
        (mid, "shared", "Use my notes"),
        (other, "notes", None),
    }, uses
    share(invites=[])
    state = lambda m, who=None: {f["name"]: f["state"] for f in api("mission.show", {"mission": m}, who)["folders"]}
    assert state(other, s.bob) == {"notes": "needs transfer"}
    assert state(mid) == {"context": "writable", "shared": "needs transfer"}
    share(private=True)
    api("folder.takeover", {"mission": other, "name": "notes", "confirm": True}, s.bob, denied=True)
    api("folder.remove", {"mission": mid, "name": "shared"})

    # Routines mount folders their owner can use
    routine = api(
        "routine.create",
        {
            "name": "Read notes",
            "command": "cat context/context.md && echo reviewed > context/review.md",
            "folders": [dict(folder="notes", path="projects/rally", name="context", writable=True)],
        },
    )["id"]
    api("routine.update", {"routine": routine, "folders": [{"folder": "transcripts"}]}, denied=True)
    api("routine.trigger", {"routine": routine})
    job = lambda: api("routine.show", {"routine": routine})["jobs"][0]
    wait(lambda: job()["status"] not in ("queued", "working"), "The routine did not finish")
    assert job()["status"] == "done" and "Prefer small" in job()["output"], job()
    assert (notes / "projects/rally/review.md").read_text() == "reviewed\n"

    # The operator controls paths, availability and ownership
    s.settings["folders"] = folders[1:]
    s.configure()
    wait(lambda: state(mid) == {"context": "unavailable"}, "A removed folder still appeared available")
    s.settings["folders"] = [dict(folders[0], owner="bob@rally.test"), *folders[1:]]
    s.configure()
    wait(lambda: state(mid) == {"context": "needs transfer"}, "Transferring ownership kept the old owner's access")
    assert api("folder.list") == [] and [f["name"] for f in api("folder.list", token=s.bob)] == ["notes"]
    s.settings["folders"] = folders
    s.configure()
    wait(lambda: "notes" in listed(), "Ownership did not return")
    api("folder.takeover", {"mission": mid, "name": "context", "confirm": True})
    assert state(mid) == {"context": "writable"}
    api("folder.remove", {"mission": other, "name": "notes"}, s.bob)
    assert state(other, s.bob) == {}
    s.settings.pop("folders")
    s.configure()
    print(
        "Passed: folder ownership by verified email, private and shared access, subfolders, symlink refusal, mounts, routines and operator changes",
        flush=True,
    )
