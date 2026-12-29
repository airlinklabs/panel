import { createDecipheriv, createHmac, timingSafeEqual } from 'node:crypto'

/** Reads values that Laravel encrypted with APP_KEY (AES-256-CBC with an HMAC). */
export function laravel(appKey: string) {
  const key = Buffer.from(
    appKey.trim().replace(/^base64:/, ''),
    appKey.trim().startsWith('base64:') ? 'base64' : 'utf8',
  )
  if (key.length !== 32) throw new Error('app_key_invalid')
  return (value: string): string => {
    const p = JSON.parse(Buffer.from(value, 'base64').toString()) as {
      iv: string
      value: string
      mac: string
    }
    const mac = createHmac('sha256', key)
      .update(p.iv + p.value)
      .digest()
    if (!timingSafeEqual(mac, Buffer.from(p.mac, 'hex'))) throw new Error('app_key_wrong')
    const d = createDecipheriv('aes-256-cbc', key, Buffer.from(p.iv, 'base64'))
    const text = d.update(p.value, 'base64', 'utf8') + d.final('utf8')
    // encrypt() stores a serialized PHP string, encryptString() the plain text.
    const m = /^s:(\d+):"([\s\S]*)";$/.exec(text)
    return m && Buffer.byteLength(m[2]!) === Number(m[1]) ? m[2]! : text
  }
}
