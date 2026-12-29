---

title: Common questions
description: Short answers.
---

**What does it cost?** Nothing. Airlink is free software under the MIT licence.

**Does it run on Windows?** No. Windows servers and machines without Docker are not supported.

**How is it different from Pterodactyl?** It installs with one command, updates itself, has tools for Minecraft, plugins, themes and automations, and its daemon does not need open ports. It reads the eggs and data of Pterodactyl, so you can [move](../migration/).

**Can I use it next to Pterodactyl?** Yes, also on the same machines, while the ports of servers differ.

**Can I host servers at home?** Yes. Forward the ports of the servers in your router. The panel is not required to be reachable from outside.

**Can one panel manage nodes in different countries?** Yes. Use locations to group them.

**What happens to my servers if I stop using Airlink?** Your files are normal files in `/var/lib/airlink`. Backups can be read with [restic](../backups/#without-airlink).

**Is there a live demo?** The source code contains one: `pnpm --filter @airlink/web build:demo` creates a website without a server.
