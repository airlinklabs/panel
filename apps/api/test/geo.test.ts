import { expect, test } from 'vitest'
import { countryOf } from '../src/core/geo.ts'

test('countries of addresses', async () => {
  expect(await countryOf('193.0.6.139')).toBe('NL')
  expect(await countryOf('::ffff:193.0.6.139')).toBe('NL')
  expect(await countryOf('2001:67c:2e8::1')).toBe('NL')
  for (const ip of ['127.0.0.1', '10.1.2.3', '::1', 'fd00::1', 'nonsense', ''])
    expect(await countryOf(ip)).toBeNull()
})
