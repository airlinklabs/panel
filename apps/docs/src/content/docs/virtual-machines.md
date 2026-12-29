---

title: Virtual machines
description: Run KVM machines next to your servers, with own addresses, WireGuard, names, a firewall and backups.
---

:::caution[Experimental]
This part is new. It was tested with emulated machines and IPv4. Real KVM hardware, IPv6, formatting disks and the automatic installation of QEMU have not been tried yet. Keep backups somewhere else.
:::

A node can run whole virtual machines with QEMU and KVM besides its servers. The feature is off until you turn it on for a node.

## What a node needs

- A 64-bit Intel or AMD processor with virtualization (VT-x or AMD-V), switched on in the BIOS
- Debian or Ubuntu for the automatic setup. On other systems you install QEMU yourself.
- The firewall of the daemon, which is on by default

Many rented virtual servers cannot do this. Ask the provider for a dedicated server or for _nested virtualization_. This command shows whether a machine fits. It prints `/dev/kvm` if it does:

```bash
ls /dev/kvm
```

## Turn it on

1. Open **Administration → Virtual machines → Nodes and clusters** and click **Switch on** at the node. The panel checks the node and shows what is missing.
2. Confirm. The daemon installs QEMU from your distribution if it is not there yet.
3. Open **Images** and click **Add systems**. Debian, Ubuntu, AlmaLinux, Rocky, Arch and Alpine are ready to choose, and you can add your own cloud images and ISOs.
4. Open **Administration → Virtual machines** and click **Create machine**. The owner sees it on the dashboard, next to the servers.

To change a machine later, click its name in the same list. You find its owner, limits, disks, addresses, name and ports there. Addresses change only while the machine is off, and disks can only grow. The menu also moves, suspends and deletes machines.

You get a first storage in the data folder of the daemon and a private network. That is enough to begin.

Without KVM you can still turn it on **emulated**. That is 10 to 50 times slower and only good for trying it out.

## Console and screen

The page of a machine opens with its **Console**: a terminal in the browser that also works when the network of the machine is broken. Sign in with the user name and password that stand next to it under [Access](#sign-in). With only an SSH key you cannot sign in here. Copy with `Ctrl+C` while text is selected, and paste with `Ctrl+V`.

**Screen** shows the picture of the graphics card. You need it to install a system from an ISO. Systems installed that way often show nothing in the console until you turn on their serial port `ttyS0`.

## Sign in

**Access** on the overview shows the address, the user name and the password, each with a button to copy it, and the command for SSH. The password stays hidden until the owner clicks the eye.

- **Change** sets another user name or password, and can generate one. It is active after the machine was restarted in the panel. A restart from the inside is not enough. The files of the user move along with a new name, and the old name is closed.
- The panel stores the password encrypted with its master key, and the node only gets a hash. Only the owner can see it. Administrators can set a new one, and every look at it is in the activity log.
- For machines from before this existed, the panel does not know the password. The same is true after somebody else became the owner. Set a new one to see it.
- If you change the password inside of the machine with `passwd`, the panel does not notice and shows the old one.
- Systems from an ISO have the login that you chose in the installer. The panel does not know it.

## Addresses

Add them under **Nodes → IP addresses and tunnels**. IPv4 and IPv6 work the same way, and a machine can have one of each.

| Kind                       | Use it when                                                                                                                                                     |
| :------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Routed to the node         | Your provider sends a network to the address of the node                                                                                                        |
| In the network of the node | Your provider gives you single addresses at the network card of the node. The node answers for them. Some providers only allow it for registered network cards. |
| Through WireGuard          | The addresses are at another server                                                                                                                             |
| Private, behind the node   | You have no addresses to spare. Machines share the address of the node, and some of its [ports](../nodes/#ports) lead to them. Only IPv4.                       |

### IPv4 for every machine

A new machine without an IPv4 address of its own shares the one of its node. It gets 4 random free ports from the list under **Ports** of the node, one of them for SSH. The page of the machine shows the address and the ports. If the node has no private network, one is created.

- Each machine needs 4 ports, so add enough of them to the node. Servers use the same list, and a port is never given out twice.
- **Ports on the IPv4** changes the number when you create a machine. With **None** as IPv4, it gets neither address nor ports.
- Older machines without IPv4 get it under **Network → Add shared IPv4**. It works after the next start from the panel.

### WireGuard

With a tunnel, a server somewhere else brings public addresses to a node, for example to a node at home. Click **Add WireGuard tunnel**:

- **Another node:** both ends are set up for you. The node with the addresses must be reachable on a UDP port from 51820.
- **Paste settings:** the `.conf` file that you got from a provider
- **By hand:** you enter keys and addresses. **Settings for the other end** then shows what the other server needs.

Traffic of machines with such an address always leaves through the tunnel.

### Keep machines off the line of the node

Turn on **Machines never use the internet connection of this node** in the settings of a node under **Virtual machines → Nodes and clusters**. It is off at first. With it on, traffic of machines leaves only through a tunnel, over IPv4 and IPv6 and also for name lookups. If the tunnel is down, nothing gets out. These ways remain:

- The node itself [uses a tunnel](../nodes/#a-node-without-a-public-address). Its private networks then go through it.
- A private network has a WireGuard tunnel as its **Way to the internet**. The tunnel needs an IPv4 address, which the machines share.
- The addresses of the machine come **Through WireGuard**.

Machines in other networks have no internet then. The settings name them. Loading an image is work of the node, not of a machine, and still uses the line of the node.

### IPv4 of the panel and an own IPv6

A machine can have two networks at once. A common setup for a node at home:

1. Let the node use the line of the node on the server of the panel. Machines in the private network then share the IPv4 of the panel, and some ports lead back in. The first one is for SSH.
2. Add a WireGuard tunnel that brings an IPv6 network, and add this network **Through WireGuard**.
3. Choose both when you create the machine. **Ports on the IPv4** says how many ports the owner may open there, 4 if you change nothing. On the IPv6 every port is open, and only the firewall of the machine limits it.

## Names

Turn on **Give every new machine a name** in the settings of a node, or give a single machine one on its page under **Administration → Virtual machines**. You need a [domain](../networking/) in the panel.

The pattern `ssh-{n}.{node}` with the domain `example.com` becomes `ssh-01.node-01.example.com`. `{n}` is a running number, `{name}` the name of the machine and `{node}` the node. The panel creates the DNS records and removes them with the machine.

Choose what the name is for, such as SSH. A name itself knows no ports. If you turn on **Allow nothing else**, the firewall of the node therefore closes every other port of the machine from outside, also at its address. Only administrators can change that.

## Firewall

It works on the node, so nothing inside a machine can turn it off. Owners set their own rules under **Network**, for both directions. Mail to port 25 is blocked at first, because hacked machines send spam through it. If the owner should not be able to allow it, edit the machine and untick **The owner may allow outgoing mail** under **Advanced limits**. A machine can never send from an address that is not its own.

## Speed and traffic

Both are set when you create a machine, or later on its page under **Administration → Virtual machines**. They work at once, also while the machine runs.

- **Network speed in Mbit/s** is the most that a machine can receive and send, for each direction.
- **Traffic per month** is how much it may transfer in a calendar month. You choose whether received data, sent data or both count.

When the traffic is used up, the node either slows the network down to a speed you choose or switches it off. The owner gets a message, and the page of the machine shows it. On the first day of the next month (UTC) everything works normally again. You can also raise the limit at any time.

The panel counts what goes through the network card of the machine. That includes traffic to other machines on the same node. If the panel is offline, the node counts on, but a limit that is reached meanwhile only takes effect when the panel is back.

## Overallocation

In the settings of a node you choose how much more than there really is may be given out, for processors, memory and disks. At first that is 300 % more for processors, nothing for memory and 100 % for disks. The memory of servers counts too.

Be careful with memory. If machines really need more than there is, Linux stops some of them.

## Storage

Under **Virtual machines → Storage** you add more disks of a node. You choose a mounted one, an empty one that is formatted for you, or free space in LVM. Each storage can keep disks, images and backups, or only one of them. The same storages can also keep [servers and their backups](../nodes/#storage). You choose that on the page of the node.

The page also lists every disk of the node and what it is used for. A disk with data on it is never formatted: empty it yourself first if you no longer need the data.

With **LVM**, also with a thin pool as Proxmox creates it, the node makes a new volume in the free space and leaves the existing ones alone. It takes 95 % of what is free. In a thin pool, volumes of others count with their full size. If other programs create volumes there later, watch how full the pool gets.

If a disk is missing in the list, the node does not have it. When the node is itself a virtual machine, add the disk to that machine first.

## Several nodes

Nodes in a cluster share the work. One can keep the images, another the backups, and the others run machines.

1. Give each node a **talk address** in its settings. Nodes use it to exchange data, encrypted. A private network is best. Port 8444 must be open between the nodes.
2. Choose under **What this node does** what each node is for.
3. Create a cluster under **Virtual machines → Nodes and clusters** and add the nodes.
4. Click **Check connections**. You see for each pair whether it works, and how fast it is.

Machines then move between these nodes: under **Administration → Virtual machines**, open the menu of a machine and click **Move to another node**. They are off while their disks are copied. The memory of a running machine is not moved, machines do not start on another node by themselves, and there is no shared storage.

## cloud-init

Cloud images set themselves up at the first start: user, password, SSH keys, programs, commands and updates. Under **Programs, commands and your own cloud-init** you add your own cloud-config or script. How passwords are kept is described under [Sign in](#sign-in). Saving here runs the commands again at the next start, changing the login under **Access** does not.

Machines installed from an ISO have no cloud-init. The page **Network** shows the address and gateway that you enter in the installer. There is no DHCP.

## Backups

Backups run while the machine is on. They contain all of its disks. Under **Backups** you create one or let the panel make them every day or week. With a cluster they can go to another node.

A backup has the state of the disks at one moment, as after a power failure. Databases recover from that, but make a dump of important ones.

## Who can do what

Only administrators with the right **Manage virtual machines, their networks and storage** create machines. With the plugin [Free hosting](../free-hosting/#free-virtual-machines), people can also create their own with a fixed size. Owners start and stop their machine, use its console and screen, change its firewall, open ports within their limit, make backups and install it again. They cannot change its size or addresses.
