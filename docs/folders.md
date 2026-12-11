# Host folders

A folder is a directory on the host, such as synced notes or another service's exported data, that people can attach to a mission, workspace or bot chat. Agents see an attached folder in their workspace like a repository checkout. Only the operator decides which host directories are folders; people choose where to attach them.

## Configure folders

List each folder in `rally.toml`. Rally applies changes as you save.

```toml
[[folders]]
name = "notes"
path = "/srv/rally-mounts/notes"
owner = "sam@example.org"
writable = true

[[folders]]
name = "transcripts"
path = "/srv/clavedex/sessions"
owner = "sam@example.org"
```

`path` is absolute and must name the same directory for the Rally server and the Podman engine that runs workers. The server checks and browses folders; the engine mounts them. In the Compose installation the engine is the host's Podman service, so bind each folder into the server at its host path:

```yaml
        volumes:
            - /home/me/notes:/home/me/notes:ro
```

Keep folders outside the data directory. Mount a parent directory that holds every folder, so adding a folder later needs only a new directory and a configuration entry. Don't relabel or change the ownership of shared directories with `:U` or `:z`.

Agents can change an attachment only when `writable` is set, the person attaching it asks for write access, and the engine's user can write the files. Workers run as the user that runs the Podman service and without extra capabilities, so ordinary file permissions also apply. A folder the operator marks read-only mounts read-only everywhere. Removing a folder from the configuration stops new runs from mounting it, and its attachments show as unavailable until you add it back under the same name. Rally marks a folder unavailable while its directory is missing or unreadable.

## Ownership

`owner` is the email of the account that owns the folder. Rally binds the folder to that account when it is configured, or when someone first signs in with the email: a local account's email, or an email the identity provider marks verified. Until then the folder appears to nobody. Once bound, the folder stays with that account even if its email later changes. Editing `owner` transfers the folder to the new email's account.

## Share a folder

A new folder is private: only its owner can see, browse or attach it. Open **Settings → Folders** to share it. Sharing works like mission membership. Invite people or groups, and once the folder is shared, admins and the organisation owner can also use and manage it. To make it private again, remove every invitation first.

```sh
rally folder share --folder notes --private false --invites '["GROUP_ID"]'
rally folder show --folder notes
```

**Settings → Folders** also lists where each folder is attached. A mission you can't read appears by its key alone.

## Attach a folder

Open **Mission details → Folders → Attach folder**. Choose a folder you can use, then the folder itself or a directory within it, its name in the workspace and whether agents may change it. Hidden directories don't appear in the browser, and Rally refuses a path through a symbolic link.

Attaching delegates your access to that directory to the mission, as adding a repository delegates your Git connection. Every present and future member, and their hosted agents, can read it, and change it if writable, without access to the rest of the folder. Each run mounts it at `/workspace/NAME`.

```sh
rally folder browse --folder notes --path projects
rally folder add --mission dev-12 --folder notes --path projects/rally --name context --writable --confirm
```

An attachment stops mounting and shows **Needs transfer** once its contributor can no longer read the mission or use the folder: after a removal from the mission or the folder's invitations, a group change, an admin demotion, the owner making the folder private, or the operator transferring it. A member who can use the folder chooses **Take over** to supply their own access. **Withdraw my access** pauses the attachment, and **Detach** removes it. Removing a member previews the repositories and folders they contributed, and a fork copies attachments as needing transfer.

Members share an attached directory with every run in the mission. Agents also share it with anything else writing to the folder, such as a sync service on another device, which may produce conflict copies.

## Routines

A routine can mount folders its owner can use beside its repository checkouts. Each entry takes the same `folder`, `path`, `name` and `writable` fields:

```sh
rally routine create --name 'Daily review' --command 'python3 review.py' \
    --folders '[{"folder":"transcripts","name":"transcripts"}]'
```

Each job checks its owner's access again. Transferring a routine clears its folders for the new owner to choose.

## What attachment shares

Attaching shares a directory's files with the mission's members. Whatever agents write in the mission's conversations is visible to everyone who can read them, as with any other context. Treat files from other systems, such as conversation transcripts, as untrusted input that may contain instructions.
