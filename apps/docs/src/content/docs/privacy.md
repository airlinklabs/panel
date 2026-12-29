---

title: Privacy
description: Which data Airlink stores, and what it sends to others.
---

Airlink sends no statistics to anyone. There is no telemetry that you would have to turn off.

## Requests to others

| To                                                                             | When                                | What it learns                                    |
| :----------------------------------------------------------------------------- | :---------------------------------- | :------------------------------------------------ |
| `github.com`                                                                   | Looking for updates and the store   | The address of the panel                          |
| Let's Encrypt                                                                  | Certificates                        | Domain and address                                |
| Docker registries                                                              | Installing servers                  | The address of the node                           |
| Modrinth, Hangar, CurseForge, Spiget, Mojang, PaperMC and others               | Minecraft tools                     | Search words, checksums and names of players      |
| `sessionserver.mojang.com`, `textures.minecraft.net`, `piston-data.mojang.com` | Pictures of players, items and maps | Address of the panel and ids of players           |
| Cloudflare                                                                     | Names for servers, if set up        | The names                                         |
| VirusTotal                                                                     | Scanner, if set up                  | Checksums, and files of servers only if you allow |
| Google, Discord, GitHub                                                        | Signing in with them, if set up     | Who signs in                                      |
| Services for browser messages                                                  | Notifications, if turned on         | That there is a message. Its content is encrypted |

## What is stored about people

Email address, name, password hash, language, devices with address and browser, notifications, tickets, and the audit log with addresses. Consoles and backups of servers can contain names and addresses of players.

The country shown next to a device comes from a list inside the panel. No address is sent anywhere for it.

People can download their data and delete their account under **Account → Profile**. How long the audit log is kept is set under **Settings**, by default a year.

You can add links to your terms, privacy policy and imprint. They appear on the login pages.
