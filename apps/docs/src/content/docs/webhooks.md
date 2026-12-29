---

title: Webhooks
description: Get a request when something happens.
---

**Administration → Settings → Webhooks** covers the whole panel, and **Webhooks** in the settings of a server only that one. Airlink sends a `POST` with JSON:

```json
{
  "id": "0199f3c2-…",
  "event": "server.installed",
  "createdAt": "2026-10-02T12:00:00.000Z",
  "data": {
    "server": {
      "id": "…",
      "name": "Survival",
      "ownerId": "…",
      "nodeId": "…",
      "state": "offline",
      "externalId": "order-1042"
    }
  }
}
```

| Events  |                                                                                                                                                   |
| :------ | :------------------------------------------------------------------------------------------------------------------------------------------------ |
| Servers | `server.created`, `server.deleted`, `server.installed`, `server.state`, `server.crash`, `server.suspended`, `server.unsuspended`, `server.player` |
| Backups | `backup.succeeded`, `backup.failed`                                                                                                               |
| People  | `user.created`, `user.updated`, `user.deleted`                                                                                                    |
| Nodes   | `node.online`, `node.offline`                                                                                                                     |
| Tasks   | `job.succeeded`, `job.failed`                                                                                                                     |
| Tickets | `ticket.created`, `ticket.reply`                                                                                                                  |

## Check the signature

Everyone can send a request to your address. The header `Airlink-Signature` proves that it came from your panel. It looks like `t=1790942400,v1=5f2c…`, where `v1` is the HMAC-SHA256 of the time, a dot and the body, with the secret of the webhook.

```js title="verify.mjs"
import { createHmac, timingSafeEqual } from 'node:crypto'

/** `body` is the text as it arrived, before JSON.parse. */
export function isFromAirlink(body, header, secret) {
  const { t, v1 } = Object.fromEntries(header.split(',').map((x) => x.split('=')))
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > 300) return false
  const expected = createHmac('sha256', secret).update(`${t}.${body}`).digest()
  const given = Buffer.from(v1, 'hex')
  return given.length === expected.length && timingSafeEqual(given, expected)
}
```

## Delivery

Answer with a status below 300 within ten seconds. Otherwise Airlink tries again, up to eight times with growing pauses. The `id` stays the same, so you can recognize repeated deliveries. Events can arrive in another order.

The page of the webhook shows every delivery with its answer, and can send it again. A webhook that fails ten deliveries in a row is turned off.
