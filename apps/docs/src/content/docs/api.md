---

title: API
description: Everything the panel can do is in its API.
---

The panel uses the same API that you can use. The [reference](../reference/servers/) lists all requests. Your panel has the description for tools (OpenAPI 3.1) at `/api/v1/openapi.json`.

## Sign in

Create a key under **Account → API keys**. Choose what it can do, and if you want an expiry date and allowed IP addresses. A key can never do more than you can. It is shown only once.

```bash
curl -sS --fail-with-body "$PANEL/api/v1/servers" -H "Authorization: Bearer $KEY"
```

## Lists

Lists return `items` and `nextCursor`. Send it as `cursor` to get the next page, until it is `null`. `limit` is at most 100.

```bash
curl -sS --fail-with-body "$PANEL/api/v1/servers?limit=20&search=survival" -H "Authorization: Bearer $KEY" |
  jq -r '.items[] | "\(.id) \(.name) \(.status)"'
```

## Errors

Errors follow RFC 9457. `code` never changes for the same problem, so use it in programs. [All codes](../errors/).

```json
{
  "type": "urn:airlink:error:validation_failed",
  "title": "validation failed",
  "status": 422,
  "code": "validation_failed",
  "params": { "issues": [{ "path": "name", "message": "…", "code": "minLength", "min": 1 }] }
}
```

| Status | Meaning                                               |
| :----- | :---------------------------------------------------- |
| 401    | The key is missing, wrong or expired                  |
| 403    | The key may not do this                               |
| 404    | It does not exist, or you may not know that it does   |
| 409    | It does not fit the current state                     |
| 422    | Something in the request is wrong                     |
| 429    | Too many requests. Wait as long as `Retry-After` says |

## Tasks

Things that take longer return a `jobId`. Ask for its state:

```bash
SERVER_ID=$(curl -sS --fail-with-body "$PANEL/api/v1/servers" -H "Authorization: Bearer $KEY" | jq -r '.items[0].id')
JOB_ID=$(curl -sS --fail-with-body -X POST "$PANEL/api/v1/servers/$SERVER_ID/backups" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d '{"name": "From a script"}' | jq -r .jobId)
curl -sS --fail-with-body "$PANEL/api/v1/jobs/$JOB_ID" -H "Authorization: Bearer $KEY" | jq -r .status
```

## Send a request again safely

Add an `Idempotency-Key` with a value of your own to requests that create something. A repeated request with the same key returns the first answer.

## Live events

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

`headers` works in Node.js. Browsers use the login of the panel instead. To be called when something happens, use [webhooks](../webhooks/).

## Changes

The address contains the version. In `v1`, fields can be added, but not removed or changed. Ignore fields that you do not know.
