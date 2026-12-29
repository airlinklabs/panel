---

title: Docker Compose
description: Run the panel as containers instead of system services.
---

Use this if you already manage everything with Docker Compose. The [normal installation](../install/) does more for you: it updates itself and has the `airlink` command on the machine.

1. Download these files from [`deploy/docker`](https://github.com/airlinklabs/panel/tree/main/deploy/docker) into one folder: `compose.yaml`, `Caddyfile` and `.env.example`.
2. Copy `.env.example` to `.env` and fill in the version, your domain and a long random database password.
3. Start it and create your account. The first start builds the panel on your machine, which takes several minutes and needs about 2 GB of free memory:

```bash
docker compose up -d
docker compose exec panel airlink-panel setup-link
```

The panel creates its master key at the first start. Save it outside of this machine:

```bash
docker compose exec panel cat /data/master.key
```

## Servers on the same machine

1. Open **Administration → Nodes → Add node** and copy the token from the command.
2. Put it into `.env` as `AIRLINK_TOKEN`.
3. Start the daemon:

```bash
docker compose --profile node up -d
```

The daemon controls Docker, so its container has the rights of root on the machine. That is also true for the normal installation. The files of the servers are in `/var/lib/airlink`. The path has to be the same inside and outside of the container.

After the node is connected, remove `AIRLINK_TOKEN` from `.env`.

## Update

Set the new version in `.env`, then:

```bash
docker compose exec panel airlink-panel backup --out /data/before-update.albk
docker compose --profile node up -d --build
```

Without a daemon in Compose, leave out `--profile node`. Servers keep running, because they are containers of their own.
