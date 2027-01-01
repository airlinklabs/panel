# Changelog

This project follows [semantic versioning](https://semver.org). The newest release is on top.

## [Unreleased]

- **Assistant:** a chat next to every page that reads, explains and does things with your rights: servers, files, console, plugins, websites, virtual machines, administration and add-ons. What you ask for runs at once, other changes wait for a click. Works with every OpenAI compatible service, also with a model on your own computer
- **Setup from a description:** write what you need, such as a Discord bot, a game server, a website or a virtual machine. The assistant chooses egg, version and settings and tests the result. For Minecraft it takes the place of the ready-made setups, which stay one click away
- **Plan first:** the assistant shows what it will build and why, with the EULA of Minecraft in the same step. After one click it works through a checklist and ends with the address to copy
- **Questions in plain words:** before a change you see what it means, with the old and the new value and without code. On your own servers the assistant asks before it uses your administrator rights
- **Fewer tokens:** the assistant looks up several things at once, gets special tools only when it needs them and sends much shorter lists
- **Versions:** before the assistant changes a server, the panel keeps its files and startup settings. Undo it in the chat or on the new page **Versions**. Worlds, player data and databases stay as they are. Needs the new daemon
- **Model and effort** can be chosen in the chat, as far as you allow it
- **Repair after a crash:** the assistant finds the cause and suggests a repair or does it, as you choose for each server
- **Assistant for some:** other models or none for servers, nodes, eggs and roles, limits for each day, and a switch for each server, website and machine, also in templates and through the API. Free hosting 2.4 leaves it off for free ones
- **Fixed:** the notification about a crash led to a page that does not exist
- **Start command only for administrators:** it is changed under **Admin → Startup** of a server and no longer on the page **Startup**. **Users can change the start command** allows it for one server
- **Image preview:** images open over the whole window and much faster. The arrow keys lead to the other images of the folder, a click shows the full size, and tiny textures stay sharp
- **Open on this PC:** right-click a file to open it with the program your PC uses for it, through the Airlink app. If the app is missing, the panel offers the download. Everything else opens in the browser, and the old options and questions about programs of the PC are gone
- **Fixed:** in the editor, the search stays open and the text stays where it is when the file changes on the server, for example a log. The search bar is at the top, readable and translated
- **Fixed:** searching in all folders shows sorted results with the word marked, a found line opens at that line, and opening a found folder shows what is in it
- **Fixed:** the file list no longer has a second scroll bar inside the page
- **Tidier administration:** 11 entries instead of 25. What belongs together is one entry with tabs: Settings also has webhooks, updates, backups and the migration, Nodes has IP addresses, tunnels, domains, backup targets, database hosts and mounts, Security has accounts, login services and Radar, and Activity has the log and the tasks. Old addresses still work
- **A page for every server, website and machine in the administration:** with owner, limits and all actions, for machines also disks, addresses, name and ports. **Admin** on the right of the tabs leads there
- **Simpler pages for owners:** they no longer show private addresses, disks, tunnels and other things that only administrators change. Administrators see the same there as everyone else. Owners can delete a server or give it away only if **People can create servers themselves** is on
- **A better first sign-in:** after your own password you choose picture, username and email, and Airlink asks whether you want to move from Pterodactyl, Pelican or Airlink V1
- **Many more tools for AI clients (MCP):** administrators can let them look after nodes, servers, websites, virtual machines, users, tickets, settings and updates. Changes still wait for approval, which now also shows the names behind the ids
- **Rate limits in the settings:** under **Security → Accounts and login**, for people and API keys, visitors, AI clients and plugins
- **Limit for new free servers a day:** you choose how many servers, websites and machines an account can create in 24 hours (Free hosting 2.3). Before, it was always two more than the account can have
- **Daybreak in the store:** a theme with a white sheet on a sunrise gradient and small server cards
- **The page of a node has tabs:** overview, ports and internet, storage
- **IPv4 for every virtual machine:** a new machine without an IPv4 address of its own shares the one of its node and gets 4 random ports there, one of them for SSH. Before, it had no IPv4 at all if only an IPv6 network was chosen. The private network is created if there is none. For existing machines, use **Network → Add shared IPv4**, or in Free hosting 2.2 **Use for existing machines too**
- **Ports of machines come from the list of the node:** servers and machines only get ports that you added under **Ports** of the node, and never the same one. The list shows which machine uses a port. Ports that machines already have are added by the update. **Add more if your nodes have few: each machine needs 4**
- **Fixed:** with PostgreSQL 18, deleting something that is still in use shows the reason instead of an internal error
- **Fixed:** machines and servers behind a tunnel show the public address of the tunnel everywhere. Lists, the header of a machine and the ports of a server showed an address of the node or one from inside it
- **Change and delete single ports of a node:** also when a server or a virtual machine uses them. It keeps the port under the new number, and a Minecraft subdomain follows
- **Fixed:** some pages could be scrolled far below their content, for example those with a long table
- **New nodes start with 20 ports:** no other node has the same ones, so nodes can share one address
- **Fixed:** folders and files open when you click on their name, and the path and **Up** in the file manager work again. A double click next to the name works too, because the bar for chosen files is now below the list and no longer moves it. Folders with a number as name, such as `2024`, open too
- **Favicon:** choose the icon in the tab of the browser next to the logo, under **Settings → Appearance**
- **Footer:** the panel, the login page and the public pages say that they run on Airlink, with links to its website and code. Turn it off under **Settings → Appearance**
- **Automatic updates of nodes:** the daemon is updated by itself too when only its own code changed (channel `source`). Nodes really go one after another, and if one fails, the others wait and administrators are told
- **Fixed:** administrators with the built-in role get notifications about the panel, for example new versions and failed backups of the panel
- **Storage of a node:** each disk can keep servers, their backups, virtual machines, or all of them. You choose it on the page of the node, pick a disk when you create a server, and move servers between disks. Needs the new daemon
- **Short addresses for plugins:** their pages are now at addresses like `/admin/free-hosting` instead of `/admin/x/dev.airlink.free-hosting/manage`. Old links lead to the new ones
- **Fixed:** after opening a page of a plugin, the menu leads to other pages again
- **Login of a machine:** the overview shows address, user name and password to copy, and both can be changed there. The password is stored encrypted and only the owner can see it
- **Free virtual machines:** they get a safe password by themselves, so nobody has to enter a password or an SSH key (Free hosting 2.1)
- **Traffic per month:** virtual machines, servers and websites can have a limit. When it is reached, the network becomes slow or goes off until the next month, and the owner gets a message. Their pages show what was used
- **Network speed:** the setting is now next to memory and disk instead of under the advanced limits. The limit of servers was eight times stricter than what you entered. **Servers with such a limit get faster after the update**. Uploads now also reach the speed that is set
- **Network graph of machines:** shows the speed. Before, it showed everything since the start
- **Disks of a node:** the page Storage of the virtualization shows every disk and what it is used for. Free space in LVM, also in thin pools as on Proxmox, can be used as storage
- **Join your Discord server:** whoever signs in with Discord can be added to a Discord server you choose. Off until you turn it on in the login service
- **Documentation of the API:** examples for servers, files, the console and live events, a list of all requests and rights, and an example for every request. Requests for files and the console are now also described in `openapi.json`
- **Accounts without a password:** whoever signs in with Discord or another service confirms deleting a server and other sensitive actions there. Until now the panel asked for a code from an authenticator app, even if none was set up
- **Discord login with an authenticator:** the panel now asks for the code. Before, it went back to the login page without a word
- **Nodes without a public address:** a node at home can use the line of another node, for example the one on the server of the panel, or any WireGuard server. Servers, machines and SFTP are reachable at that address. See **Internet connection** on the page of the node
- **All traffic through the server of the panel:** a node can use the line of the server the panel runs on, without a daemon there. Servers, machines, SFTP, websites and browsers then use only its address. Needs the installer, not Docker Compose
- **Machines never on the line of the node:** a setting of the virtualization, off at first. Traffic of machines then leaves only through a tunnel, and stops if the tunnel is down
- **Private networks through WireGuard:** choose the way to the internet for each private network
- **WireGuard installs itself:** a tunnel can be added to a node without WireGuard. The daemon installs it
- **Fixed:** `openapi.json` of a panel contains its address, so tools send requests to the right place without setting it by hand

## [3.0.0-beta.1]

- **Airlink v3:** the panel and the daemon now have a repository of their own, [panel](https://github.com/airlinklabs/panel) and [daemon](https://github.com/airlinklabs/daemon). The installer and `airlink update` bring both together
- **Free websites and virtual machines:** the plugin Free hosting 2.0 offers them next to free servers. You choose for each the number, size, nodes, allowed kinds or systems and features. Machines have a queue, and both stop if nobody renews them
- **Limits for owners:** which kinds of websites they can publish, which systems they can install on a machine, and whether they may allow outgoing mail
- **New for plugins:** a guard for starts of virtual machines, their events, and a place above every page of a machine
- **HTTPS for websites:** works even if the panel itself has no domain
- **Smaller releases:** the web server Caddy comes straight from its own project, checked against a fixed checksum
- **Virtual machines in the administration:** the list works like the one of the servers, with all machines, a search for name, address or owner, and a menu to edit, move, suspend and delete them. Their settings no longer contain these actions

## [1.0.0-beta.4]

- **Websites:** static pages, React and similar, PHP, WordPress, Node.js and Python, recognized by their files. They come from an upload or from Git
- **Domains for websites:** subdomains or own domains with HTTPS that renews by itself. Connected domains also work without Cloudflare, with one wildcard record
- **Separate places:** servers, websites and virtual machines each have an own section on the dashboard and in the administration. Only administrators create them, and Radar scans websites too
- **Search:** finds single settings, also by other words, with typing mistakes and in English or German, and points them out on the page. Inside a server, website or machine, its own pages come first
- **Names:** "game servers" are now just "servers", because they run bots and other programs as well
- **Virtual machines (experimental):** a node can run KVM machines next to servers. You turn it on for each node in the panel, and the daemon installs QEMU if the node fits
- **Machines:** cloud-init, ISOs, a console and a screen in the browser, several disks, backups while they run, a firewall and limits for owners
- **Dashboard:** machines appear next to the servers and look the same. Only administrators create them, under **Administration → Virtual machines**
- **Deleted servers:** restore them from the bell instead of boxes on the dashboard
- **Notifications:** the bell shows the newest ones, with buttons to load more, mark all as read and clear the list
- **Addresses for machines:** IPv4 and IPv6, routed, in the network of the node, private with open ports, or through WireGuard from another server
- **Names for machines:** every machine can get one, such as `ssh-01.node-01.example.com`, if you like only for SSH
- **Clusters:** nodes exchange images, disks and backups over an own address, and machines move between them
- **Overallocation:** how much more processor, memory and disk a node may give out
- **Updates from source:** `airlink update --channel source` builds the newest code on your machine in seconds
- **Free hosting:** a plugin in the store. Everyone gets free servers with a fixed size, with a start page, a queue, a countdown when nobody plays, own texts and pages, categories, names and pictures for eggs, and a search for miners and foreign programs
- **Queue by resources:** you choose how much memory of each node free servers may use, the rest waits. Other servers can wait too, if you turn it on
- **Overbooking:** memory and CPU of a node have no limit unless you set one
- **Number of players:** right at once when someone joins or leaves
- **New for plugins:** guards that refuse a start, a new server, a deletion or a new account, public pages and an own start page, the list of programs in a server, a place above every server page, more events, notifications for administrators
- **Available features:** turn off files, databases, SFTP and more for a single server or a template
- **Server pages as tabs:** the sidebar stays short
- **Edit a server:** name, owner, egg, limits, start command and variables in one dialog
- **Card backgrounds:** administrators set a picture for an egg or a single server. Own backgrounds of users are gone
- **Tags:** add them one by one with Enter. Own icons of users are gone, cards show the icon of the server
- **Folders:** drag servers into them
- **Eggs in the store:** Paper, Purpur, Fabric, Vanilla, Velocity, Bedrock, Node.js and Python
- **Programs on the PC:** on Windows, files open in your own editor and the console in a terminal window
- **Editor:** every file has a window of its own, so several can be open at once
- **Console:** pausing keeps the output, a wide search field with all its buttons, the filter as a menu, a clearer history
- **Dialogs:** new tickets, invitations, repositories and all others are popups in the middle
- **Look:** the admin section shows what is needed often and the rest with one click, Git is part of the settings, icons in every menu, a calendar for dates, no gaps between cards
- **Colors in the editor:** config files show `&c`, `§c`, hex colors and MiniMessage as in the game, gradients included
- **Plugins:** files added by hand show their logo, and the list opens faster
- **Sidebar:** the server you opened last stays in the sidebar on every page
- **Support:** people who answer tickets see all tickets there
- **Overview for administrators:** links to the Discord server, the documentation, the source code and Ko-fi
- **Files:** on Windows, the first file asks whether files should open in the editor of the PC
- **Fixed:** changing a location through the API without a change failed
- **Fixed:** changing one limit through the API reset the others that were not sent
- **Fixed:** requests of plugins to the panel failed, a stop while a game was still starting was lost
- **Fixed:** heads of Bedrock players, gaps in the game settings, names that broke in server cards
- **Fixed:** showing tasks no longer moves the page, files need no empty space below a short list
- **Built on your server:** a release only names the signed code, and your machine builds the panel and the daemon itself. That needs 6 GB of free disk space and about 2 GB of free memory. Docker Compose builds its images as well
- **Preview of websites:** the overview shows how the page looks
- **Automations fit the egg:** examples, triggers, conditions and actions about players only appear for Minecraft

## [1.0.0-beta.3]

- **New look:** cleaner sidebar, header, dialogs and sign-in page, profile pictures, pictures change with a click
- **Tasks:** only in the task manager, and results appear without a reload
- **Dashboard:** sorting by last viewed, servers of others for administrators and support
- **Players:** cards with heads, items as in the game, live inventory that can be changed, all actions in one place
- **Worlds:** cards with a picture, download, creation with a visual choice, world settings and a live map
- **Setups:** complete servers with world, plugins, ranks and settings. Bedrock, voice chat, ranks and other versions with a form
- **Plugins and mods:** logos, automatic updates, a store for resource packs
- **Console and editor:** in windows of their own
- **Support:** tickets list the rights that were given and open the server, and attached files are checked for malware
- **Eggs:** exported in the Airlink format only
- **Fixed:** check for updates, plugins that need a newer Java, Geyser with the new connection method of Bedrock

## [1.0.0-beta.2]

First version, written from scratch: a panel in TypeScript and a daemon in Rust.

- **Servers:** eggs from Pterodactyl and Pelican, console, files, backups, databases, automations, subusers, moving between nodes
- **Minecraft:** software, plugins, mods and modpacks, players, worlds, resource packs, performance, sleeping when empty
- **Installer:** asks for what to install and for the domain, sets up HTTPS and creates the first administrator
- **Administration:** roles, nodes behind NAT, tickets, alerts, analytics, status page, scanner, subdomains and web addresses
- **Extending:** themes, plugins, a store, webhooks, a public API and an MCP server
- **Moving:** from Pterodactyl, Pelican and Airlink V1. See the [guide](apps/docs/src/content/docs/migration.md).

What is not finished is in the [roadmap](docs/ROADMAP.md#known-problems-and-next-steps).
