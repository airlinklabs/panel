# Threat model

Reviewed row by row against the code on 2026-12-28. The right column says how a row is tested. **Review** means that a person or an agent read the code and there is no automated test.

## What we protect

1. Control of the panel host and every node host
2. Files, consoles, databases and backups of each server
3. Credentials: passwords, sessions, API keys, storage, DNS and database secrets
4. Personal data: emails, IPs, tickets, activity
5. Availability of running servers and websites

## Attackers and what they must not achieve

| Attacker               | Starts with                       | Must not achieve                                                                      |
| :--------------------- | :-------------------------------- | :------------------------------------------------------------------------------------ |
| Outsider               | Network access                    | Login, enumeration of users or servers, denial of service with little effort          |
| User                   | An account                        | Access to other tenants, admin rights, more than their quota                          |
| Subuser                | Some rights on one server         | More rights, persistence after removal or expiry                                      |
| Limited admin          | Some admin rights                 | Rights outside their nodes or permissions, hiding actions from the log                |
| Server or website      | Arbitrary code in a container     | Reaching the host, other servers, node services or cloud metadata                     |
| Egg author             | Install script and startup config | Host access                                                                           |
| Plugin or theme author | Code run by an admin's choice     | Silent installation, tampering with a published version                               |
| Compromised node       | Root on one node, its key         | Controlling the panel or other nodes, other nodes' secrets, reusable user credentials |
| Stolen panel database  | A dump, without the master key    | Usable secrets, sessions or API keys                                                  |

**Out of scope:** a compromised panel host (it controls its nodes by design, though node-local limits still apply), malicious administrators with full rights, container escapes through unknown kernel bugs (we reduce exposure; hosts needing stronger isolation should use a VM per tenant), and large network floods.

## Threats and controls

### Panel and API

| Threat                                                               | Control                                                                                                                                                                                       | Test                                              |
| :------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :------------------------------------------------ |
| Access to other tenants' resources                                   | Central `can()`/`scope()`, start fails for routes without a policy, `404` for hidden resources                                                                                                | `policy.test.ts`, every route                     |
| Privilege escalation by granting                                     | Only held permissions can be granted; stronger accounts cannot be changed; the last full admin stays                                                                                          | `grants.test.ts`                                  |
| Session theft or fixation                                            | Hashed random tokens, `__Host-` cookie, device list, password again for sensitive actions                                                                                                     | `account.spec.ts`; Review                         |
| CSRF, WebSocket hijacking                                            | `SameSite`, `Origin` check on unsafe methods and upgrades, no session in URLs                                                                                                                 | `policy.test.ts`, `grants.test.ts`                |
| XSS from console, file names, Markdown, SVG                          | React escaping, terminal without HTML, Markdown without raw HTML, strict CSP and Trusted Types, previews on a sandboxed response with `nosniff`                                               | `safety.spec.ts`                                  |
| SQL injection                                                        | Kysely parameters only; the database browser uses the account of the server's own database, never the admin's                                                                                 | Review                                            |
| First password seen on a screen or in a terminal log                 | Works only for choosing another one, everything else is refused; random, about 98 bits; never written to a log                                                                                | `first-admin.test.ts`, `tests/install.sh`         |
| Guessing passwords                                                   | Argon2id, growing blocks per account and address, optional CAPTCHA, same answer for unknown names                                                                                             | `grants.test.ts`                                  |
| Account takeover through an outside login                            | PKCE, state bound to the browser, nonce, never linked by email address                                                                                                                        | `oidc.test.ts`                                    |
| Confirming a sensitive action through an outside login               | Same protection as that login, bound to the session that asked, only the linked account counts, refused with an authenticator                                                                 | `elevate.test.ts`                                 |
| Requests to internal machines through webhooks, push, egg URLs, OIDC | One outbound HTTP client that checks the address it connects to, again after every redirect                                                                                                   | `unit.test.ts`, `push.test.ts`                    |
| Secrets in logs                                                      | Redaction in the logger                                                                                                                                                                       | `tests/stack.sh` searches all logs after each run |
| Abuse of "view as user"                                              | Visible banner, both people recorded, account credentials cannot be changed                                                                                                                   | `grants.test.ts`                                  |
| Login links for shops                                                | Work once, for two minutes, never for administrators                                                                                                                                          | `login-link.test.ts`                              |
| Prompt injection through MCP                                         | Off by default per key, own scopes, a person approves destructive tools in the panel, console and files marked as untrusted                                                                   | `mcp.test.ts`                                     |
| Uploaded pictures used for attacks or tracking                       | Only PNG and WebP up to a size, served from a random address with a strict content policy. Whoever knows the address can see the picture                                                      | None yet                                          |
| Malware in files of tickets                                          | Checked in the panel with a limit for unpacked data, result only for support. The file is served as a download inside a sandbox policy and never sent to others                               | None yet                                          |
| Player tools used to run commands                                    | Values are checked against names and numbers of the game before they become a command. They need the right to manage players                                                                  | None yet                                          |
| The assistant does something its person did not want                 | Changes need the words of the person: a second request judges them without seeing files or consoles.          Failure, doubt, recent password or EULA mean a click                            | `assistant.test.ts`                               |
| The assistant as a way to more rights                                | Calls the public API as its person, never elevated without a click from a session with a recent password. Accounts, sign-in, keys, secrets and its settings are refused for it                | `assistant.test.ts`                               |
| The assistant uses the administrator role where nobody expects it    | At own and shared servers it asks before the role is used. `needsRole` compares with the same person without roles                                                                            | `assistant.test.ts`                               |
| Data leaks through the assistant                                     | No tool for free web requests, no images or media in answers, secrets removed from API answers, chats private, not available while viewing as someone else                                    | `assistant.test.ts`, `assistant.spec.ts`          |
| Crash text steers an automatic repair                                | Off by default. Works as the owner and only on that server, every change is checked against a fixed allowance, limit for each day                                                             | `assistant.test.ts`                               |
| Going back to a version as a way around a limit                      | Needs the right to restore backups. Start command, image and variables only go back as far as the person may change them. Versions cannot be read or downloaded through the routes of backups | `assistant.spec.ts`, `backup.rs`                  |
| Undo destroys worlds                                                 | Worlds, player data, databases and uploads are left out of the snapshot and of the cleaning. The present state is kept first, and an older daemon refuses the job instead of wiping           | `assistant.spec.ts`, `backup.rs`                  |
| A plan hides a change                                                | Only a click approves it, the card shows all of it as plain text, and deleting still needs a recent password                                                                                  | `assistant.test.ts`                               |
| Key of an AI service                                                 | Encrypted, never returned, dropped when the address changes, removed from error messages                                                                                                      | `assistant.test.ts`                               |

### Compromised node

| Threat                                          | Control                                                                                                                                                                                                          | Test                               |
| :---------------------------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :--------------------------------- |
| Pretends to be the panel or another node        | Node keys identify only that node. User tokens are signed by the panel and name the node; nodes hold only the public key.                                                                                        | `identity.rs`                      |
| Reports data for other servers, jobs or backups | Every message is matched with the servers of the node that sent it, anything else is ignored                                                                                                                     | `node.test.ts`                     |
| Collects passwords                              | Account passwords never reach nodes. SFTP has its own and refuses that of the account.                                                                                                                           | `sftp.test.ts`                     |
| Steals or destroys backups                      | Signed addresses, valid for a short time and only for the folders of its servers. It **can** delete those, because cleaning up runs on the node. Object Lock or versioning on the storage protects against that. | `node.test.ts`                     |
| Attacks the panel with crafted messages         | Limits for size and rate, protobuf, text from nodes shown as untrusted                                                                                                                                           | `node.test.ts`, protocol fuzz test |
| Reads during a move                             | One grant for one server and one direction                                                                                                                                                                       | `transfer.rs`, Review              |

What a compromised node **can** do: read, change and delete the data of servers it hosts, including their backups, and see the credentials stored inside them. [What to do then](../apps/docs/src/content/docs/security.md) is in the documentation.

### Containers and eggs

| Threat                                | Control                                                                                                 | Test                         |
| :------------------------------------ | :------------------------------------------------------------------------------------------------------ | :--------------------------- |
| Escape to the machine                 | Own user per server, no capabilities, `no-new-privileges`, seccomp, read-only system, no Docker socket  | `safety.spec.ts`             |
| Reaching metadata, node or neighbours | Own network and nftables rules, private ranges blocked by default, exceptions by admins                 | `safety.spec.ts`, `net.rs`   |
| Using up the machine                  | Limits for CPU, memory, swap, processes, I/O, bandwidth, disk and logs; detection of abuse              | Quotas in CI; Review         |
| Hostile install script                | Separate container with limits and timeout; script shown before import; a changed script needs approval | `infra.spec.ts`              |
| Abuse of mounts                       | The panel's list **and** one on the node, owned by root, must both allow it                             | `import.rs`, `infra.spec.ts` |

### Websites

| Threat                                  | Protection                                                                                                                                                           | Proof                   |
| --------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| Taking over the domain of somebody else | Users prove a domain with a TXT record, and a name counts only once proven. Connected domains only allow free, not reserved names.                                   | `sites.test.ts`         |
| Build steps that attack the node        | They run in a container with the same limits and network rules as servers, and values arrive as variables, never as part of the script                               | `publish.ts`            |
| Publishing a kind that is not allowed   | Checked when the kind is chosen and again when the website is published                                                                                              | `sites.test.ts`         |
| Reading settings over the web           | `.site`, hidden files and the database folder are not served; variables are stored encrypted                                                                         | Tried by hand           |
| Certificates for any name               | Caddy asks the panel first, unknown names get none                                                                                                                   | Tried by hand           |
| Stealing the session of the panel       | The session cookie belongs only to the address of the panel and is not passed on. Do not put websites below a name whose cookies matter to you.                      | Review                  |
| A website attacks through its preview   | The frame is sandboxed on the origin of the website, cannot navigate the panel or be clicked, and sends no address. Only the panel may frame websites that forbid it | `sites.test.ts`, Review |

### Virtual machines

| Threat                                        | Control                                                                                                                                                                                                                               | Test                            |
| :-------------------------------------------- | :------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | :------------------------------ |
| Escape from QEMU to the machine               | An own user for each machine, the sandbox of QEMU, only its own disks, no libvirt and no management port                                                                                                                              | Review                          |
| Settings that become options of QEMU          | Names, addresses and ids are checked by the daemon again; commas are escaped                                                                                                                                                          | `qemu.rs`                       |
| Hostile disk images                           | Only `qcow2` and `raw` without a backing or data file; reading runs with limits and as an own user; downloads by the panel's list only                                                                                                | `jobs.rs`, Review               |
| Using addresses of others                     | Rules of the node drop every packet with a foreign sender; a machine does not start without its rules                                                                                                                                 | `net.rs`                        |
| Owner widens a name that is only SSH          | The lock comes before the rules of the owner, and only administrators change it                                                                                                                                                       | `net.rs`                        |
| A node reads files of another                 | Nodes talk over TLS with pinned certificates. The panel signs one permission for one file, one direction and two nodes, valid for a short time                                                                                        | `peer.rs`, Review               |
| Formatting a disk with data                   | Only disks without partitions, file system and any signature; checked again right before                                                                                                                                              | `host.rs`                       |
| Damaging volumes of others in LVM             | Only a new volume in free space that the node reported itself, looked up again right before; volumes in a thin pool count with their full size                                                                                        | `host.rs`                       |
| Storage of a server outside of our folders    | The daemon takes only the mount point of a disk that is mounted right now, and adds its own folder and the id of the node                                                                                                             | `storage.rs`, `storage.test.ts` |
| Data lost while a server moves to a disk      | The copy is compared with the original, which is deleted only afterwards. A missing disk never leads to an empty folder. Nodes that see the same disk keep apart                                                                      | `storage.spec.ts`               |
| Reading the login of a machine                | The password is encrypted with the master key and bound to its machine, the node only gets a hash. Only the owner reads it, never support in their name, limited keys or plugins; each time is logged. A new owner does not get it    | `vm.test.ts`                    |
| WireGuard settings that run commands          | Settings are written field by field with checked values; `PostUp` and similar do not exist                                                                                                                                            | `net.rs`                        |
| Traffic past the tunnel                       | With the setting on, the firewall drops everything from machines that does not leave through a tunnel, before any other rule. It does not depend on the tunnel or the daemon being up                                                 | `net.rs`, `tunnel.rs`           |
| A node behind another reaches into it         | The gateway only passes on to the internet, not to private networks, its own programs or other clients, and WireGuard ties each key to one address                                                                                    | `tunnel.rs`                     |
| The panel misuses the root helper for tunnels | The helper accepts only WireGuard keys, port numbers and addresses from `198.18.0.0/16`, each checked in full before use. Ports that programs of the machine use stay with them, and nodes reach only ports 80 and 443 of the machine | `deploy/airlink`                |
| A node takes ports of others                  | Only the panel decides which ports are passed on. Ports that programs of the gateway use are refused                                                                                                                                  | `tunnels.test.ts`, `tunnel.rs`  |
| Console of another person's machine           | The panel relays it after checking the right, and closes it when the right or the machine goes away                                                                                                                                   | `vm.test.ts`, Review            |
| Owner gets around the limits of a machine     | Allowed systems and outgoing mail are checked by the panel for each request, only administrators change them                                                                                                                          | `vm.test.ts`                    |

Machines run on the kernel of the node. A hole in KVM or QEMU can break out of a machine. Install updates of the distribution soon, and give machines to strangers only on nodes without important servers.

### Files

| Threat                                      | Control                                                                   | Test                                          |
| :------------------------------------------ | :------------------------------------------------------------------------ | :-------------------------------------------- |
| `..`, links and races                       | `openat2` below the root handle, no path strings after that               | `fs` crate, including a race and random paths |
| Hard links                                  | Files with several links are refused for writing                          | `fs` crate                                    |
| Archive bombs and unsafe entries            | Limits for number and size; links, devices and absolute paths rejected    | `files.rs`                                    |
| Internal addresses through "fetch from URL" | Resolve, check, connect to exactly that address; again for every redirect | `fetch.rs`                                    |
| Secrets in file history or recycle bin      | Same permissions as the file; deleted together with the server            | Review                                        |

### Extensions and supply chain

| Threat                     | Control                                                                                                                                                                                                                            | Test                                 |
| :------------------------- | :--------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :----------------------------------- |
| Malicious plugin           | Clear warning, checksums, review of rights, again when an update wants more. **Not a sandbox** for panel plugins.                                                                                                                  | `extensions.spec.ts`                 |
| Malicious daemon extension | WASM with explicit capabilities, limited time and memory                                                                                                                                                                           | `ext.rs`                             |
| Compromised registry       | Signed index with a key kept offline; a version's content can never change                                                                                                                                                         | `extensions.spec.ts`                 |
| Compromised release        | Signed list with the commit, checked by installer and updater before they build it; an update never goes to an older version                                                                                                       | `update.spec.ts`, `tests/install.sh` |
| Changed web server         | Caddy is downloaded from its own project and checked against the SHA-512 in `deploy/caddy.sums`, which belongs to the signed commit                                                                                                | Review                               |
| Building from source       | Opt-in. Only commits of the main branch over TLS, no signature: GitHub is trusted. Builds run without root rights; the result runs with the rights of the service                                                                  | By hand                              |
| Link to a program on a PC  | Ticket works once, for a minute; key only for files or console, 12 hours. The helper knows only panels set up on that PC, pins their certificate, never opens a file by its type, and removes control characters from console text | By hand                              |
| Dependency attack          | Lockfiles, three days of waiting for new versions, no install scripts, audits                                                                                                                                                      | CI                                   |

## Accepted trade-offs

- What the assistant reads goes to the service that the administrator chose. A model can still be talked into a wrong answer, or into a change that fits the words of its person. The log names it, changed servers go back with one click.
- Anyone with the right to manage virtual machines can change networks and format empty disks of the nodes in their scope.
- `airlinkd` controls Docker and is therefore equivalent to root on its node.
- Panel plugins and component themes can do whatever the panel or the signed-in user can. Their API calls count as confirmed, like those of API keys.
- On filesystems without quotas a server can briefly exceed its disk limit.
- Relayed traffic is readable by the panel. It is not encrypted end to end.
