---

title: Updates
description: Install new versions, automatically or by hand.
---

Servers keep running during an update of the panel and the daemon.

## By hand

**Administration → Settings → Updates and backups** shows new versions of the panel and every node. On the machine:

```bash
sudo airlink update --check
sudo airlink update
```

Airlink checks the signature of the release, builds this version, saves the panel, installs the new version next to the old one and starts it. If it does not work within a minute, the old version returns by itself, together with the database from before.

## Automatically

It is off after the installation. Under **Administration → Settings → Updates and backups → Automatic updates**, turn on **Install updates by itself** and choose the hours. By default that is from 3:00 to 6:00.

The panel is updated first, then the daemon of one node after another. Nodes that do not fit into the hours follow the next night. If a node fails, it goes back to its old version, the others wait, and administrators get a notification. After you fixed the reason, run the task again under **Tasks**, or wait for the next version.

Only machines set up with the installer can update themselves. Nodes that are offline are left out and follow the next night.

## Channels

`stable` is for everyone. `beta` gets versions earlier:

```bash
sudo airlink update --channel beta
```

Airlink never goes back to an older version with an update.

### Follow the newest code

`source` does not wait for releases. It installs the newest code from GitHub:

```bash
sudo airlink update --channel source
```

- The panel and the daemon come from [their](https://github.com/airlinklabs/panel) [repositories](https://github.com/airlinklabs/daemon) and count their versions separately. Each is only replaced when its own code changed.
- If only the daemon changed, only the nodes are updated. The panel shows this at the node and installs it by itself if automatic updates are on.
- You get code that nobody has released yet, and there is no signature to check. You trust the repository and GitHub. For a server others depend on, use `stable`.
- You can switch back with `--channel beta`. The next release that is newer than your version is then installed.

## Built on your machine

A release has no finished programs for the panel and the daemon. It names the exact code of both, signed with the release key, and your machine builds it. The web server Caddy is downloaded from its own project on GitHub and checked against a fixed checksum.

- The first time also downloads the tools. The daemon takes several minutes, and longer on a small machine. The old version keeps running until the new one is ready.
- It needs 6 GB of free disk space and about 2 GB of free memory. Tools and code are in `/opt/airlink/source`, and an account without rights builds there.

A panel works with daemons that are a little older, so you do not have to update all machines at the same moment. The page of a node says when its daemon is too old.
