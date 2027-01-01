import { useApi } from '../lib/api.ts'
import { msg, t } from '../lib/i18n.ts'

/** One thing the assistant did or wants to do. */
export interface Did {
  tool: string
  input?: any
}
const words: Record<string, string> = {
  list_servers: msg('Look at the servers'),
  get_server: msg('Look at {server}'),
  read_console: msg('Read the console of {server}'),
  list_files: msg('Look into {path}'),
  read_file: msg('Read {path}'),
  search_files: msg('Search files for “{text}”'),
  write_file: msg('Write {path}'),
  edit_file: msg('Change {path}'),
  delete_files: msg('Delete {paths}'),
  wait_for_server: msg('Wait for {server}'),
  run_command: msg('Send “{command}” to {server}'),
  wait_for_job: msg('Wait until the task is done'),
  list_eggs: msg('Look for an egg'),
  create_server: msg('Create the server “{name}”'),
  create_website: msg('Create the website “{name}”'),
  create_vm: msg('Create the virtual machine “{name}”'),
  propose_plan: msg('Plan: {title}'),
  show_server: msg('Show {server}'),
  minecraft_info: msg('Look at plugins, mods and version of {server}'),
  find_content: msg('Search for “{query}”'),
  install_content: msg('Install {items}'),
  change_minecraft_software: msg('Change {server} to {software} {version}'),
  minecraft_setup: msg('Set up {setup} on {server}'),
  accept_minecraft_eula: msg('Accept the Minecraft EULA for {server}'),
  find_actions: msg('Look up what the panel can do'),
  read_docs: msg('Read the documentation'),
  recall: msg('Look back in this chat'),
  more_tools: msg('Get the right tools'),
}
const power: Record<string, string> = {
  start: msg('Start {server}'),
  stop: msg('Stop {server}'),
  restart: msg('Restart {server}'),
  kill: msg('Force {server} to stop'),
}
export const serverOf = (a: Did): string | null =>
  a.input?.server ??
  /^\/servers\/([0-9a-f]{8}(?:-[0-9a-f-]{27})?)(?:\/|$)/i.exec(a.input?.path ?? '')?.[1] ??
  null
export function useServerName(id: string | null) {
  const q = useApi('/servers/{serverId}', id ? { path: { serverId: id } } : null, {
    retry: false,
    staleTime: 300_000,
  })
  return q.data?.name ?? (id ? t('the server') : '')
}
export function useLabel(a: Did) {
  const i = a.input ?? {}
  const server = useServerName(serverOf(a))
  if (a.tool === 'call_api') return String(i.purpose ?? '')
  const text = a.tool === 'power' ? power[i.action] : words[a.tool]
  if (!text) return a.tool
  return t(text, {
    ...Object.fromEntries(Object.entries(i).map(([k, v]) => [k, typeof v === 'string' ? v : ''])),
    server,
    path: i.path || '/',
    paths: Array.isArray(i.paths) ? i.paths.join(', ') : '',
    items: Array.isArray(i.items) ? i.items.map((x: any) => x.name).join(', ') : '',
  })
}
