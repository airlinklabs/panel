---

title: Move from another panel
description: Copy servers, people and settings from Pterodactyl, Pelican or Airlink V1.
---

Airlink copies everything from the old panel. It only reads there, so you can go back at any time.

|                                          |   Pterodactyl 1.x   |     Pelican 1.x     |   Airlink V1   |
| :--------------------------------------- | :-----------------: | :-----------------: | :------------: |
| People and passwords                     |          ✓          |          ✓          |       ✓        |
| Two-step login, SSH keys                 |          ✓          |          ✓          |       –        |
| Administrators and shared access         |          ✓          |          ✓          | Administrators |
| Servers with limits, ports and variables |          ✓          |          ✓          |       ✓        |
| Eggs                                     |          ✓          |          ✓          |       ✓        |
| Files                                    |          ✓          |          ✓          |       ✓        |
| Backups                                  |          ✓          |          ✓          |       ✓        |
| Schedules, as automations                |          ✓          |          ✓          |       –        |
| Databases of servers                     | stay where they are | stay where they are |       –        |

A dash means that the old panel does not have it.

**Not moved:** mounts, API keys and the activity log. Databases of servers stay on their old database host, and Airlink manages them there from then on.

## Before you start

1. [Install Airlink](../install/). It can be on the same machine as the old panel. If the ports are in use, the installer chooses others.
2. Connect every node with the command from **Administration → Nodes**. The Airlink daemon and Wings can run next to each other.
3. Allow each daemon to read the old files. Add this to `/etc/airlink/daemon.toml` and restart with `sudo airlink restart`:

```toml
allowed_imports = ["/var/lib/pterodactyl"]
```

For Airlink V1 the folder is that of the old daemon, usually `/etc/daemon`.

If a server moves to a **new machine**, first copy its files there, for example with `rsync -a`, and allow that folder.

## Preview

1. Open **Administration → Settings → Migration → Connect a panel**. Enter the database of the old panel and its `APP_KEY`. You find both in the `.env` file. For SQLite, upload a copy of the database file. An account that may only read is enough:

```sql
CREATE USER 'airlink'@'%' IDENTIFIED BY 'a-long-password';
GRANT SELECT ON panel.* TO 'airlink'@'%';
```

2. Choose a new node for each old one and the folder with the files.
3. Press **Create preview**. The report lists every server and every problem. Nothing has changed yet.

## Move

Choose servers and press **Start moving**. You can begin with one server and do the rest later. What was moved already is not moved twice.

- **Stop a server in the old panel before you move it.** Otherwise files can change while they are copied, and its port is still in use.
- People sign in with their old password. Ask them to add new SFTP passwords or SSH keys under **Account**, because Airlink does not accept account passwords for SFTP.
- The port stays the same if it is free on the new node.

## After the move

Check the servers, then switch your domain with `sudo airlink address panel.example.com`. Keep the old panel for a while. When you are sure, remove it with its own instructions.
