---

title: The airlink command
description: What you can do on the machine itself.
---

The installer adds the command `airlink`. Most of it needs `sudo`.

| Command                                       |                                                         |
| :-------------------------------------------- | :------------------------------------------------------ |
| `airlink status`                              | What runs, and since when                               |
| `airlink logs [panel\|daemon\|web\|update]`   | Logs. `-f` follows them, `-n 500` shows more            |
| `airlink restart`                             | Restarts Airlink. Servers keep running                  |
| `airlink address [NAME]`                      | Shows or changes the address, with automatic HTTPS      |
| `airlink update [--check]`                    | [Updates](../updates/)                                  |
| `airlink setup-link`                          | Link to create the first account, if there is none yet  |
| `airlink admin create --email E --username N` | Creates an administrator                                |
| `airlink admin reset USER`                    | Link to set a new password                              |
| `airlink admin grant USER`                    | Gives full administrator rights                         |
| `airlink admin disable-2fa USER`              | Removes the second factor                               |
| `airlink safe-mode on\|off`                   | Starts the panel without plugins and themes             |
| `airlink backup [FILE]`                       | [Saves the panel](../backups/#the-panel)                |
| `airlink restore FILE [--key FILE]`           | Replaces the panel with a backup                        |
| `airlink diagnostics [FILE]`                  | Collects facts for a support request, without passwords |
| `airlink uninstall [--purge]`                 | [Removes Airlink](../install/#remove-airlink)           |

With Docker Compose the same commands for accounts and backups are in the container: `docker compose exec panel airlink-panel help`.

`sudo /opt/airlink/daemon/current/airlinkd check` tests the settings file of the daemon and the connection to Docker.
