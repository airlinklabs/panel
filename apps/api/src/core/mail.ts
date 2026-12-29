import { createTransport } from 'nodemailer'
import { config } from './config.ts'
import { t } from './i18n.ts'
import { background, defineTask } from './jobs.ts'
import { getSecret, getSetting } from './settings.ts'

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
export interface Mail {
  to: string
  locale: string
  template: string
  params?: Record<string, string>
  link?: string
}
/** Queues a message. The template's subject, body and button come from the recipient's language. */
export const sendMail = (m: Mail) => background('mail', m)

export function render(m: Mail, name: string) {
  const p = { app: name, ...m.params }
  const subject = t(m.locale, `mail.${m.template}.subject`, p)
  const body = t(m.locale, `mail.${m.template}.body`, p)
  const button = m.link ? t(m.locale, `mail.${m.template}.button`, p) : ''
  const url = m.link ? new URL(m.link, config.url).href : ''
  const text = [body, url && `${button}: ${url}`].filter(Boolean).join('\n\n')
  const html = `<!doctype html><html lang="${m.locale}"><body style="font:16px/1.5 system-ui,sans-serif;color:#1a1a19;max-width:520px;margin:32px auto;padding:0 16px"><p style="font-weight:600">${esc(name)}</p>${body
    .split('\n')
    .map((l) => `<p>${esc(l)}</p>`)
    .join(
      '',
    )}${url ? `<p><a href="${esc(url)}" style="display:inline-block;background:#1a1a19;color:#fff;padding:10px 16px;border-radius:6px;text-decoration:none">${esc(button)}</a></p><p style="color:#61615d;font-size:13px">${esc(url)}</p>` : ''}</body></html>`
  return { subject, text, html }
}
export async function deliver(m: Mail) {
  const s = await getSetting('mail')
  if (!s.enabled || !s.host) return
  const tr = createTransport({
    host: s.host,
    port: s.port,
    secure: s.secure,
    auth: s.username ? { user: s.username, pass: (await getSecret('mail.password')) ?? '' } : undefined,
    connectionTimeout: 10_000,
  })
  const { name } = await getSetting('general')
  await tr.sendMail({
    from: s.from || `${name} <airlink@${config.url.hostname}>`,
    to: m.to,
    ...render(m, name),
  })
}
defineTask('mail', deliver)
