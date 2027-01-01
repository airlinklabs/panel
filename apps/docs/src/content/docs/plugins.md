---

title: Write plugins
description: Add pages, API requests, automation steps and code on the node.
---

:::caution[Plugins are trusted code]
The server part of a plugin runs in a process of its own on the machine of the panel. The panel gives it only the rights that the administrator accepted, but this is **not a sandbox**. Install only plugins from people you trust. Only the part that runs on a node is in a sandbox.
:::

## Start

You need Node.js 26 and pnpm. The tool is part of the source code of Airlink:

```bash
git clone https://github.com/airlinklabs/panel
cd panel && pnpm install
node packages/extension-cli/airlink-ext.mjs init plugin com.example.hello ../hello
```

Create an API key with the right `admin.extensions.manage`, and let the tool install the plugin again after every change:

```bash
AIRLINK_TOKEN=alk_… node packages/extension-cli/airlink-ext.mjs dev ../hello --panel https://panel.example.com
```

The first time, turn the plugin on under **Administration → Extensions** and accept its rights. After that, changes appear when you reload the page.

`pack ../hello` creates a `.tgz` file. Everyone can upload it under **Administration → Extensions**.

[`examples/plugins/notes`](https://github.com/airlinklabs/panel/tree/main/examples/plugins/notes) is a complete plugin with a database, a page, an automation step and a part for the node. [`examples/plugins/free-hosting`](https://github.com/airlinklabs/panel/tree/main/examples/plugins/free-hosting) shows public pages, guards and the list of programs.

## airlink.json

```json
{
  "schema": 1,
  "kind": "plugin",
  "id": "com.example.hello",
  "name": "Hello",
  "version": "1.0.0",
  "airlink": ">=0.1.0",
  "permissions": ["database", "admin.servers.read", "http:api.example.com"],
  "server": "dist/server.js",
  "ui": "ui/ui.js",
  "migrations": "migrations",
  "slots": ["server.tab"],
  "settings": [
    { "key": "greeting", "type": "text", "label": { "en": "Greeting", "de": "Begrüßung" }, "default": "Hi" }
  ],
  "actions": [{ "name": "greet", "label": "Greet", "fields": [] }]
}
```

| Permission                                                                                                  | Allows                                         |
| :---------------------------------------------------------------------------------------------------------- | :--------------------------------------------- |
| a right such as `server.files.read`                                                                         | Requests to the API that need it               |
| `database`                                                                                                  | An own schema in PostgreSQL                    |
| `http:api.example.com`                                                                                      | Requests to this host                          |
| `guard:server.start`, `guard:vm.start`, `guard:server.create`, `guard:server.delete`, `guard:user.register` | Refusing this operation, see [Guards](#guards) |
| `daemon:files:read`, `daemon:files:write`, `daemon:stats:read`, `daemon:processes:read`                     | For the part on the node                       |

The administrator sees this list before the installation. If an update wants more, they have to accept it again.

## The server part

```ts title="src/server.ts"
import { definePlugin } from '@airlink/plugin-sdk'

export default definePlugin({
  async setup(ctx) {
    ctx.route('GET', '/servers/:serverId/hello', { access: { server: true } }, async ({ user }) => {
      const { greeting } = await ctx.settings<{ greeting: string }>()
      return { text: `${greeting}, ${user!.username}` }
    })
    ctx.action('greet', async (serverId) => {
      await ctx.api('POST', `/servers/${serverId}/command`, { command: 'say Hello' })
    })
    ctx.on('server.crash', (e) => ctx.log.warn('crashed', e.serverId))
  },
})
```

### The assistant

The [assistant](../assistant/) can use your routes too. It finds them by their `summary`, and `input` is a JSON Schema of the body:

```ts
ctx.route(
  'POST',
  '/servers/:serverId/greet',
  {
    access: { server: 'server.console.send' },
    summary: 'Greet the players of a server',
    input: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
  },
  handler,
)
```

Your handler cannot tell it apart from the person, and the same access applies. Changes wait for the person unless they asked for them.

| `ctx`                          |                                                                                           |
| :----------------------------- | :---------------------------------------------------------------------------------------- |
| `route`                        | A request under `/api/v1/plugins/<id>/…`. The panel checks `access` before your code runs |
| `api`                          | Calls the API of the panel with the accepted rights                                       |
| `db`, `kv`                     | The own database, and small values without one                                            |
| `settings`                     | The values from the settings page, which the panel builds from the manifest               |
| `fetch`                        | Requests to accepted hosts. Private addresses are blocked                                 |
| `on`, `cron`, `job`, `enqueue` | Events, times (UTC), and tasks with retries                                               |
| `action`                       | A step for automations                                                                    |
| `daemon`                       | Calls the part on the node                                                                |
| `notify`                       | A notification for people                                                                 |
| `onUninstall`                  | Clean up outside of Airlink. The database is removed by the panel                         |

Requests with `ctx.api` count as confirmed. A plugin with `admin.servers.delete` can delete servers without the password of a person.

### Guards

A guard is asked before something happens, and can refuse it with a reason. The person sees the reason.

```ts
ctx.guard('server.start', async ({ serverId, locale }) => {
  if (await paid(serverId)) return null
  return { deny: locale === 'de' ? 'Bitte bezahle zuerst.' : 'Please pay first.' }
})
```

| Guard           | Asked before                                                             |
| :-------------- | :----------------------------------------------------------------------- |
| `server.start`  | A start or restart by a person, an automation, the API or another plugin |
| `vm.start`      | The same for a virtual machine. You get `vmId` instead of `serverId`     |
| `server.create` | A new server                                                             |
| `server.delete` | Deleting a server                                                        |
| `user.register` | A new account that someone creates themselves, also with an invitation   |

- A plugin is not asked about its own requests.
- If it does not answer within 10 seconds, the operation is refused. The same is true while it restarts after a crash. Turning the plugin off removes its guards.
- The node starts some servers without asking: after a crash, after its own restart, and when a player wakes a sleeping server. Listen to `server.state` for those, and to `vm.state` for machines that start with their node.

### Useful events and requests

- `server.state`, `server.trashed`, `server.restored`, `server.deleted` and `user.created` tell you what happened.
- `vm.created`, `vm.state` and `vm.deleted` do the same for virtual machines. They need `admin.vms.read`.
- `GET /servers/{serverId}/processes` lists the programs that run in a server, with their file, options, processor time and memory. It needs `server.console.read`.
- `PATCH /admin/servers/{serverId}/build` with `featureLimits.locked` takes rights away from everyone on a server except administrators, for example `["server.databases.read"]`. The pages for them disappear. It needs `admin.servers.manage`.
- `featureLimits.siteTypes` in the same request limits which kinds of websites an owner can publish, for example `["static", "php"]`.
- `limits` of a virtual machine can name the only `images` that its owner may install, and `mail: false` keeps port 25 closed.
- `shared: true` when you create a server, a website or a machine ignores the memory and processor that others have booked on the node. Use it for things that take turns. Storage still counts.
- `ownerChose: true` when you create a website treats the address like one from its owner: reserved names are refused, and an own domain needs its proof.
- `ctx.notify('admins', text)` reaches all administrators.

If a plugin crashes, only it stops. After several crashes the panel turns it off.

## The interface

`src/ui.tsx` exports `slots` (parts for places in the panel) or `pages`. React and the parts from `@airlink/plugin-sdk/ui` come from the panel, so the plugin looks like the rest and follows the theme.

Places: `server.tab`, `server.top` (above every page of a server), `vm.top` (above every page of a virtual machine), `server.overview`, `server.console.toolbar`, `server.settings`, `server.files.toolbar`, `dashboard.top`, `dashboard.card`, `admin.overview`, `account.section`. Parts get the props `pluginId` and, on pages of a server, `server`. `vm.top` gets `vm`.

Pages from `pages` in the manifest appear in the menu of a server (`"scope": "server"`), of the administration (`admin`) or of the account (`user`).

Their addresses are short. The name is the last part of the id, so the first page of `dev.airlink.notes` is at `/notes`, `/admin/notes` or `/servers/<server>/notes`. Every further page adds its `path`, such as `/admin/notes/statistics`. If the panel or another plugin already uses the name, the address has the whole id with dashes, such as `/admin/dev-airlink-notes`. To link to a page from your plugin, use `/x/<id>/<path>`: it always leads to the right address.

Pages with the scope `public` are for visitors too, at `/p/<name>`. Links to `/p/<id>/<path>` lead there. With `"start": true`, visitors who open the panel see this page instead of the sign-in. If it does not want to be shown, it calls the function `skip` from its props. `usePanel()` tells it the name of the panel, whether people can create accounts, and whether someone is signed in. Routes for such a page need `{ access: 'public' }`: everyone on the internet can call them.

## The part on the node

A WebAssembly file (`daemon` in the manifest) runs next to the server files, for example to search through large folders without sending them to the panel. It has limits for time and memory, sees only the files of the server it was called for, and has no network. The example plugin shows how to write it in Rust.

## If a plugin breaks the panel

`https://panel.example.com/?safe=1` opens the panel without plugins and themes for you. `sudo airlink safe-mode on` does it for everyone.
