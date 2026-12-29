---

title: Backups
description: Back up servers, nodes and the panel, and get them back.
---

Three things need a backup. Each has its own.

| What      | Where                                               | Contains                                             |
| :-------- | :-------------------------------------------------- | :--------------------------------------------------- |
| Servers   | **Backups** on each server                          | Files of the server                                  |
| Nodes     | **Back up the whole node**                          | All servers of a node and its settings               |
| The panel | **Administration → Settings → Updates and backups** | People, settings and everything else in the database |

## Storage

A new installation saves backups on the node itself. You can choose [another disk of the node](../nodes/#storage) for them. They are still lost with that machine, so add another storage: **Administration → Nodes → Backup targets**. Airlink supports S3 (also MinIO, Garage, Cloudflare R2 and others) and SFTP. It tests the storage before it saves it.

Files are encrypted on the node before they leave it. Access data of the storage stays in the panel and never reaches a node.

## Servers

**Create backup** works while the server runs. Minecraft servers save their world first. Only changes since the last backup need space.

For a backup every night, open **Automations** and choose the template **Nightly backup**. When the limit of the server is reached, automatic backups replace the oldest automatic one. Backups that you made yourself or that are **locked** are never replaced.

**Restore** brings back the whole server or single files. You choose whether files that are not in the backup are deleted. **Check integrity** reads everything back and tells you if it is intact.

## Whole nodes

Save the node to external storage regularly. If the machine is lost:

1. Connect a new node and add its ports.
2. Open the backup of the lost node under **Nodes** and choose the servers and the new node.
3. Airlink restores the files, moves the servers and starts them if you want.

## The panel

The panel saves itself every night and keeps seven copies. Choose an external storage there too, so they survive the loss of the machine.

:::caution
Backups of the panel are encrypted with `/etc/airlink/master.key`. Keep that file somewhere else. A backup without its key is worthless.
:::

By hand, on the machine:

```bash
sudo airlink backup /root/panel.albk
```

On a new machine, [install the panel](../install/) and then:

```bash
sudo airlink restore /root/panel.albk --key /root/master.key
```

The nodes connect by themselves when the panel has its old address again.

## Without Airlink

Backups of servers use the format of [restic](https://restic.net). Each server has a repository of its own, and its password is stored encrypted in the database of the panel.

Test a restore from time to time. Only then you know that a backup works.
