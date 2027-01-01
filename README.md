<picture>
  <source media="(prefers-color-scheme: dark)" srcset="apps/docs/src/assets/logo-dark.svg">
  <img src="apps/docs/src/assets/logo-light.svg" alt="" width="120">
</picture>

# Airlink v3

Host servers, virtual machines and websites yourself: a panel for the browser and a small [daemon in Rust](https://github.com/airlinklabs/daemon). Free software under the MIT licence.

- **Installed with one command**, with HTTPS, automatic updates and rollback
- **Reads eggs** of Pterodactyl and Pelican, and moves whole panels over
- **Files, SFTP, backups, databases, automations, Git** and access for others with exact rights
- **Websites:** static pages, React, PHP, WordPress, Node.js and Python under own domains with HTTPS
- **Virtual machines (experimental):** KVM machines next to servers, with cloud-init, own addresses, WireGuard and clusters
- **Minecraft tools:** players, plugins and mods, worlds, resource packs, versions, performance
- **Free hosting** as a plugin: free servers, websites and virtual machines for every account
- **Assistant:** one chat that sets up, explains, changes and repairs servers and websites with your rights, and can undo its changes. Works with any OpenAI compatible service, also on your own computer
- **Plugins, themes, a REST API, webhooks and MCP** for everything else
- English and German, light and dark, on phones too

## Install

On Ubuntu 24.04 or 26.04, or Debian 12 or 13:

```bash
curl -fsSL https://raw.githubusercontent.com/airlinklabs/panel/main/deploy/install.sh | sudo bash
```

It asks what to install (panel, daemon or both) and for your domain. At the end it shows the username and password for the first sign-in.

[Documentation](https://airlinklabs.github.io/panel/) · [Move from another panel](https://airlinklabs.github.io/panel/migration/) · [What is finished](docs/ROADMAP.md) · [Changes](CHANGELOG.md)

## Work on it

[CONTRIBUTING.md](CONTRIBUTING.md) explains how to run it from source. The daemon has [a repository of its own](https://github.com/airlinklabs/daemon). Report security problems [privately](SECURITY.md).
