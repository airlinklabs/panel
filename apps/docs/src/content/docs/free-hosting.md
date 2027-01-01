---

title: Free hosting
description: Give everyone free servers, websites and virtual machines, with a start page, a queue and protection against abuse.
---

The plugin **Free hosting** turns a panel into a free host. Every account can create servers with a fixed size, one if you do not change it. They stop when nobody plays, so that a few nodes are enough for many people. If you like, everyone can also get [free websites](#free-websites) and [free virtual machines](#free-virtual-machines). Both are off until you turn them on.

## Set it up

1. Open **Administration → Extensions → Store**, install **Free hosting**, turn it on and accept its rights.
2. Open **Free hosting** in the administration, and there **Settings**.
3. Choose the **allowed eggs**. Until you choose one, nobody can create a server. **Edit** changes the name, description, category and picture that people see.
4. Set the **fixed size**, with backups, databases and ports, and choose under **Nodes for free servers** how much of each node they may use.
5. Allow people to create accounts under **Administration → Settings**, if you have not yet.

If you only want to offer websites or machines, leave the allowed eggs empty.

Stopped free servers count only for storage and ports. So you can have many more servers than fit into the memory at once.

## What people see

Visitors land on a start page with the games, the size of a server and the queue, and with the websites and machines you offer. After they sign in, **Free hosting** in the menu creates their server, starts it and shows when it stops. Websites and machines have their own tab there.

## Change the pages

Under **Free hosting → Pages** you change what people read on the start page and on the page **Free hosting**:

- The headline, the text, the button and a picture at the top
- The sections, such as **How it works** and **Rules**: choose on which page each one is shown, sort them, and click **Edit** to change the title and content. A section has the same content on both pages.
- Own sections, with a link if you like
- The banner on the dashboard that offers a free server: turn it on or off

Empty fields show the usual text in the language of the reader. A text of your own is the same for everyone. These words in a text are replaced:

| Word        | Becomes                                |
| :---------- | :------------------------------------- |
| `{memory}`  | Memory of a server                     |
| `{cpu}`     | Processor of a server                  |
| `{disk}`    | Storage of a server                    |
| `{minutes}` | Minutes without players until it stops |
| `{servers}` | Servers for each account               |
| `{places}`  | Servers that can run at the same time  |
| `{free}`    | Places that are free right now         |

## Categories

Under **Settings → Categories** you add groups, for example Minecraft. Then choose the category of an egg with **Edit**. The start page shows the eggs in these groups, and people pick a group first when they create a server. Eggs without a category are under **Other**.

## Available features

Under **Available features** you turn off what people should not have, for example databases, SFTP, automations or the plugin manager. It disappears from all free servers when you save. The API and SFTP refuse it too. Administrators keep everything except for the Minecraft tools, which are off for the whole server.

The [assistant](../assistant/) starts off, because every message costs what your AI service charges. It also has a switch for websites and machines.

Automations that people created before keep running, also if you turn off what they use.

Without **Files**, the pages for worlds and game settings are gone too, because they work with files.

## The queue

Each node has a percentage of its memory for free servers, 30 percent if you do not change it. A node with 32 GB and 30 percent has 9.6 GB for them, which is enough for 4 servers with 2 GB at the same time. Only the memory is counted. The part is not kept free: your other servers can use it too.

- When all places are in use, a server that is started gets a number. It starts by itself when it is its turn, and its owner gets a notification.
- This is true for every way to start a free server: the console, automations, the API, and also for administrators. Your other servers are not affected.
- Without players, the server stops after 5 minutes. You can change this time. While nobody is on, a countdown is shown above every page of the server. It is gone as soon as someone joins.
- Some eggs cannot tell how many people play. Their servers stop after a fixed time, 60 minutes if you do not change it.
- Every node has its own queue. You can also limit the number of servers on all nodes together with **Servers at the same time**.
- If you untick a node, free servers that are already there cannot start any more.
- After a restart or a crash, the place stays reserved for 45 seconds.

### Other servers

All other servers have no queue. They start at once, even when a node has promised more memory than it has. If you prefer that they wait too, turn on **Let them wait when a node is full** and choose how much of the memory running servers may use. A server that waits shows its number on its page and starts by itself.

## Free websites

Under **Free hosting → Websites**, turn on **Offer free websites** and click **Save**. Websites are always online, so there is no queue. Each one books its memory on a node for good. When no node has room, nobody can create another one.

| Setting                                 | What it does                                                                                          |
| :-------------------------------------- | :---------------------------------------------------------------------------------------------------- |
| **Websites for each account**           | 1 if you do not change it                                                                             |
| **New websites a day for each account** | 3 within 24 hours if you do not change it. Deleted ones count too. 0 means no limit                   |
| **Websites in total**                   | 0 means no limit                                                                                      |
| **Days until people have to extend**    | See [Renewal](#renewal)                                                                               |
| **Allowed kinds**                       | Static pages, React and similar, PHP and WordPress. Node.js and Python run own programs and start off |
| **Fixed size**                          | Memory, storage, processor, backups and databases                                                     |
| **Domain for new websites**             | One of your [connected domains](/panel/websites/#domains). People choose the name in front of it      |
| **Domains for each website**            | The first one counts too                                                                              |
| **Nodes for free websites**             | How much of the memory of each node they may book. This is on top of the part for free servers        |
| **Available features**                  | The same as for servers. Terminal and assistant start off                                             |

People enter a name, an address and, if they like, a Git repository. Everything else is on the page of the website, the same as for [other websites](/panel/websites/). They cannot take names that you reserved for a domain, and have to prove that a domain of their own belongs to them.

## Free virtual machines

Virtual machines are [experimental](/panel/virtual-machines/) and need a node with KVM that has them turned on. Then open **Free hosting → Virtual machines**:

1. Turn on **Offer free virtual machines**.
2. Choose the **allowed systems**. People can install only these, also later.
3. Tick at least one node and choose how much of its memory running machines may use. At the start, none is chosen. If you do not choose a network, machines get one behind the address of the node.
4. Check the **fixed size** and click **Save**.

People only choose a name and a system. The machine gets a safe password by itself, which they [find on its page](/panel/virtual-machines/#sign-in) and can change there.

Machines have a queue like servers. It looks at the memory of running free machines on each node, and at **Machines at the same time**. A machine that waits starts by itself when it is its turn. Starts from the page of the machine and through the API wait too.

Nobody can tell whether a machine is in use, so it does not stop by itself when it is idle. With **Longest time in hours**, it stops after this time and can be started again. If somebody waits, the place goes to them.

Under **Safety** you decide:

- Whether incoming connections are closed at first. People then open what they need in the firewall of the machine, including SSH.
- Whether owners may allow outgoing mail. Port 25 is always closed at first, because hacked machines send spam through it.
- Whether each machine gets a name by the rule of its node.
- After how many minutes with a busy processor you get a notification. The machine keeps running.

## Renewal

Websites and machines that everyone forgot would take places forever. So people have to confirm every 30 days that they still need them, or after the number of days you choose. 0 turns this off.

They can do it in the last 7 days, and get a notification 3 days before the end. Without an answer, the website or machine stops. Its files stay, and one click on **Keep it** brings it back.

## Protection against abuse

| Check                                                         | When         | What happens                    |
| :------------------------------------------------------------ | :----------- | :------------------------------ |
| Programs that do not belong to the start command of the egg   | Every minute | The server is blocked           |
| Known miners, by the name or the options of a program         | Every minute | The server is blocked           |
| Dangerous files, with the malware scanner of the panel        | Every hour   | The worst ones block the server |
| High use of the processor for 4 minutes although nobody plays | Every minute | You get a notification          |

On websites, Airlink looks for known miners and dangerous files. A website with a busy processor for 30 minutes gives you a notification. Other programs are not checked, because websites build and run different ones.

Nobody can look into a virtual machine, so its programs and files are not checked. You only see how busy its processor is, and can suspend it from its menu under **Administration → Virtual machines**.

A blocked server is stopped and suspended. **Free hosting → Abuse** shows the reason. There you can unblock it, or allow the program for this server.

If an egg needs more programs than its start command names, add them under **Also allowed programs**.

:::note[This does not find everything]
A miner inside of a Minecraft plugin runs in the same program as the game. Only the scan of the files and the use of the processor can give it away. The fixed size limits how much such a server can take.
:::

## Good to know

- Changes of the size, backups, databases and ports are for new servers. **Use for existing servers too** changes the others. Websites and machines have the same button. Machines without IPv4 get it there too, with ports, and use it after their next start. The storage of a machine never changes.
- In 24 hours, someone can create 3 servers, 3 websites and 3 machines. Deleted ones count. Change it with **New servers a day for each account** and the same field for websites and machines. 0 means no limit.
- A deleted virtual machine is gone for good, and so are its backups.
- People can bring back the server they deleted for as long as the panel keeps deleted servers. Only administrators can bring back one that an administrator deleted.
- If you turn the plugin off, everything stays and can be started without a queue.
