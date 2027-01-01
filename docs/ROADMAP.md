# Roadmap

- `[ ]` open · `[~]` partly done, with a note · `[x]` done and verified. An item is ticked only when its database, API, permissions, UI, translations, tests and docs are finished.
- Item ids are stable. Refer to them in commits.

**Every phase ends with:** clean installation works · tests and CI pass · permissions tested · mobile, dark and light checked · docs and roadmap updated · known problems listed.

## Phase 0: Plan

- [x] 0.1 Architecture, schema and protocol
- [x] 0.2 Threat model
- [x] 0.3 Design direction with key screens
- [x] 0.4 Design of plugin, theme, translation, permission and job systems
- [x] 0.5 Roadmap
- [x] 0.6 Approval

## Phase 1: Working core

Foundation

- [~] 1.1 Monorepo, CI (format, lint, types, tests, audits, builds), `LICENSE`, `SECURITY.md`, `CONTRIBUTING.md`, changelog. _Open: the tests on GitHub are started by hand, not on every push._
- [x] 1.2 Design tokens, core components, dark, light and system modes
- [x] 1.3 Translation framework, English catalogue, missing-key check, pseudo-locale
- [x] 1.4 Schemas → OpenAPI → typed client pipeline
- [x] 1.5 Central policy layer, boot check and generated authorization matrix
- [x] 1.6 Job system: progress, cancel, retry, logs, recovery after restart
- [x] 1.7 Audit log recording, secret encryption, redacting structured logs, strict CSP
- [x] 1.8 Live events
- [x] 1.9 Health endpoints

Accounts

- [x] 1.10 First administrator from the installer with a password that has to be changed, setup link, login, logout, throttling

Node and daemon

- [x] 1.11 Versioned protocol, enrolment, reconnect, reconciliation, clear mismatch errors
- [x] 1.12 One-command node connection with live progress and diagnostics
- [~] 1.13 Docker runtime interface, container lifecycle, isolation profile, resource limits; static x86_64 and ARM64 builds. _Open: ARM64 is built but was never started, for lack of such a machine._
- [x] 1.14 Servers keep running without panel or daemon; reattach
- [x] 1.15 Direct browser connection with scoped tokens, relay fallback
- [x] 1.16 Protocol, path and egg fuzz targets

Servers

- [x] 1.17 Egg import: `PTDL_v1`, `PTDL_v2`, Pelican `PLCN_v1`–`v3`, JSON and YAML; corpus test
- [x] 1.18 Create server (admin), install job with live log, delete
- [x] 1.19 Config parsers: file, properties, json, ini, yaml, xml
- [x] 1.20 Console: live output, ANSI, history, command input, pause, auto-scroll, copy
- [x] 1.21 Power actions, startup and stop detection
- [x] 1.22 Live CPU, RAM, disk and network graphs
- [x] 1.23 Files: list, folders, open, edit, save, create, rename, delete, upload, download
- [x] 1.24 EULA prompt, never accepted without the user
- [x] 1.25 Loading, empty, error, offline and no-permission states for all phase 1 views

Installation

- [~] 1.26 One-command installer for four distributions: asks for parts, domain and email, or takes options; rerun-safe, requirement checks, HTTPS by IP; flags for domain, TLS, ports, external database, panel-only and daemon-only. _Open: tested on all four systems with its own certificate, by address, and with a test server for Let's Encrypt; not with the real one._
- [x] 1.27 Docker Compose
- [x] 1.31 Documentation site with installation and node guides
- [x] 1.28 `airlink` CLI: status, logs, admin recovery, safe mode

Exit test

- [x] 1.29 A real Paper server and a real non-Minecraft server, clean install to playable
- [x] 1.30 Published idle memory and CPU; console at 1,000 lines per second

## Phase 2: Pterodactyl parity

Accounts and access

- [x] 2.1 Registration (optional), email verification, invites, password reset, SMTP
- [x] 2.2 TOTP, recovery codes, enforced 2FA, optional CAPTCHA
- [x] 2.3 OAuth/OIDC (Discord, GitHub, Google, generic) and account linking
- [x] 2.4 Admin roles with granular permissions and node or server limits
- [x] 2.5 Subusers: permissions, presets, invites, expiry
- [x] 2.6 Ownership transfer
- [x] 2.7 API keys: scopes, expiry, IP limits, last use
- [x] 2.8 SSH keys and SFTP passwords
- [x] 2.9 View as user, visible and logged
- [x] 2.10 Activity log per account, server and globally: filter and export
- [x] 2.11 Account data export and deletion

Files

- [x] 2.12 Move, copy, chmod, archive, extract, multi-select, context menu, breadcrumbs
- [x] 2.13 Drag and drop, folders, resumable chunked uploads
- [x] 2.14 Search by name and content, filter, sort; 50,000 entries stay usable
- [x] 2.15 Fetch from URL with SSRF protection
- [x] 2.16 Recycle bin with retention
- [x] 2.17 SFTP limited by server and permission
- [x] 2.18 File denylist

Servers

- [x] 2.19 Multiple allocations, primary, notes, IPv4/IPv6, TCP/UDP, ranges, automatic extra ports
- [x] 2.20 Per-server firewall
- [x] 2.21 Startup: validated variables, command, image choice, final preview
- [x] 2.22 Edit, reinstall, clone
- [x] 2.23 Suspension with reason, expiry and automatic actions
- [x] 2.24 Transfers between nodes
- [x] 2.25 Mounts, approved by panel and node
- [x] 2.26 Crash detection and restart limits
- [~] 2.27 Disk quotas through the filesystem, fallback, I/O and bandwidth limits. _Open: tests for file system quotas and cgroup v2 run only in CI. The quota test passed there, cgroup v2 limits have no test of their own._
- [x] 2.28 Automatic placement; quotas; self-service creation

Backups

- [x] 2.29 `rustic_core` durability test and final engine choice
- [x] 2.30 Create, restore whole or selected files, download, lock, notes, ignore rules, retention
- [x] 2.31 Local, S3-compatible and SFTP storage
- [x] 2.32 Incremental, compressed, encrypted, integrity checks, consistent snapshots

Databases

- [x] 2.33 MySQL/MariaDB, PostgreSQL and Redis hosts and databases
- [x] 2.34 Rotation, allowed hosts, size, limits, import and export with progress

Automations and admin

- [x] 2.35 Engine with time trigger and power, command, backup, delay actions; timezone, run history, manual run
- [x] 2.36 Admin: users, nodes, locations, servers, eggs, settings
- [x] 2.37 Node maintenance, limits, overallocation, tags, latency, logs, diagnostics
- [x] 2.38 Egg export in Airlink's own format, versions, update from URL, safe update with diff
- [x] 2.39 REST API: pagination, filters, rate limits, idempotency, published documentation
- [x] 2.40 Prometheus metrics

## Phase 3: Better experience

- [x] 3.1 Full design polish; accessibility audit against WCAG 2.2 AA
- [x] 3.2 Task tray: concurrent, survives navigation and reload, progress, cancel, can be disabled
- [x] 3.3 Dashboard: cards, backgrounds, icons, folders, tags, favorites, search, sort, grid and list
- [x] 3.4 Bulk power actions
- [x] 3.5 Command palette and shortcut overview
- [x] 3.6 Passkeys
- [x] 3.7 Devices: location estimate, last use, revoke; security notifications
- [x] 3.8 Mobile console, files and editor; installable PWA
- [x] 3.9 German, RTL, locale formats, per-user language and timezone, community workflow
- [x] 3.10 Privacy Blur
- [x] 3.11 Undo pattern throughout; typed confirmation only where needed
- [x] 3.12 Editor: tabs, find and replace, autocomplete, validation, diff, external change warning
- [x] 3.13 Previews: images, audio, video, Markdown, archives
- [x] 3.14 File version history
- [x] 3.15 Console: search, filters, timestamps, saved commands, completion, log download, redacted sharing
- [x] 3.16 Historical graphs, player counts, readable crash explanations
- [x] 3.17 Server templates and presets
- [x] 3.18 Alerts: thresholds, severity, snooze, acknowledge, pin
- [x] 3.19 Notifications: in-app, email, Discord, webhook, browser push
- [x] 3.20 Analytics: usage, growth, forecast, uptime, player history
- [x] 3.21 Admin overview; user sessions, quotas and activity
- [x] 3.22 Branding, email templates, legal links, feature toggles
- [x] 3.23 Live demo with user and admin views

## Phase 4: Extensibility

- [x] 4.1 Theme SDK: tokens, layouts, navigation, pages, components; versioned
- [x] 4.2 Install, preview, switch and remove themes; fallback; safe mode
- [x] 4.3 Plugin runtime: manifest, processes, events, lifecycle, automatic disabling
- [x] 4.4 Plugin UI: slots, pages, settings forms
- [x] 4.5 Plugin schemas, migrations, permissions, jobs, automations, clean uninstall
- [x] 4.6 Daemon extensions as WebAssembly with capabilities
- [x] 4.7 Honest trust notice and permission review
- [x] 4.8 Store: search, screenshots, versions, checksums, signatures, compatibility, updates, reports
- [x] 4.9 Custom registries and offline installation
- [x] 4.10 Example theme, example plugin, scaffolding CLI, hot reload
- [x] 4.11 Visual egg editor: all fields, live validation, real test install, raw view
- [x] 4.12 Signed webhooks with retries and delivery log
- [~] 4.13 Plugin Free hosting: free servers, websites and virtual machines with a queue, renewal and checks against abuse. _Open: the pages for machines were tested with made up data, not with real KVM._

## Phase 5: Minecraft tools

Each tool can be switched per installation, egg and server, and uses the phase 4 extension points.

- [x] 5.1 Tool switches and software detection
- [x] 5.2 Software and version changer with warnings, Java choice and backup first
- [~] 5.3 Plugin, mod and modpack manager: Modrinth, Hangar, CurseForge, uploads; dependencies, conflicts, pin. _Open: CurseForge needs a key and was only tested without one._
- [x] 5.4 Player manager: whitelist, ops, bans, kick, inventory, stats
- [x] 5.5 Config editors keeping comments and unknown keys, raw switch
- [x] 5.6 World manager
- [x] 5.7 MOTD editor and server icon
- [x] 5.8 Datapack manager
- [~] 5.9 Resource pack manager and merger: hosting, SHA-1, conflicts, Nexo, ItemsAdder. _Open: Nexo and ItemsAdder: folders found and merged, not tested with the paid plugins._
- [x] 5.10 Performance: TPS/MSPT, spark, startup flags
- [x] 5.11 Guided setups: Via, Geyser/Floodgate, LuckPerms, Simple Voice Chat, modpacks, Velocity networks; verify and roll back
- [x] 5.12 Update notices for software, plugins and mods

## Phase 6: Advanced

- [~] 6.1 Subdomains with Cloudflare: A, AAAA, CNAME, SRV, reserved names, blocklist, limits, cleanup. _Open: tested against a stand-in for Cloudflare, not the real service._
- [~] 6.2 HTTP reverse proxy with automatic TLS. _Open: certificates tested with a test server, not the real Let's Encrypt._
- [x] 6.3 Git sync: public, private, branch, subfolder, webhook, conflicts, rollback
- [x] 6.4 Automations: visual builder, conditions, all triggers and actions, templates, retries, loop protection
- [x] 6.5 Database browser: tables, row editing, queries, read-only mode
- [~] 6.6 Radar scanner: local rules, optional VirusTotal, evidence, quarantine, restore. _Open: VirusTotal needs a key and was not tested with one._
- [x] 6.7 Abuse detection: mining, network, sustained overuse
- [x] 6.8 Tickets: categories, priority, assignment, attachments, notes, replies, support grants
- [x] 6.9 Announcements
- [x] 6.10 Public status page
- [x] 6.11 Node backups and restore to another node; drain
- [x] 6.12 Sleep when empty, wake on join
- [x] 6.13 MCP server
- [x] 6.14 Knowledge base and `llms.txt`

## Phase 7: Release

- [x] 7.1 Migration from Pterodactyl: dry run, report, all data, schedules to automations
- [x] 7.2 Migration from Pelican
- [~] 7.3 Migration from Airlink V1 (`main` until 2 October 2026). _Open: V1 has no subusers, schedules or two-factor data that could be moved._
- [x] 7.4 Panel backup and restore, including the key procedure
- [x] 7.5 Auto-updates: channels, window, signature, backup, health check, rollback
- [x] 7.6 CLI complete: diagnostics, backup, restore, update
- [x] 7.7 Uninstall that keeps user data; add domain and TLS in the UI
- [~] 7.8 WHMCS and Paymenter integration guide, tested API and SSO. _Open: guide, API and single sign-on are tested; there is no ready-made module for either shop._
- [x] 7.9 Security review against the threat model
- [x] 7.10 Load tests: p95 below 100 ms at 1,000 servers, 50,000 files, bundle below 250 KB; published results
- [x] 7.11 Complete documentation with tested commands
- [~] 7.12 Signed releases that every server builds itself, 1.0. _Open: 1.0 is not published; published releases have no bill of materials, the lock files of the commit list the libraries._

## Phase 8: Virtual machines (experimental)

- [~] 8.1 QEMU and KVM on a node, turned on in the panel, with a check and automatic installation. _Open: only tried with emulation. Real KVM, the installation and formatting a disk are untested._
- [x] 8.2 cloud-init, ISOs, screen, start log, several disks and storages
- [~] 8.3 Networks: private with ports, routed, WireGuard, firewall. _Open: IPv6, the kernel module of WireGuard and answering for addresses in the network of the node are untested._
- [x] 8.4 Names with DNS records and the limit to single uses
- [x] 8.5 Overallocation, limits for owners, suspension
- [x] 8.6 Clusters: talk address, roles, check, moving machines, backups on another node
- [~] 8.7 Tunnels for nodes without a public address, also through the server of the panel without a daemon there, and machines that never use the line of the node. _Open: only tried with emulation, not on machines of real providers._
- [x] 8.8 Storages of a node keep servers, their backups and machines; servers move between disks
- [ ] 8.7 Moving running machines, high availability, shared storage, DHCP for ISO installations, ARM nodes

## Phase 9: Websites

- [x] 9.1 Static pages, built apps, PHP, WordPress, Node.js and Python, recognized by their files
- [x] 9.2 Subdomains and own domains with proof, main domain, HTTPS on demand
- [x] 9.3 Own section on the dashboard and in the administration, Git, backups, moving and Radar as for servers
- [~] 9.4 Next.js, Express, Vite, WordPress, Flask, Django and FastAPI were tried. _Open: certificates from Let's Encrypt for websites on a real server, projects with yarn._

## Phase 10: Assistant

- [x] 10.1 Models of any OpenAI compatible service, rules for servers, nodes, eggs and roles, limits
- [x] 10.2 Chat on every page with tools for the whole API and for plugins, approvals and a second check
- [x] 10.3 Setup of a server from a description
- [x] 10.4 Repair after a crash
- [x] 10.5 Plans to approve, a checklist of the work, and a card with the address at the end
- [x] 10.6 Versions of a server: undo what the assistant changed, without touching worlds
- [x] 10.7 Choice of model and effort in the chat

## Known problems and next steps

- **Direct access to a node needs a reverse proxy with a certificate.** The daemon cannot request one. Without it everything runs through the panel.
- **Websites go through the panel.** While it restarts, they cannot be reached.
- **One panel process per database.** Two at once are not supported. Servers keep running while the panel restarts.
- **The live demo needs its own host name**, because it uses addresses from the root. `pnpm --filter @airlink/web build:embed` makes a version that runs inside a page at any address, without downloads.
- The interface was tested in Chromium only.
- **The browser tests still describe the design of beta 2** and have to be rewritten.
- **The helper for Windows was tried with Mono on Linux only**, not on a real Windows: editing, saving and the console work there, the setup, tray symbol and terminal window are untested.
- The eggs for Fabric and Bedrock were installed, but no player has joined them. Bedrock needs the services of Microsoft to start, which the test machine could not reach.
- Voice chat, automatic plugin updates and several worlds at once were not tried on a real server yet.
- The check of files in tickets knows the signs of the scanner and VirusTotal. It is no complete virus scanner.
- Servers on file systems without quotas can exceed their disk limit for a short time.
- German is complete. Other languages need volunteers.

## Deliberate placement

- Translation, permissions, jobs and audit recording start in phase 1, because adding them later means rewriting. Phase 3 completes languages and polish.
- Schedules ship in phase 2 on the final automation engine. Phase 6 adds the visual builder.
- Safe mode exists from phase 1, before anything can break the UI.
- The Discord bot is not planned. Only its knowledge base is.
