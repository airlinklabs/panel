import { expect, test } from 'vitest'
import { query } from '../src/lib/place.ts'

test('what is behind the ? stays text', () => {
  for (const path of ['2024', 'true', '1e3', 'my folder/a&b=c+d', '"quoted"', 'ä/日本']) {
    const s = query.stringifySearch({ path, file: undefined })
    expect(new URLSearchParams(s).get('path')).toBe(path)
    expect(query.parseSearch(s)).toEqual({ path })
  }
  expect(query.stringifySearch({})).toBe('')
})
