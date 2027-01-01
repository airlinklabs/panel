# Airlink v3 architecture

How Airlink is built and why. Threats and mitigations are in [THREAT_MODEL.md](THREAT_MODEL.md), the interface in [DESIGN.md](DESIGN.md), the schedule in [ROADMAP.md](ROADMAP.md).

Contents: [1 Overview](#1-overview) · [2 Stack](#2-stack) · [3 Repository](#3-repository) · [4 Panel](#4-panel) · [5 Authorization](#5-authorization) · [6 Jobs](#6-jobs) · [7 Panel–daemon protocol](#7-paneldaemon-protocol) · [8 Browser to node](#8-browser-to-node) · [9 Daemon](#9-daemon) · [10 Eggs](#10-eggs) · [11 Backups](#11-backups) · [12 Themes](#12-themes) · [13 Plugins](#13-plugins) · [14 Translation](#14-translation) · [15 Database schema](#15-database-schema) · [16 Installation and TLS](#16-installation-and-tls) · [17 Testing](#17-testing-and-ci) · [18 Verified](#18-verified) · [19 Risks](#19-known-risks)

## 1. Overview

```mermaid
flowchart LR
  B[Browser / PWA] -->|HTTPS: REST + live events| E[Caddy: TLS]
  K[API key / MCP client] -->|HTTPS| E
  E --> P[Panel: API + worker]
  P --> DB[(PostgreSQL)]
  P -->|local RPC| H[Plugin host processes]
  D1[Daemon, node 1] -->|outbound WSS: control| E
  D2[Daemon, node 2, behind NAT] -->|outbound WSS: control + relayed streams| E
  B -. direct WSS/HTTPS with scoped token .-> D1
  D1 --> C1[Containers]
  D2 --> C2[Containers]
```

**Trust boundaries**

| Boundary         | Rule                                                                                                                                     |
| :--------------- | :--------------------------------------------------------------------------------------------------------------------------------------- |
| Browser → panel  | Nothing from the client is trusted. Every route declares a policy.                                                                       |
| Panel → node     | The panel instructs a node. The node still refuses anything outside its local, root-owned limits (allowed mounts, port ranges, runtime). |
| Node → panel     | A node is **untrusted input**. It may only speak about servers assigned to it.                                                           |
| Node → node      | No standing trust. Transfers use one single-use, panel-signed grant.                                                                     |
| Container → host | Containers are hostile.                                                                                                                  |
| Plugin → panel   | Panel plugins are **trusted code**, isolated for reliability and not for security. Daemon plugins are sandboxed.                         |

**State ownership.** PostgreSQL holds desired state. Each daemon holds a local SQLite copy of the desired state for its own servers and is the authority on observed state. Either side can disappear and both converge again by reconciliation.

## 2. Stack

Versions were read from the registries on 2026-12-28. Lockfiles pin exact versions.

| Area              | Choice                                                              | Reason                                                                                                                |
| :---------------- | :------------------------------------------------------------------ | :-------------------------------------------------------------------------------------------------------------------- |
| Runtime           | Node.js 26 LTS, pnpm workspaces                                     | Longest current LTS. Node has the permission model used for plugin processes.                                         |
| Language          | TypeScript 7 for type checks                                        | Fast. Both client generators fail on it today, so codegen runs in an isolated package pinned to TypeScript 6 (§18).   |
| API               | Fastify 5 + Zod 4 + `@fastify/swagger`                              | Mature. Its encapsulated plugin scopes suit per-module policy hooks. Response schemas strip undeclared fields.        |
| Database access   | Kysely with plain SQL migrations                                    | Typed queries without hiding SQL. Plugins need ordinary SQL migrations in their own schema. Drizzle is still pre-1.0. |
| Jobs              | graphile-worker for delivery + our `jobs` table as the truth        | PostgreSQL only, and enqueues in the same transaction as the change that caused it.                                   |
| Web               | React 19, Vite 8, TanStack Router + Query, Tailwind 4               | As requested.                                                                                                         |
| Components        | Base UI (stable 1.x)                                                | Headless and accessible, with one package for all primitives.                                                         |
| Editor / terminal | CodeMirror 6 / xterm.js 6, both lazy                                | CodeMirror works on touch devices and is far smaller than Monaco.                                                     |
| Charts            | uPlot, lazy                                                         | Small and fast on live data.                                                                                          |
| Translation       | Own small ICU formatter and extractor                               | The library we planned to use added more code to the first page than the few plural and select forms need.            |
| Lint and format   | Biome                                                               | One tool with no TypeScript API dependency. typescript-eslint does not accept TypeScript 7 yet.                       |
| Protocol          | Protobuf over WebSocket (`prost`, `protobuf-es`)                    | Compact and typed in both languages.                                                                                  |
| Daemon            | Rust 2024, Tokio, Axum 0.8, bollard, rustls, russh, rusqlite, wasmi | Static musl builds for x86_64 and ARM64.                                                                              |
| Edge              | Caddy                                                               | Automatic TLS that can be reconfigured live, so a domain can be added from the UI.                                    |
| Docs              | Astro Starlight                                                     | Static, searchable, translatable. Also emits the Markdown for `llms.txt`.                                             |

**Changes from the suggested defaults:** none in kind. PostgreSQL 15 is the minimum, because Debian 12 ships it. Supported systems are Ubuntu 24.04 and 26.04 and Debian 12 and 13, on systemd. Ubuntu 22.04 is left out because it leaves standard support in 2027.

## 3. Repositories

The panel and the daemon have a repository each. `airlinklabs/panel` also holds everything both need: installer, releases, documentation and the tests of both together. These tests expect the daemon in the folder `daemon` next to the panel, or in `AIRLINK_DAEMON`.

`airlinklabs/panel`:

```text
apps/web            React panel and live demo
apps/api            Fastify API, tasks, migrations, MCP, plugin processes, airlink-panel CLI
apps/docs           Documentation site, also as Markdown and llms.txt
packages/schemas    Zod schemas, permissions and events: the source for everything below
packages/client     Generated typed client
packages/codegen    Generators, pinned to TypeScript 6
packages/theme-sdk  packages/plugin-sdk  packages/extension-cli
proto/              Messages between panel and daemon, a copy of those in the daemon
deploy/             Installer, airlink command, releases, Docker Compose, systemd units
examples/           Two plugins and one theme
registry/           Official store, shipped inside the panel
tests/              Browser tests with real nodes, installation test, load test, demo test, real eggs
```

`airlinklabs/daemon`:

```text
crates/             airlinkd · fs (safe file access) · conf (config parsers) · proto
proto/              Messages between panel and daemon: the source
deploy/             Build script and start of the container
```

`tests/proto.sh` fails when the messages differ.

Dependency direction is `schemas → api → openapi.json → client → web`. The web app never imports from the API.

## 4. Panel

One process serves the API and runs the tasks.

- **Module shape:** one file per area in `apps/api/src/modules`. Each route declares its input, output, policy and rate limit in one place. Shared rules live in `apps/api/src/core`.
- **API:** `/api/v1`, OpenAPI 3.1. Errors follow RFC 9457 with a stable `code` and `params`; the client translates them. Long lists use cursor pagination and named filters. `Idempotency-Key` is honored on every unsafe method for 24 hours. Routes that pass a request on to the node describe it in `modules/node-api.ts`, only for the document. The reference in `apps/docs` is written from the same document by `gen.ts`.
- **Live events:** one WebSocket at `/api/v1/events` with topic subscriptions, each authorized separately and re-checked when permissions change. Events invalidate or patch the Query cache.
- **One instance per database.** Every node holds a connection to exactly one process, and events stay in it. A single process handles 1,000 servers with room to spare (see the load test), so several instances are left for later.
- **Sessions:** opaque 256-bit tokens, stored hashed, in a `__Host-` cookie with `HttpOnly`, `Secure` and `SameSite=Lax`. The token rotates on login and on privilege change. Unsafe requests and WebSocket upgrades must also pass an `Origin` check.
- **Sudo mode:** credential changes, API key creation and other high-risk actions need a login or second factor from the last 15 minutes. People confirm with their password, a passkey or a linked login service. Without a password, an authenticator replaces the login service.
- **Secrets:** AES-256-GCM envelope encryption. The master key lives in `/etc/airlink/master.key`, never in the database. Table, column and row id are bound as associated data so ciphertexts cannot be swapped. A key id on each value allows rotation.
- **Metrics:** daemons send 30-second aggregates. Raw samples are kept for 48 hours, 5-minute averages for 30 days, hourly and daily ones for 2 years. Live graphs come straight from the node.

## 5. Authorization

One function decides everything: `can(actor, action, resource)`. Its list counterpart `scope(actor, action)` returns a SQL predicate, so list endpoints never fetch rows and filter afterwards.

An **actor** is a user, an API key (user ∩ key scopes ∩ IP rule), a support grant, an impersonating admin (both identities are logged), an automation (its creator's _current_ rights) or a plugin.

```text
allow = not suspended(actor)
    and action ∈ key scopes                       (API keys and MCP only)
    and ( admin role grants action within its node/server limits
       or owner of the server
       or unexpired subuser grant includes action
       or active support grant includes action )
    and feature enabled for this egg and server
    and server state allows it                    (suspended, installing, transferring)
```

- `feature_limits.locked` of a server takes rights away from its owner, subusers and support grants. Roles of administrators keep them. `serverAccess` applies it, so the panel, API and SFTP follow. Automations are checked when they are saved, so existing ones keep running.
- Permission keys are dotted, for example `server.console.read`, `server.console.send`, `server.power.start`, `server.files.write`, `admin.nodes.update`. They live in `packages/schemas/src/permissions.ts` with translated labels, risk level and implied permissions. Plugins add keys under `plugin.<id>.*`.
- Wildcards are resolved when a grant is saved, so a new permission is never granted silently.
- Nobody can grant a permission they do not hold.
- **A route without a policy stops the API from booting.** Deliberately public routes say `policy: public(reason)`.
- Inaccessible resources return `404`, so ids cannot be probed.
- A generated test matrix calls every route as anonymous, stranger, each subuser preset, owner, limited admin and admin, across two tenants. New routes are covered without writing a test.

## 6. Jobs

Anything that can take longer than about a second is a job.

```text
queued → running → succeeded
            ├────→ failed → (retry) queued
            ├────→ cancelling → cancelled
            └────→ waiting        node offline: resumes on reconnect
```

- A `jobs` row stores type, actor, target, input, progress (`done/total/unit`), phase, error code, attempt and parent. `job_logs` stores lines.
- **Panel jobs** run in the worker. **Node jobs** are handed to the daemon under the same id. The daemon stores them in SQLite, runs them without the panel, and reports progress and result on reconnect. The id makes delivery idempotent.
- Each type declares its concurrency key (for example one install per server), retry policy, timeout, whether it can be cancelled, and a cleanup step for cancel and crash.
- The task tray lists the user's active jobs plus browser uploads. Upload chunks are acknowledged by the node and progress is stored in IndexedDB. After a reload the upload resumes automatically where the File System Access API allows it, and otherwise asks for the same file again.

## 7. Panel–daemon protocol

**Enrolment**

1. The panel creates a single-use token valid for 30 minutes and stores only its hash.
2. The install command carries the panel URL, the token and, for a self-signed panel, its CA fingerprint.
3. The daemon creates an Ed25519 key locally, redeems the token and registers its public key. The private key never leaves the node.
4. The panel shows each step live: downloaded, runtime found, connected, direct port reachable.

**Connection.** The daemon opens `wss://panel/api/node/v1/connect`. The panel sends a nonce; the daemon signs nonce, node id, panel id and protocol version. TLS uses public roots or the pinned CA. Reconnects back off from 1 to 60 seconds with jitter.

**Versioning.** `Hello` carries `protocol {major, minor}`, the daemon version and a capability list.

- A minor version only adds. Unknown fields are ignored and features are gated on capabilities.
- The panel supports its own major and the previous one. On any other, both sides show: _"Node 'fra-1' speaks protocol 1, this panel needs 2 or 3. Update the daemon: `airlink update`."_ Servers keep running and the node is marked **incompatible**, not offline.

**Messages** (envelope: `id`, `reply_to`, `body`)

| Direction    | Messages                                                                                                                                                                            |
| :----------- | :---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Panel → node | `SyncState`, `ApplyServer`, `RemoveServer`, `Power`, `SendCommand`, `StartJob`, `CancelJob`, `OpenTunnel`, `RevokeSessions`, `Diagnose`, `CheckPaths`, `ReadConfig`, `UpdateDaemon` |
| Node → panel | `Hello`, `StateReport`, `ServerEvent`, `JobUpdate`, `MetricsBatch`, `AuditEvent`, `SftpAuth`, `BlobRequest`, `NodeInfo`, `ConsoleMatch`                                             |

**Bulk data never uses the control socket.** `OpenTunnel` makes the daemon dial a second, single-purpose WebSocket for one console, upload, download or transfer. TCP then provides backpressure per stream, and a slow download cannot delay a power action.

**Reconciliation.** Every server has a `generation` that rises with each change. On connect the node reports `(server, generation, state)`. The panel sends only what differs, and unknown servers are reported to an admin and never deleted automatically.

## 8. Browser to node

1. The browser asks the panel for access to one server.
2. The panel authorizes it and returns the direct URL, the relay URL and a signed token.
3. The browser tries direct for 2.5 seconds, then the relay.

The token is an Ed25519 JWS with a fixed algorithm. It names the node, the user, one server and the permissions, and it is sent as a WebSocket subprotocol or an `Authorization` header, never in a URL. The node stores only the panel's **public** key, so it cannot make tokens. When rights change, the panel sends `RevokeSessions` and open connections close. The browser renews its token shortly before it ends, so without contact to the panel a session ends after 10 minutes.

**Certificates for direct access.** An HTTPS page cannot open an insecure socket, so a node needs a trusted certificate:

| Situation                        | Method                                                                                               |
| :------------------------------- | :--------------------------------------------------------------------------------------------------- |
| Node has a public name           | A reverse proxy with a certificate in front of the daemon, entered as the direct address of the node |
| Everything else, also behind NAT | Relay through the panel. This is the default and needs no setup.                                     |

The daemon does not request certificates itself. Doing that, or letting the panel do it through its DNS provider, would make direct connections work without a proxy. It is on the roadmap.

## 9. Daemon

A single static binary, `airlinkd`, run by systemd. Access to the Docker socket is equivalent to root, and we document that openly instead of pretending otherwise.

**Runtime interface.** Only `runtime.rs` knows Docker (API 1.44 or later). It offers a dozen operations such as create, start, attach, signal and remove. Podman would be a second version of that file.

**Restarts.** Containers are not children of the daemon. After a restart it lists containers by the label `airlink.node=<id>`, reattaches stdin, reads missed output from the container log by timestamp, and reconciles. Panel outages do not matter to running servers.

**State machine:** `offline → starting → running → stopping → offline`, plus `installing`, `crashed`, `sleeping`, `suspended`, `transferring`. _Running_ is reached when the egg's done-pattern matches, or at once if it has none.

**Container profile**

| Control       | Setting                                                                                                                                                     |
| :------------ | :---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| User          | A separate UID per server from a reserved range, so servers cannot read each other's files even after an escape to the filesystem                           |
| Privileges    | All capabilities dropped, `no-new-privileges`, Docker's default seccomp profile                                                                             |
| Filesystem    | Read-only root, `tmpfs` on `/tmp`, server directory at `/home/container`                                                                                    |
| Resources     | cgroup CPU, memory, swap, I/O and PID limits                                                                                                                |
| Network       | One bridge per server with an explicit `/29` from an Airlink range. Docker's default pools run out after about 30 networks.                                 |
| Firewall      | A separate nftables table, never Docker's chains: blocks cloud metadata, node services and other servers, and applies per-server rules and bandwidth limits |
| Docker socket | Never mounted                                                                                                                                               |

Install scripts run in a separate container with no host access beyond the server directory. Many eggs need root inside it, so it keeps a reduced capability set.

**Disk quotas.** Project quotas on XFS and ext4. Elsewhere a fallback measures usage in the background, refuses daemon-side writes that would exceed the limit, warns at 90 % and stops the server above 100 %. The fallback can overshoot between measurements, and the UI says so per node.

**File access.** Every operation starts from an open handle on the server directory and uses `openat2` with `RESOLVE_BENEATH | RESOLVE_NO_MAGICLINKS | RESOLVE_NO_SYMLINKS`. A safe symlink is resolved explicitly, one component at a time. String paths are never joined and reopened. Regular files with more than one hard link are refused for writes. Archives are extracted through the same handle with limits on entries, total size, ratio and depth; devices, absolute paths and `..` are rejected.

**URL fetch.** The daemon resolves the name, rejects private, loopback, link-local, CGNAT, multicast and metadata addresses (IPv4, IPv6 and mapped forms), then connects to that exact address. Each redirect repeats the check.

**Console.** The last 5,000 lines or 4 MB per server stay in memory. A slow viewer skips ahead and gets the lines that are still there, so it never slows down a server. Questions that the panel asks on its own, for example for the TPS, are not shown.

**SFTP.** Built in with russh. **Account passwords are not accepted over SFTP.** Users create SFTP passwords or add SSH keys, so a compromised node never sees a reusable account password.

**Measured:** 15 MB memory and no measurable CPU when idle, one 24 MB file. The [performance page](../apps/docs/src/content/docs/performance.md) has all numbers.

**Websites.** A website is a row in `servers` with `is_site` plus one in `sites`, so files, backups, Git, limits, Radar and moving work without own code (`apps/api/src/modules/sites`). Publishing looks at the files, runs `publishScript` in a container on the node, then starts the matching image, always on port 8080 without an open port. Requests arrive at the panel, which finds the website by its host name and passes them through the daemon, WebSockets included. Caddy asks the panel before it gets a certificate for a name.

**Tunnels of nodes.** `core/tunnel.ts` and `modules/tunnels.ts` in the panel, `tunnel.rs` in the daemon. A node sends the traffic of its servers and private machines through a WireGuard device `wgaup`, either to any WireGuard server or to another node, which lends its line with one device `wgagw` for all its clients (UDP 51819, addresses from `198.19.0.0/16`). The panel sends the complete wanted state (`SyncTunnel`) whenever servers or machines change. The gateway passes ports on without changing the sender. Both nodes share an address, so `shared_port_taken` keeps ports unique across them. On the node, the rules and routes come before the device and end in `unreachable`, so nothing falls back to its line. The server of the panel can lend its line without a daemon (`via_panel`, one row in `panel_gateway`): the panel has no rights over its machine, so it writes `tunnel.json` next to its update requests, and the root command `airlink _request` checks it and sets up the device `wgapanel` (UDP 51818, `198.18.0.0/16`) and the table `inet airlink_panel`. The result comes back in `tunnel-state.json`. The panel asks again every 5 minutes, which repairs it after a restart. Browsers never get the `direct_url` of a node behind another line. Connections that arrive over the line of the node, for example from the same home, are answered there. IPv6 of servers is rejected while a tunnel is used.

**Virtual machines.** Optional per node, in `crates/airlinkd/src/vm` of the daemon. The panel always sends the complete wanted state (`SyncVms`), and the daemon makes the node match it: tap devices `alv<number>`, the nftables table `inet airlink_vm`, tunnels `wgal<number>` and one QEMU process per machine. QEMU runs as its own systemd unit with its own user, so machines survive a restart of the daemon. The daemon is the only client of a machine's serial port, keeps the last 64 KiB and shares it with every open console. Changes to disks, images and backups are jobs. Machines have no bridge: the node routes each address to its tap device, which leaves no way to pretend to be a neighbour. Nodes of a cluster exchange files directly over TLS on their talk address, with certificates they reported to the panel and a signed permission per file.

## 10. Eggs

Imported eggs are normalized to one internal, versioned **image** format. The original document is stored unchanged. Export writes only Airlink's own format.

We scanned six public repositories to find what must work (766 eggs):

| Finding                                                                                        | Consequence                                                                                               |
| :--------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------- |
| 694 `PTDL_v2`, 5 `PTDL_v1`, 66 `PLCN_v1`–`v3`, one without a version, plus 63 YAML files       | Support JSON and YAML for all six formats; accept a missing version with a warning                        |
| Parsers used: `file` 178, `properties` 138, `json` 87, `ini` 62, `yaml`/`yml` 27, `xml` 21     | All six parsers are needed, including wildcard and nested `find` keys                                     |
| Stop values: 307 × `^C`, 97 × `^^C`, the rest commands                                         | Signal forms need behavioral tests, `^^C` especially                                                      |
| 18 eggs use a list of done-patterns                                                            | Match any of several patterns                                                                             |
| 100+ rules use Laravel `regex:`                                                                | Translate to a linear-time engine; flag rules that use unsupported PCRE features instead of ignoring them |
| Both `{{server.build.default.port}}` and Pelican's `{{server.allocations.default.port}}` occur | Alias both dialects                                                                                       |
| Some rules and two files are malformed                                                         | Import reports precise warnings instead of failing silently                                               |

`tests/eggs.sh` downloads eight public collections at fixed commits and imports all of their eggs, also in CI. Paper, Velocity, Forge, NeoForge, Terraria and others were installed and started for real.

Updating an egg never changes existing servers silently. Admins see a diff and apply it per server or in bulk. User-set variables are kept.

## 11. Backups

- **Format:** restic-compatible repositories through `rustic_core`: deduplicated, zstd-compressed, encrypted, verifiable. A user can restore with the standard `restic` tool even if Airlink is gone.
- **Isolation:** one repository and one key per server. A node receives keys only for its own servers.
- **Storage credentials stay in the panel.** For S3, the node requests presigned URLs limited to that server's prefix. For SFTP storage, the panel relays the data.
- **Consistency:** an egg can define pre- and post-commands. For Minecraft: `save-off`, `save-all flush`, wait for confirmation, snapshot, `save-on`. The last step runs even if the backup fails or the daemon restarts.
- **Versions** of the assistant are snapshots in the same repository. They are no backups for limits, lists and restoring. `RollbackJob` compares size and time of each file, writes only what differs, removes what is newer and never touches what matches `keep`.
- `rustic_core` describes its API as unstable, so only one file of the daemon uses it. Tests cover interruption, damage, restoring, and reading the result with the original `restic`.

## 12. Themes

A theme is a versioned package that is loaded at runtime, without a rebuild.

| Level        | Changes                                               | Contains code  |
| :----------- | :---------------------------------------------------- | :------------- |
| 1 Tokens     | Color, spacing, radius, type, motion                  | No             |
| 2 Layout     | Shell, navigation, density, page arrangement, as data | No             |
| 3 Components | Replaces named components or whole pages              | Yes, ES module |

- `packages/theme-sdk` exports a typed map of overridable components. Props are the contract, with semantic versioning.
- An import map gives themes and plugins the **panel's own** React and UI kit, so hooks and context work.
- Every override has an error boundary. If it throws, that component falls back to the default and the error is reported. Repeated failures disable the theme.
- **Safe mode** (`?safe=1`, `airlink safe-mode on`) loads no themes or plugins. The login, safe-mode and theme-settings pages cannot be overridden.
- Preview applies to the current admin session only.
- Level 3 themes run in the panel page and can act as the signed-in user. The install dialog says this. Levels 1 and 2 cannot.

## 13. Plugins

The package is a `.tgz` with an `airlink.json`. `packages/schemas/src/extension.ts` is the reference, `examples/plugins/notes` a complete example and `airlink-ext init|pack|index|sign` the tool.

- **Server part:** one Node process per plugin, connected over an IPC channel. It has no network, no file access outside its folder and no secrets. API calls, database, HTTP requests and settings go through the panel, which checks each one against the granted permissions. A crash ends only that process. Restarts back off, and three crashes in ten minutes disable the plugin with an alert. A handler that takes longer than 30 seconds fails.
- **API calls** run through the panel's own routes with an actor of type `plugin`. The same authorization, validation and audit log apply as for people.
- **Routes** live under `/api/v1/plugins/<id>/`. Each declares who may call it, and the panel checks that first.
- **Guards** (`apps/api/src/core/guards.ts`) let a plugin refuse a start of a server or a virtual machine, a new server, a deletion or a new account, with a reason. They fail closed: no answer means no. `server.start` and `vm.start` are asked in the gateway, so every way to start one passes them. Starts by the node itself do not.
- **Database:** its own PostgreSQL schema _and role_. It cannot read core tables. Uninstalling drops the schema.
- **UI part:** ES module with named slots (`server.tab`, `server.top`, `vm.top`, `server.overview`, `dashboard.card`, `account.section`, …), pages (also public ones for visitors) and generated settings forms.
- **Daemon part:** a core WebAssembly module, run by the `wasmi` interpreter. It imports one function, `airlink.call`, that takes and returns JSON. Every operation needs a granted capability (`daemon:files:read`, `daemon:files:write`, `daemon:console:write`, `daemon:stats:read`, `daemon:processes:read`, `daemon:http:<host>`). Instructions, 32 MiB memory and 20 seconds are the limits. We chose this over the component model because it needs no JIT compiler, keeps the daemon small and works on every CPU.
- **Updates** that ask for new permissions stop the plugin until an administrator accepts them.
- **Honest trust statement:** Node documents its permission model as a "seat belt", not protection against malicious code. We use it to catch mistakes. Installation says: _"This plugin's server part runs on your panel server. Install it only if you trust the author."_ Plugins with only a WASM part show a sandboxed label.
- The UI part runs in the page and can act as the signed-in user. The install dialog says this.

**Store.** A registry is a folder with an `index.json` on any web server, for example a Git repository. It lists plugins, themes and images with size, SHA-256 and compatible versions. If a registry has a public key, the panel only accepts an index with a valid Ed25519 signature. Checksums are always verified. The official registry ships inside the panel, so it works offline. Any package also installs from a file.

### Assistant

`apps/api/src/assistant` runs a loop: the history goes to the model, its tool calls become rows in `ai_actions`, and their results go back until it only answers. Each run is a job (`assistant.run`) that does not take a place in the queue, because it waits for other jobs. All state is in the database, so a question can wait for days and survives a restart.

- **Tools** call the public API through `callApi` as the person, like MCP. Common work has own tools. Everything else goes through `find_actions`, which searches the OpenAPI document and the routes of plugins, and `call_api`.
- **Tokens:** each request repeats the whole conversation, so rounds and long results cost most. `groupsOf` picks the groups of tools for this message: for files and console once a server is in play, for following tasks once something changes, for creating and for Minecraft when the page or `more_tools` asks for them. `common` names frequent operations in the prompt, `compact` turns lists into tables, and `read_docs` returns only the sections that fit. `history` drops old results all at once at 20,000 tokens, because services charge less for a beginning that stays the same. So nothing in the prompt or in `history` may change between two rounds. Thoughts, long arguments and results from before the newest message are shortened, and two messages later lookups are left out and only changes stay. They remain in `ai_actions`, where the tool `recall` finds the pieces that are needed again. `facts` puts the state of the open server next to the message. For Claude at OpenRouter `cache_control` turns on the lower price.
- **Policy:** an actor with `assistant` set passes `limitAssistant` after the policy of each route. It refuses personal routes and routes with `secret`. `requireServer` and `requireVm` ask the gate in `access.ts`, which knows `server.assistant.use` and the rules.
- **Decisions:** reading runs. At own and shared places, what works only through the administrator role (`needsRole`) waits for a click first. `sensitive` actions wait for a click. The rest goes to `judge`, a separate request with only the words of the person. An error there means a click.
- **Plans:** `propose_plan` is an action that always waits for a click. In the mode `plan`, changes are refused until one is approved. The approved plan goes to `judge` next to the words of the person, and the EULA of Minecraft counts as accepted only if the person ticked it there.
- **Versions** (`apps/api/src/modules/versions.ts`): before the first change that a message leads to, the panel saves a snapshot of the files and the startup settings of that server in `server_versions`. The tools name that server with `saves`. Worlds, player data, databases, uploads and logs are left out. Going back is the job `version.restore`: it keeps the present state first, sets the settings with the rights of the person, and lets the daemon make the files equal to the snapshot. If no version can be saved, the work goes on and the assistant says so.
- **Text** reaches the browser in pieces over the topic `user:<id>`. Each one names its position. After a gap the page loads the conversation again.
- **Models** differ in small things. `llm.ts` repeats a refused request without the part that was refused and remembers it.

## 14. Translation

- Source text is English in ICU format, collected into `apps/web/locales/en.json`. CI fails when a text is missing there or in German.
- The API returns codes and parameters and never prose. Emails and notifications render in the recipient's language.
- Layout uses logical CSS properties only (`ms-`, `pe-`), so the layout also works from right to left. The browser tests open pages that way, and a pseudo-locale (`en-XA`) shows texts that are not translatable.
- Dates, numbers and units use `Intl` with the user's locale and timezone. Plugins and themes ship their own catalogues.

## 15. Database schema

The numbered files in `apps/api/migrations` are the reference. Conventions: UUIDv7 primary keys created by the app and `timestamptz` everywhere. Sizes are bytes and CPU is a percentage of one core. `*_enc` columns are encrypted and `*_hash` are hashed.

| Area           | Tables                                                                                                                                                                                                                               |
| :------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| People         | `users` `sessions` `identities` `identity_providers` `webauthn_credentials` `totp_secrets` `recovery_codes` `one_time_tokens` `login_attempts` `invites` `api_keys` `ssh_keys` `sftp_passwords` `roles` `user_roles`                 |
| Servers        | `servers` `server_variables` `allocations` `subusers` `mounts` `mount_targets` `server_mounts` `firewall_rules` `server_templates` `server_folders` `server_prefs` `saved_commands` `console_shares` `server_content` `hosted_files` |
| Nodes and eggs | `nodes` `node_tunnels` `node_gateways` `node_events` `locations` `images` `image_versions`                                                                                                                                           |
| Work           | `jobs` `job_logs` `automations` `automation_runs` `idempotency_keys`                                                                                                                                                                 |
| Data           | `backup_targets` `backup_repositories` `backups` `server_versions` `node_backups` `node_backup_items` `database_hosts` `databases` `git_links` `git_deploys` `dns_domains` `subdomains`                                              |
| Machines       | `vms` `vm_hosts` `vm_pools` `vm_networks` `vm_tunnels` `vm_addresses` `vm_forwards` `vm_disks` `vm_images` `vm_image_files` `vm_backups` `vm_names` `vm_clusters`                                                                    |
| Watching       | `metrics_raw` `metrics_5m` `metrics_1h` `metrics_1d` `alert_rules` `alerts` `notifications` `notification_channels` `audit_log`                                                                                                      |
| Help           | `tickets` `ticket_messages` `ticket_attachments` `ticket_categories` `canned_replies` `support_grants` `announcements` `announcement_dismissals` `scan_findings` `scan_ignores` `hash_reports`                                       |
| Extending      | `plugins` `plugin_kv` `themes` `registries` `webhooks` `webhook_deliveries` `migrations` `migration_map` `settings`                                                                                                                  |

**Deletion.** Servers use a soft-delete window of 24 hours by default so that deletion can be undone, then a job removes files, DNS records, databases and allocations. Account deletion anonymizes the audit log and does not remove entries.

**Daemon SQLite:** `servers`, `jobs`, `outbox` (reports for the panel), `trash`, `versions` (of edited files) and `kv`.

## 16. Installation and TLS

The installer uses system packages and systemd. This avoids needing Docker for panel-only hosts and keeps the panel independent from the runtime it manages.

- The panel ships as a self-contained archive with its own Node runtime in `/opt/airlink/panel/<version>`. A `current` symlink makes switching and rollback quick.
- PostgreSQL comes from the distribution. An existing installation is reused with a separate database and role; nothing else in it is touched.
- On a terminal the installer asks for the parts, the domain and the email address; options answer in advance. It reads from `/dev/tty`, because the script itself comes through a pipe.
- It creates the first administrator with a random password and shows it once. The account can only change its password until that is done (`must_change_password`).
- If ports 80 or 443 are taken, the installer does not touch the other service. It picks a free port and prints a proxy snippet.
- A release has a list of checksums with an Ed25519 signature. The installer contains the public key and checks both.

**Without a domain**

| Host                         | Result                                                                         |
| :--------------------------- | :----------------------------------------------------------------------------- |
| Public IP, port 80 reachable | HTTPS with a trusted Let's Encrypt IP certificate (about 6 days, auto-renewed) |
| Private IP or blocked port   | HTTPS with a self-signed certificate; the installer prints its fingerprint     |

Passkeys need a domain, because WebAuthn does not allow an IP address as its identifier. The UI explains this and offers TOTP. OAuth providers usually need a domain too.

**Updates.** Check the signature → back up database and settings → start the new version, which migrates the database → check its health. If that fails, the old version and the backup come back. Updating the daemon does not stop servers. The panel only writes a wish into a folder; a separate systemd service with the needed rights carries it out.

**Built on the server.** GitHub only signs. `SHA256SUMS` of a release names one commit of the panel and one of the daemon, and every machine builds them with `deploy/build.sh` as the account `airlink-build`. Caddy is downloaded from its own project and checked against `deploy/caddy.sums`.

**Channel `source`.** Builds the newest commit of the main branch in the same way, without a signature. Versions are `<version of the changelog>.<number of commits>.g<commit>`, so they sort like releases. Panel and daemon count the commits of their own repository, so the daemon keeps its version while only the panel changes. The panel asks GitHub for the newest commit but only requests "source"; the updater decides what is built. For nodes the panel works out the name of the newest daemon version (`latestDaemonCode`), and the updater of the node refuses a name that does not match the main branch.

**Automatic updates.** Twice an hour within the chosen hours: first the panel, and once that is current, the job `nodes.update` takes one node after another and reads the result of its updater through `Diagnose`. A failure stops the job, and the same version is not tried again by itself.

**Programs on the PC.** `deploy/windows/` holds a helper for Windows that the setup compiles on the PC. `airlink://` links carry a ticket for one use, which the helper exchanges for a short-lived key (`modules/desktop.ts`).

## 17. Testing and CI

| Layer               | How                                                                                                                                         |
| :------------------ | :------------------------------------------------------------------------------------------------------------------------------------------ |
| Panel               | Vitest with a real PostgreSQL                                                                                                               |
| Daemon              | `cargo test`, with real file systems and archives                                                                                           |
| Damaged input       | proptest for paths, archives, config files and protocol, many more cases in CI; a separate one for eggs                                     |
| Authorization       | Generated matrix (§5)                                                                                                                       |
| Everything together | Playwright with a real panel, two nodes and real containers: desktop, phone, both color modes, right to left, automated accessibility rules |
| Real eggs           | `tests/eggs.sh` (§10)                                                                                                                       |
| Outages             | Daemon and panel are stopped while servers run                                                                                              |
| Installer           | `tests/questions.sh` for the questions; `tests/install.sh` on all supported systems: install, run again, update, remove, come back, purge   |
| Documentation       | Its commands run in `tests/e2e/docs.spec.ts`, and every link is checked                                                                     |
| Supply chain        | Licences, known vulnerabilities, bill of materials, signed releases                                                                         |
| Goals for speed     | Size of the first page in every build, `load.spec.ts` for the rest                                                                          |

## 18. Verified

Everything in §17 was run on 2026-12-28 on x86_64. The questions that decided the design:

| Question                                                                                      | Result                                                                                    |
| :-------------------------------------------------------------------------------------------- | :---------------------------------------------------------------------------------------- |
| Can a theme component with React hooks load at runtime under a strict CSP with Trusted Types? | **Yes**, in Chromium. Shared React comes through the import map.                          |
| Does a theme that throws fall back?                                                           | **Yes**, to the default component.                                                        |
| Do client generators work on TypeScript 7?                                                    | **No.** They work on 6.0.3, hence the separate package.                                   |
| Is `rustic_core` durable enough?                                                              | **Yes.** Interrupted backups and damaged data are noticed, and `restic` reads the result. |

**Not verified**, because the development machine cannot do it: Firefox and Safari, project quotas and cgroup v2 limits (a CI step tests quotas), certificates from the real Let's Encrypt (tested with its test server Pebble), and running on ARM64 (CI installs it there, but no games were played on it). The tests on GitHub run only when someone starts them, and releases do not wait for them.

## 19. Known risks

| Risk                                                                 | Plan                                                                        |
| :------------------------------------------------------------------- | :-------------------------------------------------------------------------- |
| `rustic_core` changes its API                                        | Used in one file. The format is that of `restic`, which could take over.    |
| Themes and plugins depend on our API                                 | Versioned, and an extension names the panel versions it fits                |
| The first page grows                                                 | The build fails above 250 KB. Editor, terminal and charts load when needed. |
| Quotas differ by file system                                         | Checked per node, shown in the interface, with a documented fallback        |
| Relayed connections load the panel                                   | A node can have a direct address                                            |
| Services of others change (CurseForge, Modrinth, Hangar, Cloudflare) | Each sits behind one interface. A failure turns off only that function.     |
