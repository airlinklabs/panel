---

title: AI clients (MCP)
description: Let Claude, ChatGPT or an editor look at your servers.
---

Airlink speaks the [Model Context Protocol](https://modelcontextprotocol.io). An AI client can then read the console, files and numbers of your servers, and with your approval also change something.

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

`start_server` and `create_backup` need their rights, but no approval, because nothing is lost.

`stop_server`, `restart_server`, `send_command`, `write_file`, `delete_files` and `restore_backup` always wait for your **approval**. You get a notification, see exactly what will happen, and decide within ten minutes. The client cannot approve anything itself.

A client only sees the tools its key allows.

## Be careful with console and files

Players can write into the console, and text there can try to give the AI orders. Airlink marks such content as untrusted, but no AI client is immune to it. That is why changes need your approval. Read what you approve.

## Documentation for AI

This documentation is also available as [plain text](../llms.txt), and [in one file](../llms-full.txt).
