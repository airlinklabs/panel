import './account.ts'
import './minecraft.ts'
import './admin.ts'
import './vm.ts'
import { startWorld } from './console.ts'
import { install } from './core.ts'

export async function start() {
  install()
  startWorld()
  if (__EMBED__) (await import('./embed.ts')).startEmbed()
}
