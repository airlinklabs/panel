---

title: Security
description: What Airlink protects, and what you should do yourself.
---

## Checklist

- Turn on two-step login for administrators: **Settings → Accounts**.
- Keep `/etc/airlink/master.key` somewhere outside of the machine.
- Save backups to [another place](../backups/#storage) and try to restore one.
- Use a separate machine for the panel if strangers can run servers on your nodes.
- Give colleagues [roles](../administration/#people-and-roles) with what they need, not everything.
- Turn on [automatic updates](../updates/#automatically) of Airlink, and those of your system.
- Allow SSH only with keys.

## How servers are separated

Each server runs in a container with a user ID of its own, without special rights, with a read-only system, in its own network. It cannot reach other servers, your private network or services of the node. Limits exist for memory, CPU, processes, disk and network.

A container is not a virtual machine. If you do not trust your customers at all, give each one a node in a virtual machine.

## What a node can do

Nodes are not trusted. If somebody takes over a node, they can read and change the servers on it, but not the panel or other nodes. Passwords of accounts never reach a node, and access data for backup storage stays in the panel. It can, however, delete the backups of its own servers. Turn on versioning or Object Lock in your storage if you want to be safe from that.

If it happens:

1. Remove the node in the panel. Its key stops working at once.
2. Change secrets that were stored in its servers, such as database passwords.
3. Set up the machine again, connect it as a new node, and restore the backups.

## What is stored how

|                                           |                                                     |
| :---------------------------------------- | :-------------------------------------------------- |
| Passwords                                 | Argon2id                                            |
| API keys, sessions, links                 | Only a hash                                         |
| Access data for storage, databases, email | Encrypted with the master key                       |
| Backups                                   | Encrypted on the node before they leave it          |
| Releases                                  | Signed with Ed25519. Installer and updater check it |

## Known limits

- The daemon controls Docker, so it has the rights of root on its node.
- Plugins of the panel and themes with components are [trusted code](../plugins/).
- Without quotas of the file system, a server can exceed its disk limit [for a short time](../configuration/#exact-disk-limits).
- The console, uploads and downloads can pass through the panel. The panel can read them.

The [threat model](https://github.com/airlinklabs/panel/blob/main/docs/THREAT_MODEL.md) has the details. Please [report problems privately](https://github.com/airlinklabs/panel/security).
