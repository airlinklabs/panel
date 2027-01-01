import { StringDecoder } from 'node:string_decoder'
import { ApiError } from '../core/errors.ts'
import { safeFetch } from '../core/net.ts'

/** Any service that speaks the Chat Completions API of OpenAI: OpenAI, Anthropic, Google, Mistral, OpenRouter, Ollama, vLLM and others. */
export interface Model {
  id: string
  name: string
  url: string
  model: string
  key: string | null
  /** How many tokens fit into one request. */
  context: number
  /** Added to every request, for example `{"reasoning_effort": "low"}`. */
  extra: Record<string, unknown>
}
export interface Call {
  id: string
  name: string
  args: string
  /** Fields that some providers add and want to get back. */
  extra?: Record<string, unknown>
}
export type Message =
  | { role: 'system' | 'user'; content: string }
  | { role: 'assistant'; content: string; calls?: Call[]; reasoning?: string }
  | { role: 'tool'; id: string; content: string }
export interface ToolSpec {
  name: string
  description: string
  parameters: object
}
export interface Answer {
  text: string
  calls: Call[]
  reasoning: string
  tokens: { input: number; output: number }
  /** The answer was longer than the provider allows. */
  cut: boolean
}
export interface Ask {
  messages: Message[]
  tools?: ToolSpec[]
  signal?: AbortSignal
  onText?: (delta: string) => void
}

export const endpoint = (url: string) =>
  `${url.replace(/\/+$/, '').replace(/\/chat\/completions$/, '')}/chat/completions`

/** What a model refused once is left out from then on. */
const learned = new Map<string, Set<'usage' | 'effort' | 'no-effort' | 'reasoning'>>()
const wait = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((ok, no) => {
    const stop = () => {
      clearTimeout(t)
      no(new ApiError(499, 'cancelled'))
    }
    const t = setTimeout(() => {
      signal?.removeEventListener('abort', stop)
      ok()
    }, ms)
    signal?.addEventListener('abort', stop, { once: true })
  })

export function body(m: Model, a: Ask, known: Set<string>) {
  const { reasoning_effort, ...extra } = m.extra
  return {
    model: m.model,
    stream: true,
    ...(known.has('usage') ? {} : { stream_options: { include_usage: true } }),
    messages: a.messages.map((x) =>
      x.role === 'tool'
        ? { role: 'tool', tool_call_id: x.id, content: x.content }
        : x.role === 'assistant'
          ? {
              role: 'assistant',
              content: x.content || null,
              ...(x.reasoning && !known.has('reasoning') ? { reasoning_content: x.reasoning } : {}),
              ...(x.calls?.length
                ? {
                    tool_calls: x.calls.map((c) => ({
                      id: c.id,
                      type: 'function',
                      function: { name: c.name, arguments: c.args },
                      ...c.extra,
                    })),
                  }
                : {}),
            }
          : x,
    ),
    // Claude charges a tenth for what stays the same, but only when it is asked to remember it. Others do that alone.
    ...(/^https:\/\/openrouter\.ai\//.test(m.url) && /claude/i.test(m.model)
      ? { cache_control: { type: 'ephemeral' } }
      : {}),
    ...(a.tools?.length ? { tools: a.tools.map((t) => ({ type: 'function', function: t })) } : {}),
    ...extra,
    ...(reasoning_effort !== undefined && !known.has('no-effort') ? { reasoning_effort } : {}),
    ...(known.has('effort') && !known.has('no-effort') && a.tools?.length
      ? { reasoning_effort: 'none' }
      : {}),
  }
}
/** The part of an error that helps an administrator. Never contains the key, which some services repeat. */
const reason = (text: string, key: string | null) => {
  let s = text
  try {
    const j = JSON.parse(text)
    const e = (Array.isArray(j) ? j[0] : j)?.error ?? j
    s = String(e?.message ?? (typeof e === 'string' ? e : text))
  } catch {
    /* not JSON */
  }
  if (key) s = s.replaceAll(key, '…')
  return s.replace(/\b(sk|key)-[\w-]{8,}/g, '…').slice(0, 400)
}

export async function complete(m: Model, a: Ask): Promise<Answer> {
  const known = learned.get(m.id) ?? new Set()
  learned.set(m.id, known)
  for (let tries = 0; ; tries++) {
    const out = reader(a.onText)
    let r: Awaited<ReturnType<typeof safeFetch>>
    try {
      // An administrator chose this address, and a model on the own network is a common choice.
      r = await safeFetch(endpoint(m.url), {
        method: 'POST',
        allowPrivate: true,
        redirects: 0,
        timeout: 180_000,
        maxBytes: 20_000_000,
        ...(a.signal ? { signal: a.signal } : {}),
        onData: out.push,
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream, application/json',
          ...(m.key ? { authorization: `Bearer ${m.key}` } : {}),
        },
        body: JSON.stringify(body(m, a, known)),
      })
    } catch (e) {
      if (a.signal?.aborted) throw new ApiError(499, 'cancelled')
      if (tries < 2 && !out.started()) {
        await wait(1000 * 2 ** tries, a.signal)
        continue
      }
      throw new ApiError(502, 'assistant_unreachable', { model: m.name, message: (e as Error).message })
    }
    if (r.status >= 200 && r.status < 300) return out.end(m.name)
    const why = reason(r.text(), m.key)
    if (r.status === 400 || r.status === 422) {
      // Services differ in small things. The request is repeated without the part that was refused.
      const fix =
        /stream_options/.test(why) && !known.has('usage')
          ? 'usage'
          : /reasoning_effort/.test(why) && /none|tool/i.test(why) && !known.has('effort')
            ? 'effort'
            : /reasoning_effort|reasoning effort/i.test(why) && !known.has('no-effort')
              ? 'no-effort'
              : /reasoning_content/.test(why) && !/must be passed/.test(why) && !known.has('reasoning')
                ? 'reasoning'
                : null
      if (fix) {
        known.add(fix)
        continue
      }
    }
    if ((r.status === 429 || r.status >= 500) && tries < 3) {
      const after = Number(r.headers['retry-after'])
      await wait(after > 0 ? Math.min(after, 60) * 1000 : 2000 * 2 ** tries, a.signal)
      continue
    }
    throw new ApiError(
      502,
      r.status === 401 || r.status === 403
        ? 'assistant_key_refused'
        : r.status === 429
          ? 'assistant_provider_limit'
          : 'assistant_refused',
      { model: m.name, message: why || `HTTP ${r.status}` },
    )
  }
}

/** Puts an answer together from server-sent events, or from one JSON document when a service does not stream. */
export function reader(onText?: (delta: string) => void) {
  const utf8 = new StringDecoder('utf8')
  let rest = ''
  let any = false
  let plain = ''
  let text = ''
  let reasoning = ''
  let cut = false
  let fault = ''
  const tokens = { input: 0, output: 0 }
  const calls: Call[] = []
  const take = (j: any) => {
    any = true
    if (j.error) fault = String(j.error.message ?? j.error)
    if (j.usage) {
      tokens.input = Number(j.usage.prompt_tokens) || tokens.input
      tokens.output = Number(j.usage.completion_tokens) || tokens.output
    }
    const c = j.choices?.[0]
    if (!c) return
    if (c.finish_reason === 'length') cut = true
    const d = c.delta ?? c.message ?? {}
    const t = typeof d.content === 'string' ? d.content : ''
    if (t) {
      text += t
      onText?.(t)
    }
    const think = d.reasoning_content
    if (typeof think === 'string') reasoning += think
    for (const [n, x] of (d.tool_calls ?? []).entries()) {
      // Google leaves the index out and sends every call in one piece.
      const at =
        typeof x.index === 'number'
          ? x.index
          : x.id && calls.some((y) => y?.id === x.id)
            ? calls.findIndex((y) => y?.id === x.id)
            : x.id || x.function?.name
              ? calls.length
              : Math.max(0, calls.length - 1 + n)
      const { index: _, id, type: _t, function: f, ...extra } = x
      calls[at] ??= { id: '', name: '', args: '' }
      const y = calls[at]!
      if (id) y.id = id
      if (f?.name) y.name ||= f.name
      if (f?.arguments) y.args += typeof f.arguments === 'string' ? f.arguments : JSON.stringify(f.arguments)
      if (Object.keys(extra).length) y.extra = { ...y.extra, ...extra }
    }
  }
  const line = (l: string) => {
    if (!l.startsWith('data:')) return void (plain += l)
    const v = l.slice(5).trim()
    if (!v || v === '[DONE]') return
    try {
      take(JSON.parse(v))
    } catch {
      /* a comment or half a line */
    }
  }
  return {
    started: () => any,
    push: (c: Buffer) => {
      rest += utf8.write(c)
      let i = rest.indexOf('\n')
      while (i >= 0) {
        line(rest.slice(0, i).replace(/\r$/, ''))
        rest = rest.slice(i + 1)
        i = rest.indexOf('\n')
      }
    },
    end(model: string): Answer {
      line(rest + utf8.end())
      if (!any && plain)
        try {
          take(JSON.parse(plain))
        } catch {
          /* answered below */
        }
      if (fault) throw new ApiError(502, 'assistant_refused', { model, message: fault.slice(0, 400) })
      if (!any)
        throw new ApiError(502, 'assistant_refused', { model, message: 'The answer was not understood.' })
      return {
        // Some open models put their thoughts into the text.
        text: text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, ''),
        reasoning,
        calls: calls.filter((c) => c?.name).map((c, n) => ({ ...c, id: c.id || `call_${n}` })),
        tokens,
        cut,
      }
    },
  }
}
