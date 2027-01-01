import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { expect, test } from '@playwright/test'
import { api, dialog, echoServer, origin, unique, until, watch } from './lib.ts'

type Step = { text?: string; calls?: [string, object][] }
const list = ['Write the configuration', 'Add the plugins', 'Start it and check the console'].map(
  (text, i) => ({
    text,
    state: i ? 'open' : 'active',
  }),
)
const at = (n: number) =>
  list.map(({ text }, i) => ({ text, state: i < n ? 'done' : i === n ? 'active' : 'open' }))
/** Stands in for a model. Each task has a script, and the second look allows what the task names. */
const scripts: Record<string, (id: string) => Step[]> = {
  'Say hello': (server) => [
    { text: 'I look at the console first.', calls: [['read_console', { server, lines: 20 }]] },
    {
      calls: [
        ['run_command', { server, command: 'hello from the assistant' }],
        ['write_file', { server, path: 'notes/hello.txt', content: 'Written by the assistant\n' }],
      ],
    },
    {
      text: `Done. The server answered in the [console](/servers/${server}), and the note is in [files](/servers/${server}/files?path=notes).\n\n![x](https://tracker.example/?leak=1)`,
    },
  ],
  'How is it': (server) => [
    { calls: [['power', { server, action: 'stop' }]] },
    { text: 'I did not touch it.' },
  ],
  'Another subdomain': (server) => [
    {
      calls: [
        [
          'call_api',
          {
            purpose: 'Allow two more subdomains and a second port for this server',
            method: 'PATCH',
            path: `/admin/servers/${server}/build`,
            body: { featureLimits: { subdomains: 2, allocations: 2 }, limits: { memory: 1024 ** 3 } },
          },
        ],
      ],
    },
    { text: 'There is room for two more now.' },
  ],
  'Delete both': (ids) => [
    {
      calls: ids
        .split(',')
        .map((id) => [
          'call_api',
          { purpose: 'Delete the server', method: 'DELETE', path: `/servers/${id}` },
        ]),
    },
    { text: 'Both servers are in the bin.' },
  ],
  'Build a lobby': (server) => [
    { text: 'I look at what is there first.', calls: [['list_files', { server }]] },
    {
      calls: [
        [
          'propose_plan',
          {
            title: 'Lobby for 10 friends',
            items: [
              { name: 'Paper 1.21.8', purpose: 'The server software. Fast, and runs all plugins you need.' },
              { name: 'EssentialsX', purpose: 'Homes, warps and kits' },
              { name: 'LuckPerms', purpose: 'Ranks for you and your friends' },
            ],
            steps: list.map((s) => s.text),
            minecraft_eula: true,
          },
        ],
      ],
    },
    {
      calls: [
        ['show_progress', { steps: list }],
        ['write_file', { server, path: 'config.txt', content: 'motd=new\n' }],
      ],
    },
    {
      calls: [
        ['show_progress', { steps: at(1) }],
        ['write_file', { server, path: 'plugins/ranks/new.yml', content: 'a: 1\n' }],
        ['power', { server, action: 'restart' }],
      ],
    },
    {
      calls: [
        ['show_progress', { steps: at(3) }],
        ['show_server', { server }],
      ],
    },
    { text: 'Your lobby is ready. Send the address to your friends.' },
  ],
  'Create a website': () => [
    { calls: [['create_website', { name: 'Sports club', type: 'static' }]] },
    { text: 'The website is there.' },
  ],
  'The server crashed': (server) => [
    {
      calls: [
        ['read_console', { server }],
        ['list_files', { server }],
      ],
    },
    { calls: [['edit_file', { server, path: 'run.sh', old: 'exit 3', new: 'echo fine' }]] },
    { calls: [['power', { server, action: 'start' }]] },
    { text: 'A broken line in run.sh ended the server. I removed it, and it runs again.' },
  ],
}
let fake: Server
let url = ''
let ids = ''
test.beforeAll(async () => {
  fake = createServer(async (req, res) => {
    let raw = ''
    for await (const c of req) raw += c
    const { messages } = JSON.parse(raw)
    const system: string = messages[0].content
    let step: Step = { text: 'Hello.' }
    if (system.startsWith('You guard')) {
      const all = JSON.parse(messages[1].content)
      const asked = all.conversation.at(-1)?.person ?? ''
      const ok = all.allowance || all.plan || /Say hello|Delete both|Create a website/.test(asked)
      step = {
        text: JSON.stringify(
          all.actions.map((a: any) => ({
            n: a.n,
            decision: ok ? 'run' : 'ask',
            why: 'You only asked how it is.',
          })),
        ),
      }
    } else if (system.startsWith('Give this')) step = { text: 'Greeting the server' }
    else {
      const at = messages.findLastIndex((m: any) => m.role === 'user')
      const task = Object.keys(scripts).find((k) => String(messages[at].content).startsWith(k))
      const done = messages.slice(at).filter((m: any) => m.role === 'assistant').length
      if (task) step = scripts[task]!(ids)[done] ?? { text: 'Nothing left.' }
    }
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const send = (delta: object) => res.write(`data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`)
    for (const w of step.text?.match(/\S+\s*/g) ?? []) {
      send({ content: w })
      await new Promise((ok) => setTimeout(ok, 8))
    }
    for (const [index, [name, args]] of (step.calls ?? []).entries())
      send({ tool_calls: [{ index, id: `c${index}`, function: { name, arguments: JSON.stringify(args) } }] })
    res.end('data: [DONE]\n\n')
  })
  await new Promise<void>((ok) => fake.listen(0, '127.0.0.1', ok))
  url = `http://127.0.0.1:${(fake.address() as AddressInfo).port}/v1`
})
test.afterAll(async ({ browser }) => {
  fake.close()
  const p = await browser.newPage()
  await api(p)('PATCH', '/admin/settings/assistant', { enabled: false, repair: 'off' })
  await p.close()
})
// Pictures for the documentation and for a look at the result
const shot = async (p: import('@playwright/test').Page, name: string) => {
  if (process.env.E2E_SHOTS) await p.screenshot({ path: `${process.env.E2E_SHOTS}/${name}.png` })
}
test.describe.configure({ mode: 'serial', timeout: 150_000 })

test('an administrator sets it up', async ({ page: p }) => {
  const w = watch(p)
  await p.goto('/')
  await expect(p.getByRole('button', { name: 'Search' }).first()).toBeVisible()
  await expect(p.getByRole('button', { name: 'Assistant' })).toHaveCount(0)
  await p.goto('/admin/settings/assistant')
  await p.getByRole('button', { name: 'Add', exact: true }).first().click()
  await p.getByRole('menuitem', { name: 'Another service' }).click()
  await dialog(p).getByLabel('Name', { exact: true }).fill('Fake')
  await dialog(p).getByLabel('Address of the API').fill(url)
  await dialog(p).getByLabel('Model').fill('fake-1')
  await dialog(p).getByRole('button', { name: 'Save' }).click()
  await expect(p.getByText('fake-1')).toBeVisible()
  await p.getByRole('switch', { name: 'Assistant is on' }).click()
  await p.getByRole('button', { name: 'Save' }).click()
  await expect(p.getByRole('button', { name: 'Assistant', exact: true })).toBeVisible()
  await shot(p, 'settings')
  w.check()
})
test('works on the open page, which stays open', async ({ page: p }) => {
  const w = watch(p)
  const call = api(p)
  const s = await echoServer(call, unique('helper'))
  ids = s.id
  // The address that the links of the panel use
  await p.goto(`/servers/${(await call('GET', `/servers/${s.id}`)).shortId}`)
  await expect(p.getByRole('button', { name: 'Assistant', exact: true })).toBeVisible()
  await p.keyboard.press('Control+j')
  const chat = p.getByRole('complementary', { name: 'Assistant' })
  const field = chat.getByRole('textbox', { name: 'Message to the assistant' })
  await expect(field).toBeVisible()
  await shot(p, 'start')
  await field.fill('Say hello to the players')
  await p.keyboard.press('Enter')
  await expect(chat.getByText('Done. The server answered')).toBeVisible({ timeout: 40_000 })
  // The console next to it goes on
  await expect(p.locator('main').getByRole('log')).toContainText('got hello from the assistant')
  await expect(chat.getByText('Greeting the server')).toBeVisible()
  // A picture would tell a stranger what is in its address
  await expect(chat.locator('img')).toHaveCount(0)
  await shot(p, 'done')
  const note = await p.request.get(`/api/v1/servers/${s.id}/files/content?path=notes/hello.txt`)
  expect(await note.text()).toContain('Written by the assistant')
  await chat.getByRole('link', { name: 'files' }).click()
  await p.waitForURL(/files\?path=notes/)
  await expect(p.locator('main').getByText('hello.txt')).toBeVisible()
  await expect(field).toBeVisible()

  // What nobody asked for waits for a click
  await field.fill('How is it going?')
  await p.keyboard.press('Enter')
  await expect(chat.getByText('You only asked how it is.')).toBeVisible({ timeout: 20_000 })
  await shot(p, 'ask')
  await chat.getByRole('button', { name: 'Do not allow' }).click()
  await expect(chat.getByText('I did not touch it.')).toBeVisible()
  expect((await call('GET', `/servers/${s.id}`)).status).toBe('running')
  // The chat is there again after a reload
  await p.reload()
  await expect(chat.getByText('I did not touch it.')).toBeVisible()
  // Setting up a server starts in the chat too
  await p.goto('/servers/new')
  await chat.getByRole('button', { name: 'New chat' }).click()
  await expect(chat.getByRole('button', { name: /^A website for/ })).toBeVisible()
  await chat.getByRole('button', { name: 'Close' }).click()
  await expect(chat).toHaveCount(0)
  const box = p.locator('main').getByRole('textbox', { name: 'Describe what you want to run' })
  await box.fill('A small lobby')
  await shot(p, 'box')
  await box.press('Enter')
  await expect(chat.getByRole('log').getByText('Create this for me: A small lobby')).toBeVisible()
  await expect(chat.getByText('Hello.', { exact: true })).toBeVisible({ timeout: 20_000 })
  await expect(p).toHaveURL(/servers\/new$/)
  await shot(p, 'create')
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})
test('builds after one look at a plan, and undoes it without touching the world', async ({ page: p }) => {
  const w = watch(p)
  const call = api(p)
  const s = await call('GET', `/servers/${(await echoServer(call, unique('lobby'))).id}`)
  ids = s.id
  const file = (path: string) => `/api/v1/servers/${s.id}/files/content?path=${path}`
  const put = (path: string, data: string) =>
    p.request.fetch(file(path), {
      method: 'PUT',
      data,
      headers: { origin, 'content-type': 'application/octet-stream' },
    })
  const read = async (path: string) => {
    const r = await p.request.get(file(path))
    return r.ok() ? r.text() : r.status()
  }
  await call('POST', `/servers/${s.id}/files/mkdir`, { path: 'arena' })
  await put('config.txt', 'motd=old\n')
  await put('arena/level.dat', 'day 1')
  const [m] = await call('GET', '/admin/assistant/models')
  await call('PATCH', `/admin/assistant/models/${m.id}`, { effort: true })

  await p.goto(`/servers/${s.id}`)
  await p.getByRole('button', { name: 'Assistant', exact: true }).click()
  const chat = p.getByRole('complementary', { name: 'Assistant' })
  await chat.getByRole('button', { name: 'Automatic' }).click()
  await p.getByRole('menuitem', { name: 'Plan first' }).click()
  await chat.getByRole('button', { name: 'Usual effort' }).click()
  await p.getByRole('menuitem', { name: 'High effort' }).click()
  await chat.getByRole('textbox').fill('Build a lobby for 10 friends with homes and ranks')
  await p.keyboard.press('Enter')
  const plan = chat.getByRole('group', { name: 'Plan' })
  await expect(plan.getByText('Lobby for 10 friends')).toBeVisible({ timeout: 20_000 })
  await expect(plan.getByRole('button', { name: 'Build it' })).toBeDisabled()
  await plan.getByRole('checkbox').check()
  await shot(p, 'plan')
  await plan.getByRole('button', { name: 'Build it' }).click()
  await expect(chat.getByRole('group', { name: 'Progress' })).toContainText('Add the plugins')
  await shot(p, 'progress')
  await expect(chat.getByText('Your lobby is ready.')).toBeVisible({ timeout: 60_000 })
  await expect(chat.getByRole('group', { name: s.name })).toContainText(String(s.address.port))
  await expect(chat.getByRole('button', { name: 'High effort' })).toBeVisible()
  await shot(p, 'ready')
  expect(await read('config.txt')).toBe('motd=new\n')

  // People play on before somebody undoes it
  await put('arena/level.dat', 'day 2, longer')
  await chat.getByRole('button', { name: 'Undo', exact: true }).click()
  await dialog(p).getByRole('button', { name: 'Undo' }).click()
  await expect(chat.getByText('Undone', { exact: true })).toBeVisible({ timeout: 60_000 })
  expect([
    await read('config.txt'),
    await read('plugins/ranks/new.yml'),
    await read('arena/level.dat'),
  ]).toEqual(['motd=old\n', 404, 'day 2, longer'])
  await until(call, `/servers/${s.id}`, (x) => x.status === 'running')
  // They are no backups, and the page brings the work back
  expect((await call('GET', `/servers/${s.id}/backups`)).items).toHaveLength(0)
  await chat.getByRole('link', { name: 'Versions' }).click()
  const main = p.locator('main')
  await expect(main.getByText('Undone: Write config.txt')).toBeVisible()
  await shot(p, 'versions')
  await main.getByRole('button', { name: 'Undo', exact: true }).click()
  await dialog(p).getByRole('button', { name: 'Undo' }).click()
  await expect(main.getByText('Brought back: Write config.txt')).toBeVisible({ timeout: 60_000 })
  await expect.poll(() => read('config.txt'), { timeout: 30_000 }).toBe('motd=new\n')
  expect([await read('plugins/ranks/new.yml'), await read('arena/level.dat')]).toEqual([
    'a: 1\n',
    'day 2, longer',
  ])
  await call('DELETE', `/servers/${s.id}`)
  w.check()
})
test('creates a website from its own page', async ({ page: p }) => {
  const call = api(p)
  // Chrome drops what it loads while Docker removes the network of the last server.
  await expect(async () => {
    await p.goto('/admin/websites/new')
    await expect(p.locator('main')).toBeVisible({ timeout: 3000 })
  }).toPass()
  await p.getByRole('textbox', { name: 'Describe the website you want' }).fill('For my sports club')
  await shot(p, 'website')
  await p.getByRole('button', { name: 'Set up', exact: true }).click()
  const chat = p.getByRole('complementary', { name: 'Assistant' })
  await expect(chat.getByRole('log').getByText('Create a website: For my sports club')).toBeVisible()
  await expect(chat.getByText('The website is there.')).toBeVisible({ timeout: 90_000 })
  const made = (await call('GET', '/servers?kind=site')).items.find((s: any) => s.name === 'Sports club')
  expect(made.kind).toBe('site')
  await call('DELETE', `/servers/${made.id}`)
})
test('asks in plain words before it uses the administrator role', async ({ page: p }) => {
  const call = api(p)
  const s = await echoServer(call, unique('limits'), false)
  ids = s.id
  const { name, shortId } = await call('GET', `/servers/${s.id}`)
  await p.setViewportSize({ width: 390, height: 780 })
  await p.goto(`/servers/${shortId}`)
  await p.getByRole('button', { name: 'Assistant', exact: true }).last().click()
  const chat = p.getByRole('complementary', { name: 'Assistant' })
  await chat.getByRole('textbox').fill('Another subdomain please')
  await chat.getByRole('button', { name: 'Send' }).click()
  const card = chat.getByRole('group', { name: 'Waits for you' })
  await expect(card.getByText('Use your administrator rights?')).toBeVisible({ timeout: 20_000 })
  await expect(card.getByRole('definition').getByText(name)).toBeVisible()
  await expect(card.getByText('Subdomains', { exact: true })).toBeVisible()
  await expect(card.getByText('1 GiB')).toBeVisible()
  await expect(card).not.toContainText(/PATCH|featureLimits|[{}]/)
  await shot(p, 'role')
  await card.getByRole('button', { name: 'Allow', exact: true }).click()
  await expect(chat.getByText('There is room for two more now.')).toBeVisible({ timeout: 20_000 })
  expect((await call('GET', `/servers/${s.id}`)).featureLimits.subdomains).toBe(2)
  await call('DELETE', `/servers/${s.id}`)
})
test('deletes several servers after one click', async ({ page: p }) => {
  const call = api(p)
  const list = [
    await echoServer(call, unique('bulk-a'), false),
    await echoServer(call, unique('bulk-b'), false),
  ]
  ids = list.map((s) => s.id).join()
  await p.goto('/')
  await p.getByRole('button', { name: 'Assistant', exact: true }).click()
  const chat = p.getByRole('complementary', { name: 'Assistant' })
  await chat.getByRole('textbox').fill('Delete both bulk servers')
  await p.keyboard.press('Enter')
  await expect(chat.getByText('Allow these 2 changes?')).toBeVisible({ timeout: 20_000 })
  // The name comes from the panel. Nobody has to read addresses or code here.
  for (const s of list) {
    const { name } = await call('GET', `/servers/${s.id}`)
    await expect(chat.getByRole('definition').getByText(name)).toBeVisible()
  }
  await expect(chat.getByRole('group', { name: 'Waits for you' })).not.toContainText('DELETE')
  await shot(p, 'bulk')
  await chat.getByRole('button', { name: 'Allow 2' }).click()
  await expect(chat.getByText('Both servers are in the bin.')).toBeVisible({ timeout: 20_000 })
  for (const s of list) {
    const r = await p.request.get(`/api/v1/servers/${s.id}`)
    expect(r.status()).toBe(404)
  }
})
test('repairs a server that crashes', async ({ page: p }) => {
  const call = api(p)
  const s = await echoServer(call, unique('crash'), false)
  ids = s.id
  await call('PATCH', `/servers/${s.id}`, {
    crashRepair: 'fix',
    crashPolicy: { restart: false, maxRestarts: 1, windowSeconds: 60, cleanExitIsCrash: false },
  })
  await p.request.fetch(`/api/v1/servers/${s.id}/files/content?path=run.sh`, {
    method: 'PUT',
    data: 'echo Starting\nsleep 1\necho "Error: broken line"\nexit 3\necho Ready to go\nwhile read l; do [ "$l" = quit ] && exit 0; done\n',
    headers: { origin, 'content-type': 'application/octet-stream' },
  })
  await call('POST', `/servers/${s.id}/power/start`)
  await until(call, `/servers/${s.id}`, (x) => x.status === 'crashed')
  const c = await until(call, `/assistant/chats?serverId=${s.id}`, (x) => x.items[0]?.status === 'idle')
  expect((await call('GET', `/servers/${s.id}`)).status).toBe('running')
  // The message leads to what it did
  const n = await until(call, '/notifications', (x) =>
    x.items.some((i: any) => i.kind === 'assistant.repair'),
  )
  await p.goto(n.items.find((i: any) => i.kind === 'assistant.repair').link)
  await expect(p.getByText('A broken line in run.sh ended the server.')).toBeVisible()
  expect(c.items[0].kind).toBe('repair')
  await shot(p, 'repair')
  await call('DELETE', `/servers/${s.id}`)
})
