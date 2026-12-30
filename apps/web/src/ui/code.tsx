import { autocompletion, type CompletionContext, completeAnyWord } from '@codemirror/autocomplete'
import { indentWithTab } from '@codemirror/commands'
import { HighlightStyle, indentUnit, StreamLanguage, syntaxHighlighting } from '@codemirror/language'
import { type Diagnostic, linter, lintGutter } from '@codemirror/lint'
import { search } from '@codemirror/search'
import { Compartment, EditorState, type Extension, Prec, RangeSetBuilder } from '@codemirror/state'
import {
  Decoration,
  type DecorationSet,
  EditorView,
  keymap,
  ViewPlugin,
  type ViewUpdate,
} from '@codemirror/view'
import { tags as T } from '@lezer/highlight'
import { basicSetup } from 'codemirror'
import { useEffect, useRef } from 'react'
import { t } from '../lib/i18n.ts'
import { type Span, spans } from '../lib/motd.ts'
import { clsx } from './core.tsx'

export const theme = EditorView.theme({
  '&': { height: '100%', fontSize: '13px', backgroundColor: 'var(--term)' },
  '.cm-scroller': { fontFamily: 'var(--font-mono)', lineHeight: '1.55' },
  '.cm-gutters': { backgroundColor: 'var(--term)', color: 'var(--dim)', border: 'none' },
  '.cm-activeLine, .cm-activeLineGutter': {
    backgroundColor: 'color-mix(in oklab, var(--raise) 60%, transparent)',
  },
  '.cm-content': { caretColor: 'var(--ink)' },
  '.cm-cursor': { borderLeftColor: 'var(--ink)' },
  '&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection': {
    backgroundColor: 'color-mix(in oklab, var(--info) 35%, transparent) !important',
  },
  '&.cm-focused': { outline: 'none' },
  '.cm-panels': { backgroundColor: 'var(--panel)', color: 'var(--ink)', borderColor: 'var(--line)' },
  '.cm-textfield': {
    backgroundColor: 'var(--bg)',
    border: '1px solid var(--ctl)',
    borderRadius: '4px',
    fontSize: '13px',
  },
  '.cm-button': {
    backgroundImage: 'none',
    backgroundColor: 'var(--raise)',
    border: '1px solid var(--line)',
    borderRadius: '6px',
    color: 'var(--ink)',
  },
  '.cm-panels-top': { borderBottom: '1px solid var(--line)' },
  '.cm-panel.cm-search': {
    padding: '8px 40px 8px 12px',
    fontFamily: 'var(--font-sans)',
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: '6px',
    '& br': { flexBasis: '100%', height: '0', content: '""' },
    '& input, & button, & label': { margin: '0', fontSize: '13px' },
    '& .cm-textfield': {
      width: '16rem',
      maxWidth: '100%',
      minHeight: '30px',
      padding: '0 10px',
      borderRadius: '6px',
    },
    '& .cm-button': { minHeight: '30px', padding: '0 12px' },
    '& .cm-button:hover': { backgroundColor: 'var(--bg)' },
    '& label': {
      display: 'inline-flex',
      alignItems: 'center',
      gap: '6px',
      paddingInline: '4px',
      color: 'var(--dim)',
    },
    '& input[type=checkbox]': { width: '15px', height: '15px', accentColor: 'var(--ink)' },
    '& [name=close]': {
      position: 'absolute',
      top: '8px',
      insetInlineEnd: '8px',
      width: '30px',
      height: '30px',
      fontSize: '20px',
      color: 'var(--dim)',
    },
  },
  '.cm-searchMatch-selected': { backgroundColor: 'color-mix(in oklab, var(--warn) 75%, transparent)' },
  '.cm-tooltip': {
    backgroundColor: 'var(--panel)',
    border: '1px solid var(--line)',
    borderRadius: '6px',
    color: 'var(--ink)',
  },
  '.cm-tooltip-autocomplete ul li[aria-selected]': { backgroundColor: 'var(--raise)', color: 'var(--ink)' },
  '.cm-searchMatch': { backgroundColor: 'color-mix(in oklab, var(--warn) 35%, transparent)' },
  '.cm-foldPlaceholder': { backgroundColor: 'var(--raise)', border: 'none', color: 'var(--dim)' },
  '.cm-changedLine': { backgroundColor: 'color-mix(in oklab, var(--info) 12%, transparent) !important' },
  '.cm-changedText': { background: 'color-mix(in oklab, var(--info) 30%, transparent) !important' },
})
export const colors = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [T.comment, T.meta], color: 'var(--dim)', fontStyle: 'italic' },
    { tag: [T.keyword, T.bool, T.null, T.atom, T.modifier], color: 'light-dark(#8b3ab0, #d59bf0)' },
    { tag: [T.string, T.special(T.string)], color: 'light-dark(#1b7a41, #83dba2)' },
    { tag: [T.number, T.unit], color: 'light-dark(#855500, #f0c475)' },
    {
      tag: [
        T.propertyName,
        T.definition(T.propertyName),
        T.attributeName,
        T.labelName,
        T.definition(T.variableName),
      ],
      color: 'light-dark(#1c62c0, #a1caff)',
    },
    {
      tag: [T.typeName, T.className, T.tagName, T.function(T.variableName), T.heading],
      color: 'light-dark(#0a7078, #86dade)',
    },
    { tag: T.invalid, color: 'var(--bad)' },
    { tag: T.link, textDecoration: 'underline' },
    { tag: T.heading, fontWeight: '600' },
  ]),
)
const legacy = async (load: Promise<Record<string, any>>, name: string) =>
  StreamLanguage.define((await load)[name])
export const modes: [RegExp, () => Promise<Extension>][] = [
  [/\.(json5?|mcmeta|lang)$/i, async () => (await import('@codemirror/lang-json')).json()],
  [/\.ya?ml$/i, async () => (await import('@codemirror/lang-yaml')).yaml()],
  [
    /\.(properties|conf|cfg|ini|env|service)$|^\.env/i,
    () => legacy(import('@codemirror/legacy-modes/mode/properties'), 'properties'),
  ],
  [/\.toml$/i, () => legacy(import('@codemirror/legacy-modes/mode/toml'), 'toml')],
  [
    /\.(m?[jt]sx?|cjs|sk)$/i,
    async () => (await import('@codemirror/lang-javascript')).javascript({ typescript: true, jsx: true }),
  ],
  [/\.(java|kts?|groovy|gradle)$/i, async () => (await import('@codemirror/lang-java')).java()],
  [/\.py$/i, async () => (await import('@codemirror/lang-python')).python()],
  [/\.(sh|bash|command)$/i, () => legacy(import('@codemirror/legacy-modes/mode/shell'), 'shell')],
  [/\.(ps1|bat|cmd)$/i, () => legacy(import('@codemirror/legacy-modes/mode/powershell'), 'powerShell')],
  [/\.lua$/i, () => legacy(import('@codemirror/legacy-modes/mode/lua'), 'lua')],
  [/\.(html?|vue|svelte|php)$/i, async () => (await import('@codemirror/lang-html')).html()],
  [/\.(css|scss|less)$/i, async () => (await import('@codemirror/lang-css')).css()],
  [/\.(xml|svg|xsd)$/i, async () => (await import('@codemirror/lang-xml')).xml()],
  [/\.(md|markdown)$/i, async () => (await import('@codemirror/lang-markdown')).markdown()],
  [/\.sql$/i, async () => (await import('@codemirror/lang-sql')).sql()],
  [/^Dockerfile/i, () => legacy(import('@codemirror/legacy-modes/mode/dockerfile'), 'dockerFile')],
  [/nginx.*\.conf$/i, () => legacy(import('@codemirror/legacy-modes/mode/nginx'), 'nginx')],
]
/** Finds mistakes before the game does. */
async function check(name: string, text: string): Promise<Diagnostic[]> {
  const spot = (from: number, to: number, message: string): Diagnostic => ({
    from: Math.min(from, text.length),
    to: Math.min(Math.max(from, to), text.length),
    severity: 'error',
    message,
  })
  if (!text.trim()) return []
  if (/\.(json|mcmeta)$/i.test(name)) {
    try {
      JSON.parse(text)
      return []
    } catch (e) {
      const m = String((e as Error).message)
      const p = /position (\d+)/.exec(m)
      return [spot(p ? Number(p[1]) : text.length, (p ? Number(p[1]) : text.length) + 1, m)]
    }
  }
  if (/\.ya?ml$/i.test(name)) {
    const { parseAllDocuments } = await import('yaml')
    const d = parseAllDocuments(text, { logLevel: 'silent' })
    return (Array.isArray(d) ? d : []).flatMap((x: any) => [
      ...x.errors.map((e: any) => spot(e.pos[0], e.pos[1], e.message.split('\n')[0])),
      ...x.warnings.map((e: any) => ({
        ...spot(e.pos[0], e.pos[1], e.message.split('\n')[0]),
        severity: 'warning' as const,
      })),
    ])
  }
  if (/\.toml$/i.test(name)) {
    const { parse } = await import('smol-toml')
    try {
      parse(text)
      return []
    } catch (e: any) {
      const lines = text.split('\n')
      const at = lines.slice(0, (e.line ?? 1) - 1).reduce((n, l) => n + l.length + 1, 0) + (e.column ?? 1) - 1
      return [spot(at, at + 1, String(e.message).split('\n')[0]!)]
    }
  }
  if (/\.properties$/i.test(name)) {
    const seen = new Map<string, number>()
    let at = 0
    const out: Diagnostic[] = []
    let cont = false
    for (const l of text.split('\n')) {
      const s = l.trim()
      if (s && !cont && !/^[#!]/.test(s)) {
        const k = /^([^=:]+?)\s*[=:]/.exec(s)?.[1]
        if (!k) out.push(spot(at, at + l.length, t('This line has no “=”.')))
        else if (seen.has(k))
          out.push({
            ...spot(
              at,
              at + l.length,
              t('“{key}” is also set in line {line}. The last one counts.', { key: k, line: seen.get(k)! }),
            ),
            severity: 'warning',
          })
        else seen.set(k, text.slice(0, at).split('\n').length)
      }
      cont = /(^|[^\\])\\$/.test(l)
      at += l.length + 1
    }
    return out
  }
  return []
}
/** Shows Minecraft colors as the game does. */
const css = (x: Span) => {
  const light = x.color
    ? [1, 3, 5].reduce(
        (n, i, k) => n + Number.parseInt(x.color!.slice(i, i + 2), 16) * [0.299, 0.587, 0.114][k]!,
        0,
      )
    : 128
  return [
    x.color && `color:${x.color}`,
    // Colors that would vanish on the background get one of their own.
    x.color && (light >= 45 || x.to - x.from === 1) && 'background:light-dark(#2b2b2b,transparent)',
    light < 45 && x.to - x.from > 1 && 'background:light-dark(transparent,#b5b5b5)',
    x.bold && 'font-weight:700',
    x.italic && 'font-style:italic',
    (x.underline || x.strike) &&
      `text-decoration:${[x.underline && 'underline', x.strike && 'line-through'].filter(Boolean).join(' ')}`,
    x.code && 'opacity:.6',
  ]
    .filter(Boolean)
    .join(';')
}
const paint = (view: EditorView): DecorationSet => {
  const b = new RangeSetBuilder<Decoration>()
  for (const { from, to } of view.visibleRanges)
    for (let at = from; at <= to; ) {
      const line = view.state.doc.lineAt(at)
      for (const x of spans(line.text).sort((p, q) => p.from - q.from))
        b.add(line.from + x.from, line.from + x.to, Decoration.mark({ attributes: { style: css(x) } }))
      at = line.to + 1
    }
  return b.finish()
}
const minecraftColors = Prec.highest(
  ViewPlugin.fromClass(
    class {
      decorations: DecorationSet
      constructor(v: EditorView) {
        this.decorations = paint(v)
      }
      update(u: ViewUpdate) {
        if (u.docChanged || u.viewportChanged) this.decorations = paint(u.view)
      }
    },
    { decorations: (x) => x.decorations },
  ),
)
const words = (c: CompletionContext) =>
  c.matchBefore(/[\w-]{3,}$/) || c.explicit ? completeAnyWord(c) : null
export const setup = (name: string, readOnly: boolean, lang: Compartment, wrap: Compartment): Extension[] => [
  basicSetup,
  theme,
  colors,
  search({ top: true }),
  EditorState.phrases.of({
    Find: t('Find'),
    Replace: t('Replace with'),
    next: t('Next'),
    previous: t('Previous'),
    all: t('Select all'),
    'match case': t('Match case'),
    regexp: t('Pattern (regex)'),
    'by word': t('Whole words'),
    replace: t('Replace'),
    'replace all': t('Replace all'),
    close: t('Close'),
    'current match': t('Current match'),
    'on line': t('on line'),
  }),
  keymap.of([indentWithTab]),
  indentUnit.of('  '),
  lang.of([]),
  wrap.of([]),
  autocompletion({ override: [words] }),
  ...(/\.(json|mcmeta|ya?ml|toml|properties)$/i.test(name)
    ? [lintGutter(), linter((v) => check(name, v.state.doc.toString()), { delay: 500 })]
    : []),
  ...(/\.(ya?ml|properties|toml|json5?|conf|cfg|txt|lang|mcmeta|sk)$/i.test(name) ? [minecraftColors] : []),
  EditorState.readOnly.of(readOnly),
  EditorView.contentAttributes.of({ 'aria-label': name }),
]

/** A small editor for one value. The name chooses the language, for example `install.sh`. */
export function CodeBox({
  value,
  onChange,
  name,
  className,
  readOnly,
}: {
  value: string
  onChange?: (v: string) => void
  name: string
  className?: string
  readOnly?: boolean
}) {
  const box = useRef<HTMLDivElement>(null)
  const view = useRef<EditorView | null>(null)
  const change = useRef(onChange)
  change.current = onChange
  useEffect(() => {
    const [lang, wrap] = [new Compartment(), new Compartment()]
    const v = new EditorView({
      parent: box.current!,
      doc: value,
      extensions: [
        setup(name, !!readOnly, lang, wrap),
        EditorView.updateListener.of((u) => {
          if (u.docChanged) change.current?.(u.state.doc.toString())
        }),
      ],
    })
    view.current = v
    void modes
      .find(([r]) => r.test(name))?.[1]()
      .then((x) => v.dispatch({ effects: lang.reconfigure(x) }))
    return () => {
      view.current = null
      v.destroy()
    }
  }, [name, readOnly])
  useEffect(() => {
    const v = view.current
    if (v && v.state.doc.toString() !== value)
      v.dispatch({ changes: { from: 0, to: v.state.doc.length, insert: value } })
  }, [value])
  return <div ref={box} className={clsx('overflow-hidden rounded-md border', className ?? 'h-80')} />
}
