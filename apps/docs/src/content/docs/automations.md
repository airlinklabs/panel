---

title: Automations
description: Let a server react to times, players, crashes and more.
---

An automation has three parts: **When** something happens, **If** conditions are true, **Then** steps run one after another.

| When    |                                                                                          |
| :------ | :--------------------------------------------------------------------------------------- |
| Time    | At a time, on weekdays, or with a cron expression in your time zone                      |
| Players | Someone joins or leaves, or a number of players is reached                               |
| Server  | Its state changes, it crashes, or CPU, memory or disk are above a value for some minutes |
| Console | A line contains a text or matches a regular expression                                   |
| Others  | A backup is done, a node goes offline, or an address is called from outside              |

**Then** can start, stop and restart, send a command, make a backup, wait, change files, send a message, call an address, or run another automation. [Plugins](../plugins/) can add more steps.

The editor only offers what fits the egg. Everything about players needs an egg for Minecraft, and websites have no commands.

## Start with a template

Restart every morning, nightly backup, message after a crash, restart when memory runs out. Minecraft servers also get: restart with a warning, greet players, stop when nobody plays.

## Names in texts

Texts can contain names in braces, for example `{player}`, `{server}` or `{line}`. The editor shows which ones the trigger offers.

## If a step fails

Each step can be tried again, and you choose whether the next ones run anyway. **History** shows every run with the result of each step. You can only save steps that you are allowed to do yourself.

## Schedules from Pterodactyl and Pelican

**Import schedules** accepts the JSON that these panels export. A [migration](../migration/) moves them for you.
