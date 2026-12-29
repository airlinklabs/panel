# Security

## Reporting a problem

Please report security problems privately, through **Security → Report a vulnerability** in the GitHub repository. Do not open a public issue.

Tell us the version (`airlink version`), what an attacker needs, and the steps to reproduce it. You get an answer within three days and a first assessment within a week. We publish an advisory together with the fix and name you if you like.

Please test only on installations that belong to you.

## Supported versions

Security fixes go into the newest release. Installations with automatic updates get them in their next maintenance window.

## What counts

The [threat model](docs/THREAT_MODEL.md) says what Airlink protects against. We are most interested in ways for

- a user to reach servers, files or data of somebody else,
- a server, website, egg or archive to get out of its container or folder,
- a node to influence the panel or other nodes,
- a plugin of a daemon (WebAssembly) to do more than it was allowed to,
- anyone to run a release that we did not sign.

Known limits are not vulnerabilities: panel plugins and level 3 themes are trusted code, and the daemon has the same rights as root, because it controls Docker. The interface says so before it matters.
