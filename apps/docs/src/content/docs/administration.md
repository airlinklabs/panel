---

title: Run a panel
description: People, limits, alerts and support.
---

## People and roles

New people can register themselves, be invited, or sign in with Google, Discord, GitHub or any service with OpenID Connect. All of this is off until you turn it on under **Security**.

### Add people to your Discord server

Whoever signs in with Discord can join a Discord server of your choice automatically. This is off by default.

1. Open your application in the [Discord developer portal](https://discord.com/developers/applications), create a bot token under **Bot**, and invite the bot to your server with the permission **Create Invite**.
2. In the panel, change the Discord login service under **Security** and turn on **Add people to a Discord server when they sign in**.
3. Enter the ID of the server and the bot token. The bot must belong to the same application as the client ID.

Discord then asks people for the permission to join servers for them. It happens at every login, so someone who left the server is added again the next time. If joining fails, for example because the person is banned there, the login still works and the reason is in the log of the panel.

A **role** gives administrator rights. It can be limited to single nodes or locations, so a colleague can manage only one of them. Nobody can give more rights than they have, and the last full administrator cannot be removed.

**View the panel as …** in the menu of a person shows what they see, for support. A banner is visible all the time, both names are in the audit log, and passwords cannot be changed.

## Where to find what

| Entry                | What is there                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------------- |
| **Overview**         | State of the panel, alerts, analytics                                                                    |
| **Settings**         | Name and address of the panel, appearance, self-service, email, webhooks, updates and backups, migration |
| **Servers**          | Servers, eggs, templates                                                                                 |
| **Websites**         | Websites                                                                                                 |
| **Virtual machines** | Machines, system images, the nodes and clusters they run on, their storage                               |
| **Nodes**            | Nodes, IP addresses and tunnels, domains, backup targets, database hosts, mounts                         |
| **Users**            | People and roles                                                                                         |
| **Tickets and news** | Tickets and announcements                                                                                |
| **Security**         | New accounts, two-step login, login services, Radar and its scanner                                      |
| **Activity**         | Who did what, and all tasks                                                                              |
| **Extensions**       | Plugins, themes and the store                                                                            |

The dashboard and the pages of a server, a website or a machine are the same for everyone, also for administrators. They show only what its owner needs. **Admin** on the right of the tabs leads from there to the page where you change limits, owner, addresses and disks.

## Self-service

With **People can create servers themselves**, everyone can create servers within the limits of their account: number, memory, disk and CPU. **Templates** offer them ready combinations of egg and limits. They can also delete their servers and give them to someone else. Without this setting only administrators do that.

## Servers

**Administration → Servers** lists everything. Select several to start, stop, suspend or change them together. A click on a name opens its page for administrators. From the menu of a server you can also

- **move** it to another node: the server stops, its files are copied and checked, and it starts there again. If something fails, it stays where it was.
- **copy** it, or save it as a template,
- **suspend** it. Its files stay, but nobody can start it.

Deleted servers can be restored for a day, in this list or from the bell of their owner.

[Websites](../websites/) and [virtual machines](../virtual-machines/) have their own lists under **Administration**, which work in the same way. Only administrators create them, unless you offer free ones with the plugin [Free hosting](../free-hosting/). A deleted virtual machine cannot be restored.

## Appearance

Under **Settings → Appearance** you choose the logo, the favicon (the small icon in the tab of the browser), the color of the main buttons and the background of the login page. [Themes](../themes/) change more.

A small footer tells people that the panel runs on Airlink. It is on by default. Turn off **Show a footer about Airlink** to hide it everywhere: in the panel, on the login page, on public pages of plugins and on the status page.

## Alerts

Under **Alerts** you say when you want to know something: a node is offline, a disk is almost full, a server uses its CPU for hours, backups or tasks fail. **Notifications** in your account decide how it reaches you.

`/metrics` offers numbers for Prometheus when `AIRLINK_METRICS_TOKEN` is set. See [Configuration](../configuration/#the-panel).

## Announcements, tickets, status page

- **Announcements** appear at the top of the panel, for everyone, or only for administrators, certain people, nodes or servers.
- **Tickets** give people a place to ask for help, with a link to their server. Turn them off if you use something else. If somebody gives access to a server, the ticket lists the rights and has a button to open the server. The search finds it too, under **Servers of others**.
- The **status page** at `/status` shows everyone whether your nodes work.

## Scanner

The scanner under **Security → Radar** looks for miners, stolen logins and known malware in servers and websites. It never deletes anything. You see what it found and why, and decide. It asks VirusTotal only for checksums, and sends files only if you allow it.

Files in tickets are checked as well, as soon as they arrive. Only support sees the result next to the file: nothing found, look at this first, or malware suspected. Airlink looks into `zip` and `jar` files. It says so when it could not read a file, for example a `rar` archive or one with a password. With a key for VirusTotal it also asks for the checksum. The file itself is never sent.

:::caution
A check finds known signs only. Do not run a file from a stranger because nothing was found.
:::

## Audit log

Under **Activity**, every change by a person, API key, plugin or automation is listed, with the address it came from. You can filter and export it. It is kept for a year.

## Edit a server

Open the server under **Administration → Servers**, or click **Admin** on the right of the tabs of a server. There you change what was set when it was created: name, owner, egg, limits, available features, runtime, start command and variables. To change the node, choose **Move to another node** in the menu at the top.

### Start command

Only administrators change the start command, on this page under **Startup**. Others see it on the page **Startup** of the server, but cannot edit it. To allow it for one server, turn on **Users can change the start command**. Then everyone with the right to change startup settings can do it there. They can still choose the runtime, the variables that the egg leaves to them and, for Minecraft, one of the ready-made sets of Java flags without it.

Turn it on only for people you trust with it: their own command can ignore variables that the egg locks, and show the value of hidden ones.

### Speed and traffic

Among the limits of a server you find **Network speed in Mbit/s**, for each direction, and **Traffic per month**. When the traffic of a month is used up, the node slows the network of the server down or switches it off, whichever you choose. The owner gets a message. On the first day of the next month (UTC) it works normally again. The page **Network** of the server shows how much was used.

Both need the program `tc` and the firewall of the daemon on the node, which is on by default. The daemon has to be as new as the panel. [Virtual machines](../virtual-machines/#speed-and-traffic) have the same settings.

After you change the egg, the files stay. The start command and the runtime follow the new egg if you had not changed them.

## Backgrounds of server cards

Open an egg under **Administration → Servers → Eggs** and choose a picture under **Background of server cards**. All servers with this egg show it on the dashboard. To give one server its own picture, choose it when you create or edit the server. Only administrators can change these pictures.
