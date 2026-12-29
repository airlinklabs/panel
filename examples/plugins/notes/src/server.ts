import { definePlugin } from '@airlink/plugin-sdk'

export default definePlugin({
  async setup(ctx) {
    const add = async (serverId: string, author: string, text: unknown) => {
      const { limit } = await ctx.settings<{ limit: number }>()
      const { rows } = await ctx.db.query(
        'insert into notes (server_id, author, text) values ($1, $2, $3) returning id, author, text, created_at',
        [serverId, author, String(text ?? '').trim()],
      )
      await ctx.db.query(
        'delete from notes where server_id = $1 and id not in (select id from notes where server_id = $1 order by id desc limit $2)',
        [serverId, limit],
      )
      return rows[0]
    }
    ctx.route(
      'GET',
      '/servers/:serverId/notes',
      { access: { server: true } },
      async ({ params }) =>
        (
          await ctx.db.query(
            'select id, author, text, created_at from notes where server_id = $1 order by id desc limit 200',
            [params.serverId],
          )
        ).rows,
    )
    ctx.route(
      'POST',
      '/servers/:serverId/notes',
      { access: { server: 'server.settings.update' } },
      async ({ params, body, user }) => ({
        status: 201,
        body: await add(params.serverId!, user!.username, body?.text),
      }),
    )
    ctx.route(
      'DELETE',
      '/servers/:serverId/notes/:id',
      { access: { server: 'server.settings.update' } },
      async ({ params }) => {
        await ctx.db.query('delete from notes where server_id = $1 and id = $2', [
          params.serverId,
          Number(params.id),
        ])
        return null
      },
    )
    // Asks the sandboxed part on the node, so no file has to travel to the panel.
    ctx.route(
      'GET',
      '/servers/:serverId/usage',
      { access: { server: 'server.files.read' } },
      async ({ params }) => (await ctx.daemon(params.serverId!, { do: 'usage' })).output,
    )
    ctx.action('write', async (serverId, input) => {
      await add(serverId, 'Automation', input.text)
      return 'Note written'
    })
    ctx.on('server.crash', async (e) => {
      if ((await ctx.settings()).crashNote)
        await add(e.serverId, 'Airlink', `The server crashed (${e.detail?.code ?? 'unknown reason'}).`)
    })
  },
})
