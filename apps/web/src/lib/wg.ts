/** Reads the file format of wg-quick, which most providers hand out. */
export function parseWg(text: string) {
  const o: Record<string, string> = {}
  let part = ''
  for (const raw of text.split('\n')) {
    const l = raw.replace(/#.*/, '').trim()
    const s = /^\[(\w+)\]$/.exec(l)
    if (s) part = s[1]!.toLowerCase()
    const m = /^(\w+)\s*=\s*(.+)$/.exec(l)
    if (m) {
      const k = `${part}.${m[1]!.toLowerCase()}`
      o[k] = o[k] ? `${o[k]},${m[2]}` : m[2]!
    }
  }
  const list = (v?: string) =>
    v
      ?.split(',')
      .map((x) => x.trim())
      .filter(Boolean) ?? []
  return {
    privateKey: o['interface.privatekey'] ?? '',
    addresses: list(o['interface.address']),
    listenPort: Number(o['interface.listenport'] ?? 0),
    mtu: Number(o['interface.mtu'] ?? 1420),
    peerPublicKey: o['peer.publickey'] ?? '',
    presharedKey: o['peer.presharedkey'] ?? '',
    endpoint: o['peer.endpoint'] ?? '',
    allowedIps: list(o['peer.allowedips']),
    keepalive: Number(o['peer.persistentkeepalive'] ?? 25),
  }
}
