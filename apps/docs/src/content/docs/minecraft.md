---

title: Minecraft
description: Players, plugins, worlds and settings without editing files.
---

Airlink looks at the files of a server and recognizes Vanilla, Paper, Purpur, Folia, Fabric, Quilt, Forge, NeoForge and Velocity. The section **Minecraft** then appears in the menu once the game is installed. No special egg is needed. Spigot counts as Vanilla, so it has no plugin page. Bedrock Edition runs, but has no Minecraft section. An administrator can turn off single tools for the whole panel or for an egg.

| Page            | What it does                                                                                                           |
| :-------------- | :--------------------------------------------------------------------------------------------------------------------- |
| Players         | Everyone who played here, with health, position and inventory. Change items, teleport, operators, kick, ban, whitelist |
| Plugins or mods | Search Modrinth, Hangar, CurseForge and Spiget, install with everything that is needed, update, turn off, **Setups**   |
| Worlds          | Cards with a picture, create, download, import, switch, reset, settings, a map, datapacks and resource packs           |
| Game settings   | `server.properties` and the files of Paper and others as a form, the message and icon in the server list               |
| Software        | Change the version or the software                                                                                     |
| Performance     | Ticks per second, a profile with spark, and tested Java flags                                                          |

## Ready-made servers

**Plugins → Setups** turns a server into a complete one: Survival, With friends, Community, Creative, Hardcore, Lobby and others. You choose the name, the world and the plugins. Airlink then

1. makes a new world, or keeps the one you have. The old world stays under **Worlds**,
2. installs the plugins, and a newer Java version if they need it,
3. sets the rules, and ranks such as VIP, Mod and Admin if you want them.

The server restarts once or twice. You can change everything later.

## Players on phones and consoles

The setup **Bedrock players** installs Geyser and Floodgate, and tests the connection. It uses a free port of the server, or adds one. The newest Geyser cannot share the port of the Java Edition.

:::note
Open the port in your firewall for **TCP and UDP**.
:::

Bedrock players have a small logo next to their name on the page **Players**.

Other setups on the same page: voice chat, ranks and permissions, and other game versions.

## Players

Click a player to see the inventory and the ender chest. Click an item to move, change or remove it, or an empty slot to add one. This works for players who are online, and for players who are offline as soon as they join again. The buttons at the top send a message, kick, ban, give or take operator rights, and change the whitelist.

The whitelist is off until you turn it on with the switch on the same page.

## Worlds and map

**New world** offers a normal landscape, a flat or an empty world, the Nether and the End. The **Map** shows what players have explored so far. While the server runs, Airlink asks it to save at most once a minute, so new buildings appear with a short delay.

Under **Resource packs** you upload a pack or find one on Modrinth. Minecraft accepts one pack. Airlink merges several, and you choose which one wins when two change the same file. It also hosts the result for your players.

## Install plugins

Only versions that fit your server are shown. Before anything is installed you see all files, and Airlink checks their checksums. With **automatic updates** Airlink installs new versions that fit by itself.

CurseForge needs a key: **Administration → Settings → Sources**. Some authors there do not allow downloads by other programs. Airlink then names the files, and you add them yourself.

## Change the version

**Software** checks your plugins first and says which have no matching version. It chooses the right Java, and makes a backup before the change. Going back to an older version can damage a world, so restore the backup instead.

## Connect servers

**Connect servers with Velocity** sets up a proxy, the shared secret and the other servers in one step. The servers have to belong to you.
