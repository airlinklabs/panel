import { msg, t } from './i18n.ts'

/** Messages of the daemon in the console. The original text fills in what a translation cannot know. */
const texts: Record<string, string> = {
  disk_full: msg('The disk limit is reached. Free up space, or the server will be stopped.'),
  disk_full_stop: msg('The server was stopped because it stayed above its disk limit.'),
  reattached: msg('The daemon was restarted. The server kept running.'),
  restart_limit: msg('The server crashed too often and will not be restarted automatically.'),
  restarting: msg('Restarting after the crash.'),
  sleeping: msg('Nobody is online, so the server is sleeping. It wakes when someone joins.'),
  stop_timeout: msg('The server did not stop in time and is being killed.'),
  stopped: msg('Server stopped.'),
  suspended: msg('This server was suspended.'),
  waking: msg('Someone joined, so the server is starting.'),
}
export function systemText(code: string, original: string): string {
  if (texts[code]) return t(texts[code]!)
  const rest = original.slice(original.indexOf(': ') + 2)
  if (code === 'pulling')
    return t('Downloading image {name}', { name: original.replace(/^Downloading image /, '') })
  if (code === 'pull_progress') return t('Downloading image: {percent}', { percent: rest })
  if (code === 'port_in_use')
    return t(
      'The server could not be started: port {port} is already used by another program on this machine.',
      { port: /port (\d+)/.exec(original)?.[1] ?? '?' },
    )
  if (code === 'start_failed') return t('The server could not be started: {reason}', { reason: rest })
  if (code === 'crashed') {
    const exit = /code (-?\d+)/.exec(original)?.[1] ?? '?'
    return /out of memory/.test(original)
      ? t('The server ran out of memory and stopped with exit code {exit}.', { exit })
      : t('The server stopped unexpectedly with exit code {exit}.', { exit })
  }
  return original
}
