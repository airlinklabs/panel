import { createHash, randomBytes } from 'node:crypto'
import type { VmCloud } from '@airlink/schemas'
import ipaddr from 'ipaddr.js'

const itoa = './0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const sha512 = (...p: Buffer[]) => {
  const h = createHash('sha512')
  for (const x of p) h.update(x)
  return h.digest()
}
/** The password format of /etc/shadow (`$6$`), so the password itself never leaves the panel. */
export function sha512crypt(password: string, saltText = randomSalt(), rounds = 5000): string {
  const key = Buffer.from(password, 'utf8')
  const salt = Buffer.from(saltText.slice(0, 16), 'utf8')
  const fill = (d: Buffer, n: number) => Buffer.alloc(n, d)
  const b = sha512(key, salt, key)
  const parts: Buffer[] = [key, salt, fill(b, key.length)]
  for (let n = key.length; n > 0; n >>= 1) parts.push(n & 1 ? b : key)
  let a = sha512(...parts)
  const p = fill(sha512(...Array.from({ length: key.length }, () => key)), key.length)
  const s = fill(sha512(...Array.from({ length: 16 + a[0]! }, () => salt)), salt.length)
  for (let i = 0; i < rounds; i++) {
    const c: Buffer[] = [i % 2 ? p : a]
    if (i % 3) c.push(s)
    if (i % 7) c.push(p)
    c.push(i % 2 ? a : p)
    a = sha512(...c)
  }
  let out = ''
  const add = (x: number, y: number, z: number, n: number) => {
    let w = (x << 16) | (y << 8) | z
    for (let i = 0; i < n; i++, w >>= 6) out += itoa[w & 63]
  }
  for (let i = 0; i < 21; i++) {
    const t = [i, i + 21, i + 42]
    const [x, y, z] = [t[i % 3]!, t[(i + 1) % 3]!, t[(i + 2) % 3]!]
    add(a[x]!, a[y]!, a[z]!, 4)
  }
  add(0, 0, a[63]!, 2)
  return `$6$${rounds === 5000 ? '' : `rounds=${rounds}$`}${salt.toString()}$${out}`
}
const randomSalt = () => [...randomBytes(16)].map((b) => itoa[b & 63]).join('')

export type StoredCloud = Omit<VmCloud, 'password'> & {
  hash: string | null
  /** For the owner to look up. Missing for machines from before it was kept. */
  password?: string | null
  /** Names that the user had before. */
  former?: string[]
  /** When the login was changed, in milliseconds. */
  changedAt?: number
}
/**
 * Brings a changed login into an installed system. Runs once per change, before the services start and without a new
 * instance id, so the commands of the first start do not run again. All values are checked: names by `vmUser`, and
 * the hash only has signs that mean nothing between single quotes.
 */
export function loginScript(c: StoredCloud) {
  const u = c.username
  return `u=${u}
has() { id "$1" >/dev/null 2>&1; }
home() { grep "^$1:" /etc/passwd | cut -d: -f6; }
person() { [ "$(id -u "$1")" -ge 1000 ]; }
moved=
for o in ${(c.former ?? []).join(' ')}; do
  has "$o" || continue
  moved=1
  if person "$o" && ! has $u && usermod -l $u "$o"; then
    usermod -d /home/$u -m $u
    groupmod -n $u "$o"
  else
    has $u || useradd -m -s "$(grep "^$o:" /etc/passwd | cut -d: -f7)" $u
    keys="$(home $u)/.ssh"
    if [ -s "$(home "$o")/.ssh/authorized_keys" ] && [ ! -s "$keys/authorized_keys" ]; then
      mkdir -p "$keys"
      cp "$(home "$o")/.ssh/authorized_keys" "$keys/"
      chown -R $u: "$keys"
      chmod 700 "$keys"
    fi
    # The old name must not stay open with the old password.
    if person "$o"; then usermod -p '!' -e 1 "$o"; else usermod -p '*' "$o"; fi
  fi
  [ ! -f /etc/sudoers.d/90-cloud-init-users ] || sed -i "/^$o /d" /etc/sudoers.d/90-cloud-init-users
done
usermod -p '${c.hash ?? '*'}' $u
if [ -n "$moved" ]; then
  usermod -e '' $u
  mkdir -p /etc/sudoers.d
  ${u === 'root' ? 'rm -f /etc/sudoers.d/90-airlink' : `echo '${u} ALL=(ALL) NOPASSWD:ALL' > /etc/sudoers.d/90-airlink; chmod 440 /etc/sudoers.d/90-airlink`}
fi
mkdir -p /etc/ssh/sshd_config.d
${
  c.hash
    ? `printf '%s\n' 'PasswordAuthentication yes' ${u === 'root' ? "'PermitRootLogin yes' " : ''}> /etc/ssh/sshd_config.d/10-airlink.conf`
    : 'rm -f /etc/ssh/sshd_config.d/10-airlink.conf'
}
`
}
export interface CloudInput {
  id: string
  revision: number
  hostname: string
  fqdn: string | null
  os: string
  mac: string
  cloud: StoredCloud
  addresses: { ip: string; cidr: string; gateway: string }[]
  dns: string[]
}
export const linkGateway = '169.254.77.1'
/** What the machine has to know about its addresses. Used for cloud-init and shown to people who install by hand. */
export function addressing(ip: string, cidr: string, gateway: string | null) {
  if (ipaddr.parse(ip).kind() === 'ipv6') return { ip, prefix: 128, gateway: 'fe80::1', onLink: true }
  const prefix = Number(cidr.split('/')[1])
  return prefix === 32
    ? { ip, prefix, gateway: linkGateway, onLink: true }
    : { ip, prefix, gateway: gateway ?? linkGateway, onLink: false }
}
/** JSON is valid YAML, so nothing a person typed can change the structure. */
export function cloudInit(i: CloudInput) {
  const c = i.cloud
  const meta = {
    'instance-id': `${i.id}-${i.revision}`,
    'local-hostname': i.hostname,
  }
  const boot = [
    // Alpine does not take the name servers from the network settings.
    ...(i.os === 'alpine'
      ? [['sh', '-c', `printf 'nameserver %s\\n' ${i.dns.join(' ')} > /etc/resolv.conf`]]
      : []),
    ...(c.changedAt
      ? [['cloud-init-per', 'once', `airlink-login-${c.changedAt}`, 'sh', '-c', loginScript(c)]]
      : []),
  ]
  const config = {
    hostname: i.hostname,
    ...(i.fqdn ? { fqdn: i.fqdn } : {}),
    manage_etc_hosts: true,
    users: [
      {
        name: c.username,
        ...(c.username === 'root' ? {} : { sudo: 'ALL=(ALL) NOPASSWD:ALL', groups: 'adm' }),
        // Alpine comes without bash. An account with a missing shell could not sign in.
        ...(i.os === 'alpine' ? {} : { shell: '/bin/bash' }),
        // `*` fits no password. A locked account would refuse SSH keys as well on systems without PAM.
        lock_passwd: false,
        hashed_passwd: c.hash ?? '*',
        ssh_authorized_keys: c.sshKeys,
      },
    ],
    disable_root: c.username !== 'root',
    ssh_pwauth: !!c.hash,
    ...(boot.length ? { bootcmd: boot } : {}),
    // Later changes run cloud-init again. The machine keeps its identity then.
    ...(i.revision > 1 ? { ssh_deletekeys: false } : {}),
    package_update: c.upgrade || c.packages.length > 0,
    package_upgrade: c.upgrade,
    ...(c.packages.length ? { packages: c.packages } : {}),
    ...(c.commands.length ? { runcmd: c.commands } : {}),
  }
  const own = `#cloud-config\n${JSON.stringify(config, null, 1)}\n`
  const b = `airlink-${createHash('sha256').update(own).update(c.custom).digest('hex').slice(0, 24)}`
  const part = (type: string, text: string) =>
    `--${b}\nContent-Type: ${type}; charset="utf-8"\nMIME-Version: 1.0\nContent-Transfer-Encoding: base64\n\n${Buffer.from(text).toString('base64').replace(/.{76}/g, '$&\n')}\n`
  const user = c.custom.trim()
    ? `Content-Type: multipart/mixed; boundary="${b}"\nMIME-Version: 1.0\n\n${part('text/cloud-config', own)}${part(c.custom.startsWith('#!') ? 'text/x-shellscript' : 'text/cloud-config', c.custom)}--${b}--\n`
    : own
  const list = i.addresses.map((a) => addressing(a.ip, a.cidr, a.gateway))
  const network = {
    version: 2,
    ethernets: {
      eth0: {
        match: { macaddress: i.mac },
        'set-name': 'eth0',
        dhcp4: false,
        dhcp6: false,
        addresses: list.map((a) => `${a.ip}/${a.prefix}`),
        routes: [false, true].flatMap((v6) => {
          const a = list.find((x) => x.ip.includes(':') === v6)
          return a
            ? [{ to: v6 ? '::/0' : '0.0.0.0/0', via: a.gateway, ...(a.onLink ? { 'on-link': true } : {}) }]
            : []
        }),
        nameservers: { addresses: i.dns },
      },
    },
  }
  return { meta: JSON.stringify(meta), user, network: JSON.stringify(network) }
}
