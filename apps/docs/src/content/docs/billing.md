---

title: Billing systems
description: Connect WHMCS, Paymenter or your own shop through the API.
---

Airlink has no billing of its own. A shop does the following through the [API](../api/): create people and servers, suspend and delete them, and sign customers in. There is no ready-made module for WHMCS or Paymenter yet. This page has everything a module needs.

## The API key

Create a user for the shop with a role that has only these rights, and an API key for that user with the same rights. If possible, limit the key to the IP address of the shop.

| Right                                                                  | For                      |
| :--------------------------------------------------------------------- | :----------------------- |
| `admin.users.manage`                                                   | Creating people          |
| `admin.users.impersonate`                                              | Sign-in links            |
| `admin.servers.create`, `admin.servers.manage`, `admin.servers.delete` | Servers                  |
| `admin.images.read`                                                    | Finding the ID of an egg |

The examples use this helper:

```bash
airlink_api() {
  curl -sS --fail-with-body -X "$1" "$PANEL/api/v1$2" \
    -H "Authorization: Bearer $KEY" -H 'Content-Type: application/json' "${@:3}"
}
```

## New order

Create the customer, unless you already know their ID. Without a password they get an email to choose one, if email is set up.

```bash
USER_ID=$(airlink_api POST /admin/users \
  -d '{"email": "anna@example.com", "username": "anna"}' | jq -r .id)
```

Look up the egg once and keep its ID:

```bash
IMAGE_ID=$(airlink_api GET '/admin/images' | jq -r '.[0].id')
```

Create the server. Sizes are in bytes, and a CPU of `100` is one core. Use the ID of your order as `externalId`, and as the `Idempotency-Key`. If the connection breaks and you send the same request again, no second server is created.

```bash
airlink_api POST /admin/servers -H 'Idempotency-Key: order-1042' -d '{
  "name": "Annas server",
  "ownerId": "'"$USER_ID"'",
  "imageId": "'"$IMAGE_ID"'",
  "externalId": "order-1042",
  "limits": { "memory": 2147483648, "disk": 10737418240, "cpu": 200 },
  "featureLimits": { "databases": 1, "backups": 3, "allocations": 2 }
}'
```

Airlink chooses the node with enough space. Add `nodeId` or `locationId` to choose yourself. Installing takes a while. The [webhook](../webhooks/) `server.installed` tells you when it is done.

## Find a server

```bash
SERVER_ID=$(airlink_api GET '/servers?scope=all&externalId=order-1042' | jq -r '.items[0].id')
```

## Unpaid, paid, cancelled, changed

```bash
airlink_api POST "/admin/servers/$SERVER_ID/suspend" -d '{"reason": "Invoice 1042 is open"}'
airlink_api POST "/admin/servers/$SERVER_ID/unsuspend"
airlink_api PATCH "/admin/servers/$SERVER_ID/build" \
  -d '{"limits": {"memory": 4294967296, "disk": 21474836480, "cpu": 400}}'
airlink_api DELETE "/servers/$SERVER_ID"
```

The customer sees the reason. New limits apply after the next restart. A deleted server can be restored for a day.

## Sign customers in

With a button such as _Open panel_ in your shop, customers do not need a second password. Create the link at the moment they click, and redirect them to it:

```bash
airlink_api POST "/admin/users/$USER_ID/login-link" -d '{"path": "/"}' | jq -r .url
```

- The link works once, for two minutes.
- If the account has a second factor, Airlink still asks for it.
- It does not work for accounts with administrator rights. A stolen key of the shop therefore cannot take over the panel.
- Each link is in the audit log.

If your shop can act as an OpenID Connect provider, use **Security → Accounts and login** instead.
