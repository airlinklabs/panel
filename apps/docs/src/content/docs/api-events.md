---

title: Live events
description: One connection that tells you what changes on servers, machines and tasks.
---

Open a WebSocket at `/api/v1/events` and say what you want to follow. Everything about your own account always comes.

```js title="follow.mjs"
const ws = new WebSocket(`${process.env.PANEL.replace(/^http/, 'ws')}/api/v1/events`, {
  headers: { authorization: `Bearer ${process.env.KEY}` },
})
ws.onopen = () => ws.send(JSON.stringify({ subscribe: [`server:${process.env.SERVER_ID}`] }))
ws.onmessage = (e) => {
  const { topic, type, data } = JSON.parse(e.data)
  console.log(topic, type, data)
}
```

`headers` works in Node.js. Browsers use the login of the panel instead. To be called when something happens, without a connection that stays open, use [webhooks](../webhooks/).

Send `{"unsubscribe": ["server:…"]}` to stop following. Events that are missed while the connection is closed do not come later, so load the current state after connecting again.

## Topics

Topics need the full ID, not the short one. If the key may not follow a topic, the answer has the type `denied`.

| Topic         | Type           | Data                                                               |
| :------------ | :------------- | :----------------------------------------------------------------- |
| `user:<id>`   | `job`          | A [task](../reference/jobs/#getJobsJobId) that you started changed |
|               | `notification` | A new notification                                                 |
|               | `mcp.approval` | An AI client waits for your approval                               |
|               | `ticket`       | A ticket changed                                                   |
| `server:<id>` | `server`       | Something about the server changed. Load it again                  |
|               | `server.state` | `state`, such as `running`                                         |
|               | `server.usage` | `cpu`, `memory`, `disk`, `netRx`, `netTx`, `players`               |
|               | `server.crash` | `detail`: what is known about the crash                            |
|               | `automation`   | An automation ran                                                  |
|               | `job`          | A task of the server changed                                       |
| `vm:<id>`     | `vm`           | `state` and `stat` of a virtual machine                            |
| `job:<id>`    | `job.log`      | New `lines` in the log of a task                                   |

`user:<id>` with your own ID is always included. The panel itself also uses the topic `admin`, which API keys cannot follow.

The output of the console has [a connection of its own](../api-servers/#follow-it-live).
