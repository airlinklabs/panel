---

title: Solve problems
description: Common problems and what helps.
---

Start with these on the machine:

```bash
sudo airlink status
sudo airlink logs
```

If the panel shows a message, [the list of messages](../errors/) explains it.

## Installation

**"Ports 80 and 443 are in use."** Another web server runs there. The installer uses 8880 and 4443 instead. To keep your web server, see [Your own reverse proxy](../install/#your-own-reverse-proxy).

**The browser warns about the certificate.** The machine has no domain, or the certificate authority cannot reach port 80. Point a domain to the machine, open port 80 and run `sudo airlink address panel.example.com`.

**I lost the password from the installer.** `sudo airlink admin reset admin` prints a link to choose a new one.

**The installer says that my domain does not point to this machine.** Compare the A record at your domain provider with the public IP address of the machine. New records can take some minutes. Press Enter to check again. If a service like Cloudflare stands in front of your machine, type `c` to continue.

**"This machine is a … container."** Your provider rents out containers. Servers need a virtual machine (KVM). The panel alone works with `--panel-only`.

## Signing in

**I forgot my password and email is not set up.** `sudo airlink admin reset NAME` prints a link.

**I lost my second factor.** Use a recovery code, or `sudo airlink admin disable-2fa NAME`.

**I am signed out all the time behind my proxy.** The proxy has to pass on `Host` and `X-Forwarded-Proto`, and the address in the browser has to be `AIRLINK_URL`.

## Nodes

**The node is offline.** On the node: `sudo airlink status`, then `sudo airlink logs daemon`. Usually it cannot reach the address of the panel, or its clock is wrong by minutes.

**The node connects, but the console does not open.** Your proxy does not pass on WebSockets.

**"Another Airlink daemon on this machine manages the firewall."** Two daemons run on one machine. The firewall rules of servers of the second one are not active. Stop one of them.

## Servers

**The state stays at "Starting".** The game runs, but the text that means _ready_ never appears. Check **Ready** in the [egg](../eggs/#editor).

**The server stops right after the start.** The last lines of the console say why. Common reasons: too little memory (_Killed_ or code 137), the wrong Java version, or a port that is in use.

**"Permission denied" in the console.** Files were changed from outside. **Reinstall** without deleting files sets the owner again.

**Players cannot join.** Check that the server is running, that the firewall of your provider allows the port, and whether your router forwards it. From another network: `nc -vz node1.example.com 25565`.

**The server cannot reach its database.** Private addresses are blocked. See [Databases](../databases/#add-a-database-host).

**The disk is full, although files were deleted.** The recycle bin counts too. Empty it in the file manager.

**SFTP refuses the password.** The password of your account does not work there. [Create one for the server](../files/#sftp).

## After an update

**"The panel could not be built" or "The daemon could not be built."** Nothing was changed, and the old version still runs. The lines above say why. Usually less than 2 GB of memory or 6 GB of disk space was free, or the machine could not reach GitHub, npm or crates.io. Then run `sudo airlink update` again.

**The panel does not start.** The updater goes back by itself. If it could not: `sudo airlink logs update`.

**A plugin or theme broke the panel.** Open `https://panel.example.com/?safe=1`, or run `sudo airlink safe-mode on`, and turn it off under **Extensions**.

## Ask for help

`sudo airlink diagnostics` writes a file with versions, settings and logs. Passwords and keys are left out. Read it before you share it, because it contains names of your servers and addresses.
