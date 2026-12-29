import type { ImageSpec } from './image.ts'
import { checkRules, unsupportedRules } from './rules.ts'

export interface ImageIssue {
  level: 'error' | 'warning'
  code: string
  at: string
  detail: string
}
const builtin = new Set([
  'SERVER_MEMORY',
  'SERVER_IP',
  'SERVER_PORT',
  'SERVER_UUID',
  'P_SERVER_UUID',
  'P_SERVER_LOCATION',
  'P_SERVER_ALLOCATION_LIMIT',
  'STARTUP',
  'TZ',
  'HOME',
  'USER',
  'PATH',
  'INTERNAL_IP',
])
const placeholders = (t: string) => [...t.matchAll(/\{\{\s*([^{}\s]+)\s*\}\}/g)].map((m) => m[1]!)

/** Finds what the schema alone cannot: things that are allowed, but will not work. The editor runs it on every change. */
export function lintImage(s: ImageSpec): ImageIssue[] {
  const out: ImageIssue[] = []
  const add = (level: ImageIssue['level'], code: string, at: string, detail = '') =>
    void out.push({ level, code, at, detail })
  const keys = new Set<string>()
  s.variables.forEach((v, i) => {
    const at = `variables.${i}`
    if (keys.has(v.key)) add('error', 'duplicate_variable', `${at}.key`, v.key)
    if (builtin.has(v.key)) add('error', 'reserved_variable', `${at}.key`, v.key)
    keys.add(v.key)
    for (const r of unsupportedRules(v.rules)) add('warning', 'unsupported_rule', `${at}.rules`, r)
    // An empty required value is fine: whoever creates the server has to fill it in.
    if (v.default !== '') {
      const e = checkRules(v.rules, v.default)
      if (e) add('warning', 'default_breaks_rule', `${at}.default`, [e.rule, ...e.args].join(':'))
    }
    if (v.default === '' && v.rules.some((r) => r.name === 'required'))
      add('warning', 'required_without_default', `${at}.default`, v.key)
    if (v.editable && !v.viewable) add('warning', 'editable_but_hidden', `${at}.viewable`, v.key)
  })
  for (const p of placeholders(s.startup))
    if (!keys.has(p) && !builtin.has(p)) add('warning', 'unknown_placeholder', 'startup', p)
  s.configs.forEach((c, i) => {
    if (c.file.startsWith('/') || c.file.split('/').includes('..'))
      add('error', 'path_outside_server', `configs.${i}.file`, c.file)
    c.edits.forEach((e, k) => {
      for (const p of placeholders(typeof e.value === 'string' ? e.value : JSON.stringify(e.value))) {
        const name = /^(?:server\.build\.env|env|server\.environment)\.(.+)$/.exec(p)?.[1]
        if (
          name
            ? !keys.has(name) && !builtin.has(name)
            : !/^(server\.|config\.)/.test(p) && !keys.has(p) && !builtin.has(p)
        )
          add('warning', 'unknown_placeholder', `configs.${i}.edits.${k}.value`, p)
      }
    })
  })
  s.done.forEach((d, i) => {
    if (d.startsWith('regex:'))
      try {
        new RegExp(d.slice(6))
      } catch {
        add('error', 'bad_regex', `done.${i}`, d)
      }
  })
  if (!s.done.length) add('warning', 'no_done_pattern', 'done')
  s.images.forEach((im, i) => {
    if (!/^[a-z0-9]+([._/:@-]+[a-zA-Z0-9]+)*$/.test(im.ref))
      add('error', 'bad_image', `images.${i}.ref`, im.ref)
    else if (!/[:@]/.test(im.ref.split('/').pop()!))
      add('warning', 'image_without_tag', `images.${i}.ref`, im.ref)
  })
  if (s.stop.type === 'signal' && !/^SIG[A-Z0-9]+$/.test(s.stop.value))
    add('error', 'unknown_signal', 'stop.value', s.stop.value)
  if (s.stop.type === 'command' && !s.stop.value) add('error', 'empty_stop', 'stop.value')
  s.ports.forEach((p, i) => {
    if (p.variable && !keys.has(p.variable))
      add('warning', 'unknown_placeholder', `ports.${i}.variable`, p.variable)
  })
  if (s.install && !s.install.script.trim()) add('warning', 'empty_install_script', 'install.script')
  if (s.install?.script.includes('\r')) add('warning', 'windows_line_endings', 'install.script')
  if (!s.install) add('warning', 'no_install_script', 'install')
  return out
}
