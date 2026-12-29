---

title: AI clients (MCP)
description: Let Claude, ChatGPT or an editor look at your servers.
---

Airlink speaks the [Model Context Protocol](https://modelcontextprotocol.io). An AI client can then read the console, files and numbers of your servers, and with your approval also change something. Administrators can let it manage the whole panel.

## Connect

1. Create a key under **Account → API keys**. Choose only the rights that the client needs. Reading is enough to find problems.
2. Add this to the client. The address is `/mcp` on your panel:

```json
{
  "mcpServers": {
    "airlink": {
      "type": "http",
      "url": "https://panel.example.com/mcp",
      "headers": { "Authorization": "Bearer alk_…" }
    }
  }
}
```

## Tools

| Reading                       | Needs                  |
| :---------------------------- | :--------------------- |
| `list_servers`, `get_server`  | –                      |
| `read_console`, `get_metrics` | `server.console.read`  |
| `list_files`, `read_file`     | `server.files.read`    |
| `list_backups`                | `server.backups.read`  |
| `list_players`                | `server.players.read`  |
| `list_content`                | `server.content.read`  |
| `read_activity`               | `server.activity.read` |
| `get_job`                     | –                      |

| `get_startup`, `list_server_ports`, `list_server_databases`, `list_server_users`, `list_automations`, `get_website`, `list_worlds`, `get_performance` | the right for that page |

Changing: `start_server`, `stop_server`, `restart_server`, `kill_server`, `send_command`, `write_file`, `delete_files`, `create_backup`, `restore_backup`, `change_startup`, `add_server_port`, `run_automation`, `publish_website`, `reinstall_server`, `delete_server`.

### For administrators

These appear when the key has the right of the same area, for example `admin.nodes.read`.

| Area                 | Reading                                                                                                                                                                                                | Changing                                                                                                                                                                                            |
| :------------------- | :----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | :-------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Panel                | `get_overview`, `get_analytics`, `list_alerts`, `list_jobs`, `read_job_log`, `read_audit_log`, `get_settings`, `list_updates`                                                                          | `update_alert`, `change_settings`, `update_panel`, `update_node_daemon`, `backup_panel`                                                                                                             |
| Nodes                | `list_nodes`, `get_node`, `get_node_metrics`, `list_node_ports`, `get_node_tunnel`, `list_locations`, `list_node_backups`, `list_backup_targets`, `list_database_hosts`, `list_domains`, `list_mounts` | `diagnose_node`, `change_node`, `drain_node`, `add_node_ports`, `change_node_port`, `delete_node_port`, `backup_node`                                                                               |
| Servers and websites | `list_eggs`, `get_egg`, `get_website_options`                                                                                                                                                          | `create_server`, `change_server`, `clone_server`, `move_server`, `suspend_server`, `unsuspend_server`, `create_website`, `import_egg`, `update_egg`                                                 |
| Virtual machines     | `list_vms`, `get_vm`, `get_vm_metrics`, `read_vm_log`, `get_virtualization`, `list_vm_backups`                                                                                                         | `create_vm`, `change_vm`, `power_vm`, `suspend_vm`, `move_vm`, `set_vm_addresses`, `open_vm_port`, `close_vm_port`, `add_vm_disk`, `enlarge_vm_disk`, `backup_vm`, `restore_vm_backup`, `delete_vm` |
| Users                | `list_users`, `get_user`, `list_roles`                                                                                                                                                                 | `create_user`, `change_user`, `suspend_user`, `unsuspend_user`, `delete_user`                                                                                                                       |
| Security and support | `list_radar`, `list_tickets`, `read_ticket`, `list_announcements`                                                                                                                                      | `scan_servers`, `quarantine_file`, `restore_file`, `ignore_finding`, `reply_ticket`, `change_ticket`, `create_announcement`, `delete_announcement`                                                  |

There are no tools for passwords, login links, giving roles, login services, secrets and plugins. Do that in the panel.

### Approval

Almost everything that changes something waits for your **approval**. You get a notification, see exactly what will happen and to which server, node or person, and decide within ten minutes. The client cannot approve anything itself.

Only what loses nothing works at once: starting, backing up, checking a node, scanning and acknowledging alerts.

A client only sees the tools its key allows.

## Be careful with console and files

Players can write into the console, and text there can try to give the AI orders. Airlink marks such content as untrusted, but no AI client is immune to it. That is why changes need your approval. Read what you approve.

## Documentation for AI

This documentation is also available as [plain text](../llms.txt), and [in one file](../llms-full.txt).
