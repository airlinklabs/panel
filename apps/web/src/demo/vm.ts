import type { Result } from '../lib/api.ts'
import { ago, drop, find, GB, get, id, MB, nextMonth, on, unavailable, wave } from './core.ts'
import { nodes, self } from './world.ts'

type Vm = Result<'/vms/{vmId}'>
const [a, b, far] = nodes as [(typeof nodes)[number], (typeof nodes)[number], (typeof nodes)[number]]
const cluster = id()
const pools = [a, b].map((n, i) => ({
  id: id(),
  nodeId: n.id,
  name: i ? 'Backups' : 'NVMe',
  mount: i ? '/mnt/backups' : '',
  kinds: (i ? ['images', 'backups'] : ['disks', 'images']) as ('disks' | 'images' | 'backups')[],
  total: (i ? 4000 : 1800) * GB,
  used: (i ? 940 : 510) * GB,
  promised: i ? 0 : 60 * GB,
  error: null,
}))
const tunnel = id()
const net = (name: string, cidr: string, more: object = {}) => ({
  id: id(),
  nodeId: a.id,
  name,
  nat: false,
  cidr,
  gateway: null,
  first: null,
  last: null,
  announce: false,
  tunnelId: null,
  dns: [],
  used: 1,
  size: 5,
  ...more,
})
const nets = [
  net('Public', '203.0.113.8/29'),
  net('Private', '10.50.0.0/24', { nat: true, size: 253 }),
  net('Through WireGuard', '198.51.100.16/29', { tunnelId: tunnel, used: 0 }),
]
const image = (name: string, os: string, url: string) => ({
  id: id(),
  name,
  kind: 'cloud' as const,
  url,
  checksum: '',
  os,
  username: os,
  size: 420 * MB,
  minDisk: 3 * GB,
  enabled: true,
  files: [{ poolId: pools[1]!.id, status: 'ready', error: null }],
})
const images = [
  image(
    'Debian 13',
    'debian',
    'https://cloud.debian.org/images/cloud/trixie/latest/debian-13-genericcloud-amd64.qcow2',
  ),
  image(
    'Ubuntu 24.04',
    'ubuntu',
    'https://cloud-images.ubuntu.com/noble/current/noble-server-cloudimg-amd64.img',
  ),
]
const domain = { id: id(), name: 'example.com' }
const vm = (
  n: number,
  name: string,
  nat: boolean,
  img: (typeof images)[number],
  more: Partial<Vm> = {},
): Vm => {
  const host = `ssh-0${n}.fra-1.${domain.name}`
  const net = nets[nat ? 1 : 0]!
  const ip = nat ? '10.50.0.2' : '203.0.113.10'
  return {
    id: id(),
    number: n,
    name,
    status: 'ready',
    error: null,
    state: 'running',
    node: { id: a.id, name: a.name, online: true },
    owner: { id: self.id, username: self.username },
    vcpus: 2,
    memory: 4 * GB,
    disk: 30 * GB,
    addresses: [ip],
    host,
    image: img.name,
    os: img.os,
    suspended: false,
    stat: {
      cpu: 14,
      memory: 1.7 * GB,
      disk: 6.2 * GB,
      netRx: 32_000,
      netTx: 81_000,
      uptime: 420_000,
      error: '',
    },
    admin: true,
    suspendReason: null,
    cpuPercent: 0,
    network: 0,
    trafficLimit: { max: 1000 * GB, count: 'both', after: 'slow', slow: 10_000_000 },
    traffic: { received: 84 * GB, sent: 231 * GB, used: 315 * GB, over: false, resetsAt: nextMonth() },
    uefi: false,
    mac: `52:54:00:00:00:0${n}`,
    username: img.os,
    login: { username: img.os, password: 'shown', pending: false },
    iso: null,
    disks: [{ id: id(), size: 30 * GB, poolId: pools[0]!.id, pool: pools[0]!.name }],
    networks: [
      {
        id: net.id,
        network: net.name,
        nat,
        ip,
        prefix: nat ? 24 : 29,
        gateway: nat ? '10.50.0.1' : '203.0.113.9',
        onLink: false,
      },
    ],
    forwards: nat
      ? [25_603, 25_611, 25_617, 25_620].map((port, i) => ({
          id: id(),
          protocol: 'tcp',
          port,
          target: i ? port : 22,
        }))
      : [],
    nodeAddress: '203.0.113.2',
    sharedIpv4: nat ? '203.0.113.2' : null,
    ssh: { host, port: nat ? 25_603 : null },
    dns: { host, domainId: domain.id, uses: [{ protocol: 'tcp', port: 22 }], locked: false, error: null },
    firewall: { denyIn: false, denyOut: false, blockMail: true, rules: [] },
    limits: { backups: 3, forwards: 5, images: null, mail: true, assistant: true },
    backup: { every: 'day', keep: 7, poolId: null },
    createdAt: ago(60 * 24 * 20),
    ...more,
  }
}
const vms: Vm[] = [vm(1, 'Website', false, images[0]!), vm(2, 'Build runner', true, images[1]!)]
const one = (c: { p: Record<string, string> }) => find(vms, c.p.vmId!)

get('/vms', (c) => {
  const [search, node] = [(c.q.get('search') ?? '').toLowerCase(), c.q.get('nodeId')]
  return vms.filter(
    (v) =>
      (!node || v.node.id === node) &&
      [v.name, v.owner.username, v.host ?? '', ...v.addresses].some((x) => x.toLowerCase().includes(search)),
  )
})
get('/vms/images', () => images)
get('/vms/{vmId}', one)
get('/vms/{vmId}/log', () => ({ log: 'Debian GNU/Linux 13 website ttyS0\n\nwebsite login: ' }))
get('/vms/{vmId}/metrics', (c) => {
  const v = one(c)
  return Array.from({ length: 60 }, (_, i) => ({
    at: ago(60 - i),
    cpu: 14 + wave(i, 17) * 9,
    mem: v.memory * (0.42 + wave(i, 41) * 0.04),
    disk: 6.2 * GB,
    netRx: 32_000 + wave(i, 13) * 20_000,
    netTx: 81_000 + wave(i, 9) * 40_000,
  }))
})
get('/vms/{vmId}/cloud', (c) => ({
  username: one(c).username ?? 'debian',
  password: false,
  sshKeys: [],
  packages: [],
  commands: [],
  upgrade: true,
  custom: '',
}))
const passwords = new Map<string, string>()
get('/vms/{vmId}/credentials', (c) => ({
  username: one(c).login!.username,
  password: passwords.get(one(c).id) ?? 'demo-Kx7mPq4RtW9z',
}))
on('PUT /vms/{vmId}/login', (c) => {
  const v = one(c)
  if (c.b.password) passwords.set(v.id, c.b.password)
  v.username = c.b.username ?? v.username
  v.login = { username: v.username!, password: 'shown', pending: v.state === 'running' }
})
get('/vms/{vmId}/backups', (c) => ({
  items:
    one(c).number === 1
      ? [
          {
            id: id(),
            name: '',
            status: 'ready',
            automatic: true,
            size: 2.1 * GB,
            error: null,
            place: `${b.name} · Backups`,
            elsewhere: true,
            createdAt: ago(300),
          },
        ]
      : [],
  pools: [{ id: pools[1]!.id, name: `${b.name} · Backups`, elsewhere: true }],
  limit: 3,
}))
get('/vms/{vmId}/targets', () => [])
on('POST /vms/{vmId}/power', (c) => {
  const v = one(c)
  v.state = c.b.action === 'stop' || c.b.action === 'kill' ? 'offline' : 'running'
  if (v.login && c.b.action !== 'reset') v.login.pending = false
})
on('PATCH /vms/{vmId}', (c) => void Object.assign(one(c), c.b))
on('POST /vms/{vmId}/suspend', (c) => {
  const v = one(c)
  v.suspended = c.b.suspended
  v.suspendReason = c.b.reason || null
  if (v.suspended) v.state = 'offline'
})
on('PATCH /vms/{vmId}/disks/{diskId}', () => {
  throw unavailable()
})
on('PUT /vms/{vmId}/firewall', (c) => {
  one(c).firewall = c.b
})
on('PUT /vms/{vmId}/backup-plan', (c) => {
  one(c).backup = c.b
})
on('POST /vms/{vmId}/forwards', (c) => {
  const f = {
    id: id(),
    protocol: c.b.protocol,
    port: c.b.port ?? 25_630 + one(c).forwards.length,
    target: c.b.target,
  }
  one(c).forwards.push(f)
  return { id: f.id, port: f.port }
})
on('DELETE /vms/{vmId}/forwards/{forwardId}', (c) => drop(one(c).forwards, c.p.forwardId!))
for (const r of ['POST /vms', 'DELETE /vms/{vmId}', 'POST /vms/{vmId}/backups', 'POST /vms/{vmId}/reinstall'])
  on(r, () => {
    throw unavailable()
  })

const host = (n: (typeof nodes)[number], i: number) => ({
  nodeId: n.id,
  name: n.name,
  online: true,
  supported: true,
  enabled: i < 2,
  emulation: false,
  report: {
    arch: 'x86_64',
    kvm: true,
    hardware: true,
    compatible: true,
    ready: i < 2,
    installable: true,
    packages: 'qemu-system-x86 qemu-utils ovmf',
    firewall: true,
    qemu: '10.0.2',
    mounts: [],
    disks: [{ path: '/dev/sdb', size: 4000 * GB, model: 'WDC' }],
    spaces: [],
    drives: [
      { path: '/dev/sda', size: 1000 * GB, model: 'Samsung', use: 'system', groups: [] },
      { path: '/dev/sdb', size: 4000 * GB, model: 'WDC', use: 'empty', groups: [] },
    ],
    addresses: [],
  },
  problems: [],
  roles: (i ? ['images', 'backups'] : ['compute', 'images']) as ('compute' | 'images' | 'backups')[],
  talkIp: i < 2 ? `10.0.0.${i + 1}` : null,
  talkPort: 8444,
  publicAddress: i ? '198.51.100.2' : '203.0.113.2',
  clusterId: i < 2 ? cluster : null,
  over: { cpu: 300, memory: 0, disk: 50 },
  naming:
    i === 0
      ? {
          domainId: domain.id,
          pattern: 'ssh-{n}.{node}',
          uses: [{ protocol: 'tcp' as const, port: 22 }],
          locked: false,
        }
      : null,
  onlyTunnel: i === 1,
  tunnels: true,
  tunnel: i === 1 ? { gateway: a.name } : null,
  vms: i === 0 ? vms.length : 0,
  room: {
    cpu: { total: 32, max: 128, used: i ? 0 : 4 },
    memory: { total: 128 * GB, max: 128 * GB, used: (i ? 30 : 58) * GB, games: 30 * GB },
  },
})
const way = (from: string, to: string) => ({ from, to, ok: true, latency: 0.4, speed: 9.2e9, error: null })
get('/admin/vm', () => ({
  hosts: [a, b, far].map(host),
  pools,
  networks: nets,
  tunnels: [
    {
      id: tunnel,
      nodeId: a.id,
      number: 1,
      name: 'Root server',
      publicKey: 'ZGVtbyBrZXksIG5vdCBhIHJlYWwgb25lISEhISEhISE=',
      listenPort: 51820,
      addresses: [],
      mtu: 1420,
      peerPublicKey: '',
      endpoint: 'vpn.example.com:51820',
      allowedIps: ['0.0.0.0/0'],
      keepalive: 25,
      gatewayNodeId: null,
    },
  ],
  clusters: [
    { id: cluster, name: 'Frankfurt', checkedAt: ago(12), links: [way(a.id, b.id), way(b.id, a.id)] },
  ],
  images,
  domains: [domain],
}))
get('/admin/vm/catalogue', () =>
  images.map(({ name, os, username, minDisk, url }) => ({ name, os, username, minDisk, url })),
)
