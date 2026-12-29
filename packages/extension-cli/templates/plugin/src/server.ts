import { definePlugin } from '@airlink/plugin-sdk'

export default definePlugin({
  async setup(ctx) {
    ctx.route('GET', '/hello', { access: 'user' }, async ({ user }) => {
      const { greeting } = await ctx.settings<{ greeting: string }>()
      return { text: `${greeting}, ${user!.username}` }
    })
  },
})
