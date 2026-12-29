---

title: Servers, files and console
description: Start servers, send commands and work with files through the API.
---

The examples use `PANEL`, `KEY` and `SERVER_ID`, as explained under [API](../api/), and this helper:

```bash
airlink_api() {
  curl -sS --fail-with-body -X "$1" "$PANEL/api/v1$2" -H "Authorization: Bearer $KEY" "${@:3}"
}
json='Content-Type: application/json'
```

## Start and stop

`start`, `stop`, `restart` and `kill` answer at once. The `status` of the server says when it is done:

```bash
airlink_api POST "/servers/$SERVER_ID/power/start"
until [ "$(airlink_api GET "/servers/$SERVER_ID" | jq -r .status)" = running ]; do sleep 2; done
```

To do the same with several servers, send `{"serverIds": […], "action": "restart"}` to [`/servers/power`](../reference/servers/#postServersPower).

## Console

```bash
airlink_api POST "/servers/$SERVER_ID/command" -H "$json" -d '{"command": "say hello"}'
airlink_api GET "/servers/$SERVER_ID/console/log?lines=20&format=text"
```

### Follow it live

Open a WebSocket at `/api/v1/servers/<id>/console`. It sends the last lines first, then everything new, and accepts commands.

```js title="console.mjs"
const { PANEL, KEY, SERVER_ID } = process.env
const ws = new WebSocket(`${PANEL.replace(/^http/, 'ws')}/api/v1/servers/${SERVER_ID}/console`, {
  headers: { authorization: `Bearer ${KEY}` },
})
ws.onopen = () => ws.send(JSON.stringify({ t: 'command', text: 'say hello' }))
ws.onmessage = (e) => {
  const m = JSON.parse(e.data)
  if (m.t === 'hello' || m.t === 'lines') for (const l of m.lines) console.log(l.x)
  if (m.t === 'state') console.log('The server is now', m.state)
  if (m.t === 'error') console.error(m.code)
}
ws.onclose = (e) => console.error('Closed:', e.code, e.reason)
```

| `t`       | Contains                                                                                    |
| :-------- | :------------------------------------------------------------------------------------------ |
| `hello`   | `state`, `stats` and the last `lines`. Always the first message                             |
| `lines`   | New `lines`. In each, `s` is its number, `t` the time and `x` the text with its color codes |
| `partial` | `text` of a line that is not finished yet                                                   |
| `state`   | `state`, such as `starting`                                                                 |
| `stats`   | `stats`: processor, memory, disk, network and players                                       |
| `error`   | `code`: why a command was refused, such as `forbidden`, `too_fast` or `server_offline`      |

The connection ends after ten minutes with the code `4401`. Then open it again, and skip the lines whose `s` you already have. `4403` means that the access was taken away.

## Resource usage

```bash
airlink_api GET "/servers/$SERVER_ID/stats" | jq '{state, cpu, memory, disk, players}'
airlink_api GET "/servers/$SERVER_ID/metrics" | jq length
```

`stats` is this moment, `metrics` the history of the last 24 hours, or another `range`.

## Files

Paths begin in the folder of the server. Write special characters in the address as `%20` and so on. `curl` does it with `-G --data-urlencode`. A file can only be written into a folder that exists. Uploads and moves create missing folders themselves.

```bash
airlink_api GET "/servers/$SERVER_ID/files" | jq -r '.entries[] | "\(.kind) \(.size) \(.name)"'
airlink_api POST "/servers/$SERVER_ID/files/mkdir" -H "$json" -d '{"path": "notes"}'
airlink_api PUT "/servers/$SERVER_ID/files/content?path=notes/hello.txt" --data-binary 'Hello'
airlink_api GET "/servers/$SERVER_ID/files/content" -G --data-urlencode 'path=notes/hello.txt'
```

### Change a file without overwriting others

Every file has an `etag`, which changes with the file. Send the one you read in `If-Match`. If somebody else was faster, the answer is 412 with the code `file_changed`, and nothing is lost.

```bash
ETAG=$(airlink_api GET "/servers/$SERVER_ID/files/stat?path=notes/hello.txt" | jq -r .etag)
airlink_api PUT "/servers/$SERVER_ID/files/content?path=notes/hello.txt" -H "If-Match: $ETAG" --data-binary 'Hello again'
```

### Upload big files

`files/content` takes up to 8 MB. Bigger files arrive in parts, and an upload that broke off continues where it stopped:

```bash title="upload.sh"
upload() {
  local file=$1 path=$2 size start id offset part
  size=$(stat -c %s "$file")
  start=$(airlink_api POST "/servers/$SERVER_ID/files/uploads" -H "$json" \
    -d "$(jq -n --arg path "$path" --argjson size "$size" '{path: $path, size: $size, overwrite: true}')")
  id=$(jq -r .id <<<"$start") offset=$(jq -r .offset <<<"$start") part=$(jq -r .chunkSize <<<"$start")
  while ((offset < size)); do
    offset=$(dd if="$file" bs=1M iflag=skip_bytes,count_bytes skip="$offset" count="$part" status=none |
      airlink_api PATCH "/servers/$SERVER_ID/files/uploads/$id" -H "Upload-Offset: $offset" \
        -H 'Content-Type: application/octet-stream' --data-binary @- | jq -r .offset)
  done
}
head -c 20000000 /dev/zero >world.zip
upload world.zip backups/world.zip
```

### Download

```bash
airlink_api GET "/servers/$SERVER_ID/files/download?path=backups/world.zip" -o world.zip
airlink_api GET "/servers/$SERVER_ID/files/download" -G --data-urlencode 'paths=["notes","backups"]' -o files.zip
```

For a link that works in a browser without a key, once and for a short time, use [`download-link`](../reference/servers/#postServersServerIdDownloadLink).

### Move, delete and restore

```bash
airlink_api POST "/servers/$SERVER_ID/files/move" -H "$json" \
  -d '{"items": [{"from": "notes/hello.txt", "to": "notes/old.txt"}]}'
TRASH=$(airlink_api POST "/servers/$SERVER_ID/files/delete" -H "$json" -d '{"paths": ["notes/old.txt"]}')
airlink_api POST "/servers/$SERVER_ID/files/trash/restore" -H "$json" -d "$(jq '{ids: .trash}' <<<"$TRASH")"
```

Archives, copies and downloads from another address run as [tasks](../api/#tasks), because they can take a while: [`files/jobs/…`](../reference/files/).

## Create servers

People with a quota create servers for themselves with [`POST /servers`](../reference/servers/#postServers). Administrators create them for anybody with [`POST /admin/servers`](../reference/servers/#postAdminServers). [Billing systems](../billing/) shows the whole way from an order to a cancellation.
