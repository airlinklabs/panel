import { msg, t } from '../lib/i18n.ts'

/** A place that the search knows besides the pages: a setting or a button on a page. */
export interface Place {
  /** `~` is the server, website or machine that is open. */
  to: string
  /** Exactly the text on the page, so that it can be pointed out there. */
  label: string
  /** Other words for it, in every language that people may type. */
  words?: string
  /** The right it needs besides the one for its page. `owner` is the owner, where people create servers themselves. */
  need?: string
  on?: 'server' | 'site' | 'vm'
  /** Only for Minecraft servers. */
  minecraft?: boolean
}
const S = '/admin/settings'
const p = (to: string, label: string, words = '', more: Partial<Place> = {}): Place => ({
  to,
  label,
  words,
  ...more,
})
/** Other words for whole pages. */
export const pageWords: Record<string, string> = {
  '/admin/analytics': 'statistics numbers charts usage statistik zahlen auslastung',
  '/admin/alerts': 'warnings monitoring warnungen ueberwachung',
  '/admin/servers': 'list hosting liste',
  '/admin/websites': 'homepage web hosting wordpress php react webseite',
  '/admin/vms': 'vm kvm qemu vps',
  '/admin/nodes': 'machine host daemon wings location maschine rechner standort',
  '/admin/images': 'egg docker image game pterodactyl import spiel',
  '/admin/templates': 'preset vorlage',
  '/admin/virtualization': 'virtualization vm kvm qemu proxmox cluster virtualisierung',
  '/admin/virtualization/networks': 'ip ipv4 ipv6 wireguard vpn tunnel network internet netzwerk',
  '/admin/virtualization/images': 'iso os debian ubuntu cloud abbild betriebssystem',
  '/admin/virtualization/storage': 'disk pool lvm festplatte speicher',
  '/admin/security': 'login password registration 2fa oauth anmeldung passwort sicherheit',
  '/admin/settings/look': 'design logo color theme branding aussehen farbe',
  '/admin/settings/servers': 'self service minecraft limits',
  '/admin/settings/assistant': 'ai ki model key openai chat crash modell schlüssel absturz',
  '/admin/settings/mail': 'smtp discord push benachrichtigung',
  '/admin/backup-targets': 's3 sftp storage sicherung speicher ziel',
  '/admin/database-hosts': 'mysql mariadb postgres redis datenbank',
  '/admin/domains': 'dns cloudflare subdomain',
  '/admin/mounts': 'shared folder geteilter ordner',
  '/admin/users': 'accounts people members customers konten personen kunden mitglieder',
  '/admin/roles': 'permissions rights groups rechte berechtigungen gruppen',
  '/admin/tickets': 'support help hilfe',
  '/admin/announcements': 'news message banner nachricht hinweis',
  '/admin/radar': 'malware virus scan miner antivirus',
  '/admin/jobs': 'queue jobs warteschlange',
  '/admin/audit': 'audit activity history who changed log verlauf protokoll',
  '/admin/webhooks': 'discord events ereignisse',
  '/admin/extensions': 'plugins themes store addons erweiterungen',
  '/admin/settings': 'config options konfiguration optionen',
  '/admin/system': 'update version upgrade sicherung aktualisieren',
  '/admin/migrations': 'import pterodactyl pelican move umzug',
  '/account': 'user me picture konto',
  '/account/security': 'password 2fa passkey login passwort anmeldung',
  '/account/keys': 'token api mcp',
  '/account/ssh': 'sftp key schluessel',
  '/account/notifications': 'discord mail push telegram benachrichtigung',
  '~/files': 'upload folder editor sftp hochladen ordner',
  '~/backups': 'restore snapshot sicherung wiederherstellen',
  '~/databases': 'mysql postgres sql',
  '~/automations': 'schedule cron tasks timer zeitplan aufgaben',
  '~/players': 'whitelist ban op kick inventory spieler',
  '~/content': 'mods plugins modrinth curseforge',
  '~/worlds': 'map seed gamerules karte',
  '~/config': 'server properties motd icon datapack resource pack',
  '~/software': 'version paper fabric forge velocity',
  '~/performance': 'tps lag flags',
  '~/startup': 'java variables docker command version startbefehl',
  '~/network': 'ports firewall subdomain allocation ip',
  '~/domains': 'https dns subdomain certificate zertifikat',
  '~/users': 'subuser invite share access einladen teilen zugriff',
  '~/activity': 'history log verlauf',
  '~/settings': 'config rename options umbenennen',
  '~/log': 'console errors konsole fehler',
  '~/system': 'iso cloud-init reinstall',
}
export const places: Place[] = [
  p(S, msg('Name of the panel'), 'title brand rename company titel marke umbenennen firma'),
  p(S, msg('Language'), 'locale german english translation sprache deutsch englisch'),
  p(S, msg('Time zone'), 'clock hour utc uhrzeit'),
  p(S, msg('Support tickets'), 'help enable disable hilfe'),
  p(`${S}/look`, msg('Appearance'), 'design look style theme branding aussehen'),
  p(`${S}/look`, msg('Logo'), 'icon picture brand bild'),
  p(`${S}/look`, msg('Favicon'), 'icon browser tab picture brand symbol bild'),
  p(`${S}/look`, msg('Color'), 'accent colour design akzent farbe'),
  p(`${S}/look`, msg('Background of the login page'), 'wallpaper image sign in bild anmeldeseite'),
  p(`${S}/look`, msg('Show a footer about Airlink'), 'powered by credits copyright fusszeile hinweis'),
  p(`${S}/look`, msg('Theme'), 'design css skin dark light dunkel hell'),
  p('/admin/security', msg('New accounts'), 'users registration konten'),
  p(
    '/admin/security',
    msg('Everyone can create an account'),
    'register registration sign up signup registrieren registrierung',
  ),
  p('/admin/security', msg('Email addresses must be confirmed'), 'verify verification bestaetigen'),
  p('/admin/security', msg('Two-step login is required for'), '2fa two factor force zwei faktor pflicht'),
  p('/admin/security', msg('Stay signed in for days'), 'session logout timeout sitzung abmelden'),
  p(
    '/admin/security',
    msg('Wrong passwords before a pause'),
    'lock brute force attempts limit sperre versuche',
  ),
  p('/admin/security', msg('Protection against bots'), 'captcha turnstile hcaptcha recaptcha spam'),
  p('/admin/security', msg('Login services'), 'discord google github oauth sso oidc sign in anmelden'),
  p(`${S}/servers`, msg('People can create servers themselves'), 'limits quota self service own free selbst'),
  p(`${S}/servers`, msg('Console logs can be shared with a link'), 'log paste mclogs teilen'),
  p(`${S}/servers`, msg('Keep deleted servers for hours'), 'trash restore delete papierkorb'),
  p(`${S}/servers`, msg('Keep deleted files for hours'), 'trash recycle bin papierkorb'),
  p(`${S}/servers`, msg('Older versions of each file'), 'history file verlauf'),
  p(`${S}/mail`, msg('Email'), 'smtp mail sender'),
  p(`${S}/mail`, msg('SMTP server'), 'mail host sender e-mail'),
  p(`${S}/mail`, msg('Sender'), 'from address mail absender'),
  p(`${S}/mail`, msg('Notifications'), 'discord telegram push webhook'),
  p(`${S}/servers`, 'Minecraft', 'tools players plugins worlds werkzeuge'),
  p(`${S}/servers`, msg('CurseForge API key'), 'mods modpacks key schluessel'),
  p('/admin/security', msg('Rate limits'), 'requests per minute 429 too many api anfragen'),
  p('/admin/radar', msg('Scanner'), 'radar malware virus miner'),
  p('/admin/radar', msg('Scan every night'), 'radar malware virus automatic nachts'),
  p('/admin/radar', 'VirusTotal', 'virus api key malware'),
  p(S, msg('Status page'), 'uptime public online oeffentlich'),
  p('/admin/system', msg('Updates'), 'version upgrade new aktualisieren neu'),
  p('/admin/system', msg('Install updates by itself'), 'auto update automatic channel automatisch'),
  p(S, msg('Address'), 'domain url https certificate ssl zertifikat'),
  p('/admin/system', msg('Backups of the panel'), 'restore database sicherung'),
  p('/admin/system', msg('Automatic backups of the panel'), 'schedule daily sicherung taeglich'),
  p(S, msg('Keep history'), 'log cleanup retention verlauf aufraeumen'),
  p('/admin/servers/new', msg('New server'), 'create add server erstellen anlegen', {
    need: 'admin.servers.create',
  }),
  p('/admin/websites/new', msg('New website'), 'create add erstellen anlegen webseite', {
    need: 'admin.servers.create',
  }),
  p('/admin/vms/new', msg('Create machine'), 'new vm virtual kvm vps erstellen neue', {
    need: 'admin.vms.manage',
  }),
  p('/admin/users', msg('Create user'), 'new add account person konto neu', { need: 'admin.users.manage' }),
  p('/admin/nodes', msg('Locations'), 'region country standort land'),
  p('/admin/alerts', msg('Rules'), 'alert warnings limit regeln warnungen'),
  p('/admin/virtualization/storage', msg('Storage'), 'disk pool lvm festplatte speicher'),
  p(
    '/admin/virtualization/networks',
    msg('Internet connection'),
    'tunnel wireguard public address oeffentlich',
  ),
  p('/admin/virtualization/networks', msg('Addresses for machines'), 'ip ipv4 ipv6 network netzwerk'),
  p('/admin/virtualization/networks', 'WireGuard', 'vpn tunnel'),
  p('/admin/virtualization', msg('Clusters'), 'nodes group talk migrate gruppe'),
  p('/account', msg('Change picture'), 'avatar profile photo profilbild foto'),
  p('/account', msg('Username'), 'login rename umbenennen'),
  p('/account', msg('Email'), 'mail address'),
  p('/account', msg('Language'), 'german english sprache deutsch'),
  p('/account', msg('Time zone'), 'clock uhrzeit'),
  p('/account', msg('Appearance'), 'dark light mode theme density dunkel hell dichte'),
  p('/account', msg('Blur addresses and emails until I point at them'), 'stream hide privacy verstecken'),
  p('/account', msg('Your data'), 'export gdpr download dsgvo'),
  p('/account', msg('Delete account'), 'remove close entfernen'),
  p('/account/security', msg('Password'), 'change login passwort aendern'),
  p('/account/security', msg('Passkeys'), 'fingerprint yubikey webauthn'),
  p('/account/security', msg('Authenticator app'), '2fa two factor totp zwei faktor'),
  p('/account/security', msg('Connected accounts'), 'discord google github link verbinden'),
  p('/account/security', msg('Devices'), 'sessions sign out browser sitzungen abmelden'),
  p('~/settings', msg('Name'), 'rename title umbenennen', { on: 'server', need: 'server.settings.update' }),
  p('~/settings', msg('SFTP'), 'ftp upload filezilla password passwort', {
    on: 'server',
    need: 'server.files.sftp',
  }),
  p('~/settings', 'Git', 'github deploy repository', { on: 'server', need: 'server.git.read' }),
  p('~/settings', msg('After a crash'), 'restart automatic absturz neustart', {
    on: 'server',
    need: 'server.settings.update',
  }),
  p(`${S}/assistant`, msg('Models'), 'ai ki openai api key llm chat assistant assistent modell schluessel'),
  p(`${S}/assistant`, msg('What it may do'), 'ai ki assistant repair crash limit assistent reparatur'),
  p('~/settings', msg('Sleep when empty'), 'hibernate idle stop schlafen leer', {
    on: 'server',
    minecraft: true,
    need: 'server.settings.update',
  }),
  p('~/settings', msg('Reinstall'), 'reset wipe install neu zuruecksetzen', {
    on: 'server',
    need: 'server.settings.reinstall',
  }),
  p('~/settings', msg('Give it to someone else'), 'owner transfer besitzer uebertragen', {
    on: 'server',
    need: 'owner',
  }),
  p('~/settings', msg('Delete server'), 'remove entfernen', { on: 'server', need: 'owner' }),
  p('~/startup', msg('Start command'), 'java flags jvm', { on: 'server' }),
  p('~/network', msg('Ports'), 'allocation port', { on: 'server' }),
  p('~/network', msg('Firewall'), 'block ip sperren', { on: 'server' }),
  p('~/settings', msg('Kind of website'), 'type php static node react wordpress typ', {
    on: 'site',
    need: 'server.startup.update',
  }),
  p('~/settings', msg('Environment variables'), 'env secrets key umgebung', {
    on: 'site',
    need: 'server.startup.update',
  }),
  p('~/settings', msg('Build command'), 'npm build bauen', { on: 'site', need: 'server.startup.update' }),
  p('~/settings', 'Git', 'github deploy repository', { on: 'site', need: 'server.git.read' }),
  p('~/settings', msg('SFTP'), 'ftp upload filezilla', { on: 'site', need: 'server.files.sftp' }),
  p('~', msg('Publish now'), 'deploy build online veroeffentlichen', {
    on: 'site',
    need: 'server.startup.update',
  }),
  p('~/domains', msg('Add domain'), 'dns https subdomain', { on: 'site', need: 'server.network.manage' }),
  p('~/settings', msg('Delete website'), 'remove entfernen', { on: 'site', need: 'owner' }),
  p('~', msg('Access'), 'ip password username ssh login passwort benutzer zugang', { on: 'vm' }),
  p('~/network', msg('Addresses'), 'ip ipv4 ipv6', { on: 'vm' }),
  p('~/network', msg('Open ports'), 'forward nat port weiterleitung', { on: 'vm' }),
  p('~/network', msg('Firewall'), 'block sperren', { on: 'vm' }),
  p('~/system', msg('Installation disk'), 'iso boot cd', { on: 'vm' }),
  p('~/system', 'cloud-init', 'password ssh key user passwort benutzer', { on: 'vm' }),
  p('~/system', msg('Install again'), 'reinstall reset neu', { on: 'vm' }),
  p('~/backups', msg('Automatic backups'), 'schedule plan sicherung', { on: 'vm' }),
]

const plain = (s: string) =>
  s
    .toLowerCase()
    .replace(/ß/g, 'ss')
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
const split = (s: string) =>
  plain(s)
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean)
/** Words that say nothing about what somebody is looking for. */
const filler = new Set(
  split(
    'a an the of for to in on my is how do i where can change edit set setting settings der die das des den dem ein eine von fuer zu im in am mein meine wie wo kann ich aendern bearbeiten einstellen einstellung einstellungen',
  ),
)
/** Whether two words differ by at most `max` typed letters. Swapped neighbours count once. */
export function close(a: string, b: string, max: number) {
  if (Math.abs(a.length - b.length) > max) return false
  let [before, row] = [[] as number[], Array.from({ length: b.length + 1 }, (_, i) => i)]
  for (let i = 1; i <= a.length; i++) {
    const next = [i]
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1]
      next[j] = Math.min(row[j]! + 1, next[j - 1]! + 1, row[j - 1]! + (same ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1])
        next[j] = Math.min(next[j]!, before[j - 2]! + 1)
    }
    before = row
    row = next
  }
  return row[b.length]! <= max
}
/** How well a thing fits what was typed. 0 is not at all. Every word has to fit somewhere. */
export function score(query: string, label: string, words = '', around = '') {
  const typed = split(query)
  const useful = typed.filter((x) => !filler.has(x))
  const all = useful.length ? useful : typed
  if (!all.length) return 0
  const [names, more, near] = [split(label), split(words), split(around)]
  let [sum, best] = [0, 0]
  for (const q of all) {
    const typo = q.length > 7 ? 2 : q.length > 3 ? 1 : 0
    const n = names.includes(q)
      ? 10
      : names.some((x) => x.startsWith(q))
        ? 8
        : more.includes(q)
          ? 7
          : more.some((x) => x.startsWith(q))
            ? 6
            : q.length > 2 && names.some((x) => x.includes(q))
              ? 5
              : near.some((x) => x.startsWith(q))
                ? 2
                : typo && names.some((x) => close(q, x, typo))
                  ? 4
                  : typo && more.some((x) => close(q, x, typo))
                    ? 3
                    : 0
    if (!n) return 0
    sum += n
    best = Math.max(best, n)
  }
  if (best < 3) return 0
  const [a, b] = [all.join(' '), names.filter((x) => !filler.has(x)).join(' ')]
  return sum / all.length + (a === b ? 4 : b.startsWith(a) ? 2 : 0)
}
/** English names work in every language. */
export const both = (label: string) => (t(label) === label ? label : `${t(label)} ${label}`)

/** Shows where a setting is on the page that just opened. */
export function pointOut(text: string) {
  const until = Date.now() + 5000
  const look = () => {
    const all = [
      ...document.querySelectorAll<HTMLElement>(
        'main :is(h2, h3, label, legend, dt, button, a, span[id], [aria-label])',
      ),
    ].filter((x) => x.offsetParent)
    const said = (x: HTMLElement) => x.textContent?.trim() ?? ''
    const el =
      all.find((x) => said(x) === text) ??
      all.find((x) => x.getAttribute('aria-label') === text) ??
      // A label with an explanation or "(optional)" after it.
      all.find((x) => x.tagName === 'LABEL' && said(x).startsWith(text))
    if (!el) {
      if (Date.now() < until) setTimeout(look, 100)
      return
    }
    const box =
      el.closest<HTMLElement>(/^H[23]$/.test(el.tagName) ? '.panel' : 'button, a') ?? el.parentElement ?? el
    box.scrollIntoView({ block: box.offsetHeight > innerHeight * 0.7 ? 'start' : 'center' })
    box.dataset.found = ''
    setTimeout(() => delete box.dataset.found, 2500)
  }
  setTimeout(look, 50)
}
