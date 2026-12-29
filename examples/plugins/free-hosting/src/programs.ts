/** What a container needs around the game itself. */
const helpers =
  'sh bash dash ash busybox tini dumb-init docker-init env sleep cat tee sed grep awk gawk mawk cut tr head tail date ls find stat uname id mkdir rm cp mv chmod ln test expr coreutils jspawnhelper'.split(
    ' ',
  )
const miner =
  /stratum\d?\+(tcp|ssl|tls)|\b(xmrig|xmr-stak|minerd|cpuminer|nbminer|phoenixminer|lolminer|srbminer|ethminer|cgminer|bfgminer|nanominer|verus-?miner|randomx)\b|--donate-level/i
const base = (p: string) => p.split('/').pop()!
/** `python3.12` and `python3` are the same program. */
const plain = (n: string) => n.toLowerCase().replace(/[\d.]+$/, '')

export interface Process {
  name: string
  exe: string | null
  args: string[]
}
/** Known miners give themselves away by their name or their options. */
export const isMiner = (p: Process) => miner.test([p.exe ?? p.name, ...p.args].join(' '))
/** Programs that the egg starts, taken from its start command and never from what the owner changed. */
export function checker(startup: string, more: string) {
  const words = startup
    .replace(/\{\{.*?\}\}|\$\{.*?\}/g, ' ')
    .split(/[\s;&|()"'`=]+/)
    .filter((w) => w && !w.startsWith('-'))
  const extra = more
    .split(/[\s,]+/)
    .filter(Boolean)
    .map(plain)
  const system = new Set([...helpers, ...words.map(base)].map(plain))
  // Files of the server may only run when the start command names their path. A miner called `java` is no Java.
  const own = new Set(
    words.filter((w) => w.includes('/')).map((w) => w.replace(/^(\.|\/home\/container)\//, '')),
  )
  return (p: Process): { kind: 'miner' | 'program'; name: string } | null => {
    if (!p.exe) return null
    const exe = p.exe.replace(/ \(deleted\)$/, '')
    const name = base(exe)
    if (miner.test([exe, ...p.args].join(' '))) return { kind: 'miner', name }
    if (extra.includes(plain(name))) return null
    const inside = /^\/(home\/container|tmp|memfd:|dev\/shm)/.test(exe)
    const fine = inside ? own.has(exe.replace(/^\/home\/container\//, '')) : system.has(plain(name))
    return fine ? null : { kind: 'program', name }
  }
}
