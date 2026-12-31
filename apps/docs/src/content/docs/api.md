---

title: API
description: Everything the panel can do is in its API.
---

The panel uses the same API that you can use.

- [Servers, files and console](../api-servers/): examples for what is needed most
- [Live events](../api-events/): follow what happens instead of asking again and again
- [All requests](../requests/): every address with the right it needs. The API reference in the menu has the details and an example for each
- [Rights](../permissions/): what a key can be allowed to do

Your panel has the description for tools (OpenAPI 3.1) at `/api/v1/openapi.json`. With it, Postman, Insomnia and generators for clients know every request. They also take the address of the panel from it, which is the one in [`AIRLINK_URL`](../configuration/).

## Sign in

All addresses begin with the one of your panel and `/api/v1`. The examples use `PANEL` for the panel, such as `https://panel.example.com`, and `KEY` for the key.

Create a key under **Account → API keys**. Choose what it can do, and if you want an expiry date and allowed IP addresses. A key can never do more than you can. It is shown only once.

```bash
curl -sS --fail-with-body "$PANEL/api/v1/servers" -H "Authorization: Bearer $KEY"
```

Keys cannot change what protects the account: its password, email address, second factor and other keys. The reference says so at these requests.

## Values

- **IDs** are UUIDs. For a server, the short ID from the address bar works too, such as `1a2b3c4d`.
- **Sizes** are in bytes, and a CPU of `100` is one core.
- **Times** are in UTC, such as `2026-10-02T12:00:00.000Z`.
- **Changes** with `PATCH` only need the fields that change.
- Requests with a body need the header `Content-Type: application/json`.

## Lists

Most lists return `items` and `nextCursor`. Send it as `cursor` to get the next page, until it is `null`. `limit` is at most 100.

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
| 503    | The node of the server is offline                     |

A key can send 600 requests per minute, unless the [configuration](../configuration/) says otherwise. Some requests have a lower limit of their own, which the reference shows. The headers `RateLimit-Limit`, `RateLimit-Remaining` and `RateLimit-Reset` of each answer say where you are.

## Tasks

Things that take longer return a `jobId`. The task is over when its `status` is `succeeded`, `failed` or `cancelled`. If it failed, `errorCode` says why.

```bash
SERVER_ID=$(curl -sS --fail-with-body "$PANEL/api/v1/servers" -H "Authorization: Bearer $KEY" | jq -r '.items[0].id')
JOB_ID=$(curl -sS --fail-with-body -X POST "$PANEL/api/v1/servers/$SERVER_ID/backups" \
  -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' -d '{"name": "From a script"}' | jq -r .jobId)
curl -sS --fail-with-body "$PANEL/api/v1/jobs/$JOB_ID" -H "Authorization: Bearer $KEY" | jq -r .status
```

## Send a request again safely

Add an `Idempotency-Key` with a value of your own to requests that create something. For 24 hours, a repeated request with the same key returns the first answer instead of doing it twice. If the answer contained a secret, the repeated request fails with `already_processed`.

## Changes

The address contains the version. In `v1`, fields can be added, but not removed or changed. Ignore fields that you do not know.
