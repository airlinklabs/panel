/** Keeps an answer for a while. Requests that arrive together share one calculation; a failed one is not kept. */
export function cached<K, V>(ms: number, load: (key: K) => Promise<V>): (key: K) => Promise<V> {
  const kept = new Map<K, { at: number; value: Promise<V> }>()
  return (key) => {
    const old = kept.get(key)
    if (old && old.at > Date.now() - ms) return old.value
    const value = load(key)
    kept.set(key, { at: Date.now(), value })
    value.catch(() => kept.delete(key))
    return value
  }
}
