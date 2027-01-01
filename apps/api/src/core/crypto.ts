import {
  argon2,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  hkdfSync,
  randomBytes,
  sign,
  timingSafeEqual,
  verify,
} from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { promisify } from 'node:util'
import { config } from './config.ts'

const argon = promisify(argon2)

/** The master key file holds one base64 key per line as `id:key`. The first line encrypts, all lines decrypt. */
function loadKeys(): { id: string; key: Buffer }[] {
  const file = config.masterKeyFile
  if (!existsSync(file)) {
    if (process.env.NODE_ENV === 'production')
      throw new Error(`Master key ${file} is missing. Restore it from your backup.`)
    mkdirSync(dirname(file), { recursive: true })
    writeFileSync(file, `k1:${randomBytes(32).toString('base64')}\n`, { mode: 0o600 })
  }
  return readFileSync(file, 'utf8')
    .trim()
    .split('\n')
    .map((line) => {
      const [id, key] = line.split(':')
      const buf = Buffer.from(key ?? '', 'base64')
      if (!id || buf.length !== 32) throw new Error(`Master key ${file} is malformed.`)
      return { id, key: buf }
    })
}
const keys = loadKeys()
/** Names a master key without revealing it. Printed next to backups, so people know which key file belongs to them. */
export const keyFingerprint = (k = keys[0]!) =>
  `${k.id}-${createHash('sha256').update('airlink-key').update(k.key).digest('hex').slice(0, 12)}`
/** A key for one purpose. Looked up by fingerprint, so older keys in the file keep working. */
export function derivedKey(info: string, fingerprint = keyFingerprint()): Buffer | null {
  const k = keys.find((x) => keyFingerprint(x) === fingerprint)
  return k ? Buffer.from(hkdfSync('sha256', k.key, Buffer.alloc(0), info, 32)) : null
}

/** `context` (table:column:row) is bound to the ciphertext, so values cannot be swapped between rows. */
export function encrypt(plain: string, context: string): string {
  const { id, key } = keys[0]!
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv).setAAD(Buffer.from(context))
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()])
  return `${id}.${iv.toString('base64url')}.${body.toString('base64url')}`
}
export function decrypt(value: string, context: string): string {
  const [id, iv, body] = value.split('.')
  const key = keys.find((k) => k.id === id)?.key
  if (!key || !iv || !body) throw new Error('Secret was encrypted with an unknown master key.')
  const buf = Buffer.from(body, 'base64url')
  const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url')).setAAD(Buffer.from(context))
  d.setAuthTag(buf.subarray(-16))
  return d.update(buf.subarray(0, -16), undefined, 'utf8') + d.final('utf8')
}

const ARGON = { memory: 19456, passes: 2, parallelism: 1, tagLength: 32 }
export async function hashPassword(password: string): Promise<string> {
  const nonce = randomBytes(16)
  const tag = (await argon('argon2id', { message: password, nonce, ...ARGON })) as Buffer
  const b = (x: Buffer) => x.toString('base64').replace(/=+$/, '')
  return `$argon2id$v=19$m=${ARGON.memory},t=${ARGON.passes},p=${ARGON.parallelism}$${b(nonce)}$${b(tag)}`
}
/** Hashes from other panels are bcrypt. They are replaced at the next login. */
export const isForeignHash = (hash: string) => /^\$2[aby]\$/.test(hash)
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  if (isForeignHash(hash)) return (await import('bcryptjs')).compare(password, hash)
  const m = /^\$argon2id\$v=19\$m=(\d+),t=(\d+),p=(\d+)\$([^$]+)\$([^$]+)$/.exec(hash)
  if (!m) return false
  const want = Buffer.from(m[5]!, 'base64')
  const got = (await argon('argon2id', {
    message: password,
    nonce: Buffer.from(m[4]!, 'base64'),
    memory: +m[1]!,
    passes: +m[2]!,
    parallelism: +m[3]!,
    tagLength: want.length,
  })) as Buffer
  return timingSafeEqual(want, got)
}
/** Compares secrets without telling through its duration how much of them is right. */
export const safeEqual = (a: string, b: string) => timingSafeEqual(sha256(a), sha256(b))
/** Verified against when the account does not exist, so response times do not reveal accounts. */
export const dummyHash = await hashPassword(randomBytes(16).toString('hex'))

export const sha256 = (v: string | Buffer) => createHash('sha256').update(v).digest()
export const randomToken = (bytes = 32) => randomBytes(bytes).toString('base64url')
/** API keys and tokens carry 256 random bits, so a fast hash is sufficient. */
export const hashToken = (token: string) => sha256(token)

let stamp = 0
let count = 0
/** Ids made one after another sort in that order, also within one millisecond. Lists and the steps of the assistant rely on it. */
export function uuidv7(): string {
  const b = randomBytes(16)
  const now = Date.now()
  if (now > stamp) {
    stamp = now
    count = b.readUInt16BE(6) & 0x7ff
  } else if (++count > 0xfff) {
    stamp++
    count = 0
  }
  b.writeUIntBE(stamp, 0, 6)
  b.writeUInt16BE(0x7000 | count, 6)
  b[8] = (b[8]! & 0x3f) | 0x80
  const h = b.toString('hex')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

export const newSigningKey = () =>
  generateKeyPairSync('ed25519').privateKey.export({ type: 'pkcs8', format: 'pem' }).toString()
export function signer(pem: string) {
  const key = createPrivateKey(pem)
  const raw = createPublicKey(key).export({ format: 'jwk' }).x!
  return {
    publicKey: raw,
    jws(payload: object) {
      const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url')
      const head = `${enc({ alg: 'EdDSA', typ: 'JWT' })}.${enc(payload)}`
      return `${head}.${sign(null, Buffer.from(head), key).toString('base64url')}`
    },
    sign: (data: string | Buffer) => sign(null, Buffer.from(data as string), key),
  }
}
export function verifyEd25519(publicKeyB64url: string, data: Buffer, signature: Uint8Array): boolean {
  try {
    return verify(
      null,
      data,
      createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: publicKeyB64url }, format: 'jwk' }),
      signature,
    )
  } catch {
    return false
  }
}
