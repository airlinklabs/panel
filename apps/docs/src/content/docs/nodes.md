---

title: Nodes
description: Connect machines that run servers, and take care of them.
---

A node is a machine that runs servers. The daemon on it, `airlinkd`, connects to the panel. The panel never connects to a node, so no port has to be open for the panel.

## Connect a node

1. Open **Administration → Nodes → Add node**, and enter a name, its public address and the ports for servers, for example `25565-25665`.
2. Copy the command and run it as root on the new machine. The token in it works once.
3. When the node is online, open it and use **Diagnose** to look for problems. Then you can create servers there.

If something goes wrong, the installer says why on the machine, for example that ports are in use or Docker cannot start.

## How browsers reach a node

Consoles, uploads and downloads go through the panel by default. That always works, but big downloads then use the connection of the panel too.

To let browsers talk to the node directly, give it a domain of its own and add `--direct node1.example.com` to the command. The node needs a certificate, so ports 80 and 443 must be reachable there. If the direct way fails, browsers use the panel again by themselves.

## Ports

Under **Ports** you add addresses and port ranges. Each server gets one main port and can get more. If the address on the network card differs from the public one, for example behind NAT, enter the inner address and set a domain or the public address as the one players see.

## Limits

A node has settings for how much memory, disk and CPU servers may reserve together. **0** uses the whole machine. Under **Overbooking** you choose how much servers together may reserve beyond that. Memory and CPU have no limit unless you set one. With 50 percent, servers together can reserve 1.5 times of what exists. Without a limit, a machine can run out of memory when many servers use all of theirs at once.

## Maintenance and moving servers

- **Maintenance** stops people from starting servers. Administrators still can.
- **Move all servers away** stops each server, moves it to another node with enough space and starts it there again.
- **Back up the whole node** saves every server and the configuration to external storage. You can restore it on another machine, also when the old one is gone. See [Backups](../backups/#whole-nodes).

## If the panel or the daemon stops

Servers do not depend on either of them. They keep running when the panel is offline and when the daemon restarts or is updated. Without the panel, the daemon still restarts servers after a crash and keeps their limits.

If the **node itself** is offline, the panel shows this on every page of its servers. By default administrators get an alert.

## Remove a node

A node can be removed when it has no servers. Then run `sudo airlink uninstall` on the machine.
