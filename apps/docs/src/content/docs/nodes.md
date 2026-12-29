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

Under **Ports** you add addresses and port ranges. A new node starts with 20 ports. Each server gets one main port and can get more, and each [virtual machine](../virtual-machines/#ipv4-for-every-machine) gets 4. They only get ports from this list. If the address on the network card differs from the public one, for example behind NAT, enter the inner address and set a domain or the public address as the one players see.

The menu of a port changes or deletes it, also when it is in use. A server uses the new number after a restart, a virtual machine at once. The main port of a server can be changed but not deleted.

## A node without a public address

A node at home or behind the router of a provider often cannot be reached from the internet. It still works: the daemon connects to the panel by itself, so no port has to be open. Players reach its servers through a tunnel. Open the node and click **Use a tunnel** under **Internet connection**.

| Goes through        | What happens                                                                                                                                                                                                                         |
| :------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server of the panel | The server the panel runs on lends its line. It needs no daemon and does not have to be a node. Airlink sets up both ends                                                                                                            |
| Another node        | A node with a public address lends its line, for example the one on the server of the panel. Airlink sets up both ends. Ports of servers, virtual machines and SFTP open at its address, and servers see the real address of players |
| A WireGuard server  | Paste the `.conf` file you got for this end. Servers go out with that address. If they should be reachable there, the other server has to pass the ports on                                                                          |

For the way through the server of the panel:

- Everything people use of the node goes through it: servers, virtual machines, SFTP, websites, and the console and files in the browser. The address of the node is not shown or used, also not a direct address in its settings.
- Enter an address that leads straight to that server, not to a proxy such as Cloudflare. If the name of the panel uses such a proxy, enter the IPv4 address of the server.
- Its UDP port **51818** and the ports of your servers must be reachable from the internet. If your provider has a firewall of its own, open them there.
- Airlink must have been installed there with the installer. With Docker Compose, the panel cannot change the network of its server. Use another node or a WireGuard server instead.
- Websites keep using ports 80 and 443 of the panel. Ports that programs on that server use are not passed on, and the page of the node lists them.
- Nodes that use this way share one address, so each port can be used only once on them. SFTP of each node gets a port of its own, from 20022.

For the way through another node:

- That node needs a public address in its settings. It must lead straight to the machine, not to a proxy such as Cloudflare.
- Its UDP port **51819** must be reachable from the internet. The node behind it needs no open port.
- Both nodes share one address, so a port can be used only once on both. The panel gives out ports that are free on both sides.
- SFTP of the node behind it gets a port of its own, from 20022. The page of the server shows it.
- A node that uses a tunnel cannot lend its line to others.

If the tunnel is down, servers and private machines have no internet. They never fall back to the line of the node. IPv6 of servers is blocked while a tunnel is used, because it would go past it. Servers that already run ask for names through the tunnel only after their next restart. The node itself keeps using its own line, for example for updates and images of Docker.

Airlink installs WireGuard by itself on Ubuntu and Debian.

## Storage

A node starts with one storage, the data folder of the daemon. Under **Storage** on the page of the node you see all of its disks and add more: a mounted one, an empty one that is formatted for you, or free space in LVM, for example on Proxmox. A disk with data on it is never formatted.

For each storage you choose what it keeps:

- **Servers:** their files. New servers go to the storage with the most room, unless you choose one when you create them.
- **Backups of servers:** the local ones. Only one storage per node keeps them. Older backups of a server move there with its next backup.
- **Disks, images and backups of [virtual machines](../virtual-machines/#storage).**

To bring an existing server to another disk, open its menu under **Administration → Servers**, click **Move** and choose the same node. The server is off while its files are copied, and keeps its address. The old files are deleted only after the copy was complete.

If a disk is missing, for example after a restart, its servers are not available and nothing is changed. They come back by themselves when the disk is mounted again. A storage can only be removed when no server is on it, and its files stay on the disk.

The files are in the folder `airlink` on each disk. Every node uses its own folder in there, so two nodes can use the same network share.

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
