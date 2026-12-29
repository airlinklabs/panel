import { afterAll, describe, expect, test } from 'vitest'
import { suggest, treeFor } from '../src/lib/commands.ts'
import { systemText } from '../src/lib/console-text.ts'
import { cronText, parseCron, toCron } from '../src/lib/cron.ts'
import { canExtract, join, kindOf, parent } from '../src/lib/files.ts'
import { bytes, duration, number } from '../src/lib/format.ts'
import { languages, setLocale, t } from '../src/lib/i18n.ts'
import { legacy, mini } from '../src/lib/motd.ts'

afterAll(() => setLocale('en'))

describe('translation', () => {
  test('fills in values, plurals and nested choices', () => {
    expect(t('Hello {name}', { name: 'Ada' })).toBe('Hello Ada')
    expect(t('{n, plural, one {# server} other {# servers}}', { n: 1 })).toBe('1 server')
    expect(t('{n, plural, one {# server} other {# servers}}', { n: 1200 })).toBe('1,200 servers')
    expect(t('{n, plural, =0 {nothing} other {{who} has #}}', { n: 0, who: 'x' })).toBe('nothing')
    expect(t('{n, plural, =0 {nothing} other {{who} has #}}', { n: 3, who: 'x' })).toBe('x has 3')
    expect(t('{k, select, a {first} other {second}}', { k: 'zzz' })).toBe('second')
  })
  test('missing values and hostile values stay plain text', () => {
    expect(t('Hello {name}')).toBe('Hello ')
    expect(t('Hello {name}', { name: '{n, plural, other {#}}' })).toBe('Hello {n, plural, other {#}}')
  })
  test('German uses its own numbers and texts', async () => {
    expect(Object.keys(languages)).toEqual(expect.arrayContaining(['en', 'de']))
    await setLocale('de')
    expect(number(1234.5, 1)).toBe('1.234,5')
    expect(t('Servers')).toBe('Server')
    expect(document.documentElement.lang).toBe('de')
    await setLocale('en')
  })
})

test('sizes and durations', () => {
  expect(bytes(0)).toBe('0 B')
  expect(bytes(1536)).toBe('1.5 KiB')
  expect(bytes(null)).toBe('–')
  expect(duration(3661)).toMatch(/1h.*1m/)
})

test('schedules survive the editor', () => {
  for (const c of [
    '*/5 * * * *',
    '30 * * * *',
    '0 4 * * *',
    '15 6 * * 1,3',
    '0 0 1 * *',
    '5,10 1-3 * jan mon',
  ])
    expect(toCron(parseCron(c))).toBe(c)
  expect(parseCron('0 4 * * *')).toEqual({ kind: 'daily', time: '04:00' })
  expect(parseCron('61 99 * * *').kind).toBe('custom')
  expect(cronText('*/5 * * * *')).toMatch(/5 minutes/)
})

test('paths never escape and file types are recognized', () => {
  expect(join('', 'a', 'b//c')).toBe('a/b/c')
  expect(parent('a/b/c')).toBe('a/b')
  expect(parent('a')).toBe('')
  expect(kindOf('x.PNG'.toLowerCase())).toBe('image')
  expect(kindOf('server.properties')).toBe('text')
  expect(canExtract('world.tar')).toBe(true)
  expect(canExtract('notes.txt')).toBe(false)
})

test('Minecraft texts become parts, never markup', () => {
  expect(
    legacy('§cRed §lbold§r plain')
      .map((p) => p.text)
      .join(''),
  ).toBe('Red bold plain')
  expect(legacy('§cRed')[0]).toMatchObject({ text: 'Red' })
  expect(
    mini('<red>Hi <bold>there</bold></red>')
      .map((p) => p.text)
      .join(''),
  ).toBe('Hi there')
  expect(
    mini('<script>x')
      .map((p) => p.text)
      .join(''),
  ).toContain('x')
})

test('messages of the daemon', () => {
  expect(
    systemText(
      'port_in_use',
      'The server could not be started: port 25565 is already used by another program on this machine.',
    ),
  ).toContain('25565')
  expect(systemText('something_new', 'As written by the daemon')).toBe('As written by the daemon')
})

test('command suggestions', () => {
  const o = {
    players: ['Steve', 'Alex'],
    history: ['gamerule keepInventory true'],
    plugins: [{ name: 'gateway', description: 'Opens a gate', plugin: 'Gates' }],
  }
  const ask = (q: string, software?: string) => suggest(q, treeFor(software), o).list.map((x) => x.text)
  expect(ask('gamem', 'paper')).toEqual(['gamemode'])
  expect(ask('gate', 'paper')).toEqual(['gateway'])
  expect(ask('gamemode creative S', 'paper')).toContain('Steve')
  expect(ask('zzzz', 'paper')).toEqual([])
  expect(ask('gameru')).toEqual(['gamerule keepInventory true'])
})
