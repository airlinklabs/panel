---

title: Configuration
description: The settings files of the panel and the daemon.
---

Almost everything is a setting in the panel. These files hold only what has to be known before it starts. Run `sudo airlink restart` after a change.

## The panel

`/etc/airlink/panel.env`

| Name                           | Default                   | Meaning                                                                                                                                                |
| :----------------------------- | :------------------------ | :----------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                 | set by the installer      | PostgreSQL 15 or newer                                                                                                                                 |
| `AIRLINK_URL`                  | set by the installer      | Public address. Change it with `airlink address`                                                                                                       |
| `AIRLINK_HOST`, `AIRLINK_PORT` | `127.0.0.1`, `8080`       | Where the panel listens                                                                                                                                |
| `AIRLINK_TRUST_PROXY`          | `127.0.0.1`               | Proxies whose `X-Forwarded-For` is believed                                                                                                            |
| `AIRLINK_RATE_LIMIT`           | `600`                     | Requests per minute for a person or API key, and a fifth of it without signing in. Used until you save **Security → Accounts and login → Rate limits** |
| `AIRLINK_METRICS_TOKEN`        | –                         | Turns on `/metrics` for Prometheus. Send it as a bearer token                                                                                          |
| `AIRLINK_LOG`                  | `info`                    | `debug` shows more, `warn` less                                                                                                                        |
| `AIRLINK_CA_FILE`              | –                         | Certificate that nodes have to trust, if yours is not public                                                                                           |
| `AIRLINK_DATA`                 | `/var/lib/airlink-panel`  | Data of the panel                                                                                                                                      |
| `AIRLINK_MASTER_KEY_FILE`      | `/etc/airlink/master.key` | Key for secrets in the database and for backups                                                                                                        |

One panel process is enough for [a thousand servers](../performance/). Do not run two panels with the same database, because every node is connected to exactly one process.

## The daemon

`/etc/airlink/daemon.toml`. Unknown names are an error, so a typo cannot go unnoticed.

```toml
data_dir = "/var/lib/airlink"
backup_dir = "/mnt/backups"          # local backups in another folder
allowed_mounts = ["/srv/maps"]       # folders that the panel may mount into servers
allowed_imports = []                 # folders that a migration may read

[panel]                              # written when the node was connected
url = "https://panel.example.com"
node_id = "…"
panel_id = "…"

[direct]                             # address for browsers
listen = "127.0.0.1:8443"
# cert_file = "/etc/ssl/node.crt"
# key_file = "/etc/ssl/node.key"

[sftp]
enabled = true
listen = "0.0.0.0:2022"

[docker]
socket = "/var/run/docker.sock"
uid_base = 700000                    # every server gets a user ID of its own from here on
tmpfs_mb = 256                       # size of /tmp in servers
dns = []                             # empty: as Docker does it

[network]
subnet = "10.213.0.0/16"             # change it if your network uses this range
allow_networks = []                  # private networks that servers may reach
allow_host_ports = []                # ports of this machine that servers may reach
firewall = true

[limits]
quota = "auto"                       # quotas of the file system if it has them, else measuring
stop_timeout_secs = 600              # then a server that does not stop is killed
parallel_starts = 4                  # after a reboot
```

`sudo /opt/airlink/daemon/current/airlinkd check` tests the file without starting anything.

### Exact disk limits

On ext4 and XFS with project quotas the file system itself stops a server at its limit. Mount the disk with the option `prjquota` for that. Without it, Airlink measures regularly, refuses uploads and stops a server that is above its limit. Such a server can exceed the limit for a short time. The page of the node says which method it uses.
