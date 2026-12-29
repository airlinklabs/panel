import { expect, test } from 'vitest'
import { places, score } from '../src/app/search.ts'

const first = (q: string) =>
  places
    .filter((p) => !p.to.startsWith('~'))
    .map((p) => ({ label: p.label, n: score(q, p.label, p.words) }))
    .sort((a, b) => b.n - a.n)[0]!
test.each([
  ['name of the panel', 'Name of the panel'],
  ['panel name', 'Name of the panel'],
  ['change panel nmae', 'Name of the panel'],
  ['titel', 'Name of the panel'],
  ['captcha', 'Protection against bots'],
  ['registrieren', 'Everyone can create an account'],
  ['sprache', 'Language'],
  ['wallpaper', 'Background of the login page'],
  ['festplatte', 'Storage'],
])('"%s" finds "%s"', (q, label) => {
  expect(first(q).label).toBe(label)
})
test('every word has to fit, and nonsense finds nothing', () => {
  expect(score('panel banana', 'Name of the panel')).toBe(0)
  expect(first('xqzzt').n).toBe(0)
  expect(score('x', 'Name')).toBe(0)
})
