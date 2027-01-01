import { msg, t } from '../lib/i18n.ts'

const texts: Record<string, [string, string?]> = {
  'server.crash': [msg('{server} crashed'), '{reason}'],
  'server.installed': [msg('{server} is ready'), msg('The installation has finished.')],
  'server.suspended': [msg('{server} was suspended'), '{reason}'],
  'traffic.limit': [
    msg('The traffic of {name} for this month is used up'),
    msg('All {limit} are used. Its page shows what happens until the next month begins.'),
  ],
  'server.shared': [msg('You have access to {server}'), msg('{inviter} gave you access.')],
  'backup.succeeded': [msg('Backup of {server} finished'), '{name}'],
  'backup.failed': [msg('Backup of {server} failed'), '{reason}'],
  'automation.message': ['{server}', '{message}'],
  'automation.failed': [msg('Automation “{automation}” failed'), msg('Server: {server}. {reason}')],
  'update.available': [msg('Update for {server}'), msg('{name} {version} is available.')],
  'ticket.reply': [msg('New reply: {subject}'), msg('{author} replied to ticket #{number}.')],
  'ticket.new': [msg('New ticket: {subject}'), msg('{author} opened ticket #{number}.')],
  'alert.opened': [msg('{rule}: {subject}'), msg('Current value: {value}')],
  'alert.resolved': [msg('Resolved: {rule}'), msg('{subject} is back to normal.')],
  'scan.finding': [
    msg('Suspicious files on {server}'),
    msg('{count} findings. Highest severity: {severity}.'),
  ],
  security: [msg('Security notice'), '{message}'],
  announcement: ['{title}', '{body}'],
  'mcp.approval': [msg('{action}: approval needed'), msg('An AI client wants to do this on {server}.')],
  'assistant.repair': [
    msg('{server}: the assistant looked at the crash'),
    msg('Read what was wrong and what it did.'),
  ],
  'assistant.approval': [
    msg('{server}: the assistant needs your decision'),
    msg('It found a way to repair the server and waits for you.'),
  ],
  'panel.update': [
    msg('Airlink {version} is available'),
    msg('Read the notes and install it when it suits you.'),
  ],
  'node.update.failed': [
    msg('A node could not be updated to {version}'),
    msg('{reason} The other nodes keep their version.'),
  ],
  'panel.backup.failed': [msg('The panel could not be backed up'), '{reason}'],
}
export const kindNames: Record<string, string> = {
  'server.crash': msg('Server crashed'),
  'server.installed': msg('Server installed'),
  'server.suspended': msg('Server suspended'),
  'traffic.limit': msg('Traffic used up'),
  'server.shared': msg('Server shared with you'),
  'backup.succeeded': msg('Backup done'),
  'backup.failed': msg('Backup failed'),
  'automation.message': msg('Message from an automation'),
  'automation.failed': msg('Automation failed'),
  'update.available': msg('Plugin or mod updates'),
  'ticket.reply': msg('Reply to a ticket'),
  'ticket.new': msg('New ticket'),
  'alert.opened': msg('Alert started'),
  'alert.resolved': msg('Alert ended'),
  'scan.finding': msg('Suspicious file'),
  'mcp.approval': msg('AI client asks for approval'),
  'assistant.repair': msg('Assistant looked at a crash'),
  'assistant.approval': msg('Assistant waits for a decision'),
  'panel.update': msg('Panel update'),
  'node.update.failed': msg('Node update failed'),
  'panel.backup.failed': msg('Panel backup failed'),
  security: msg('Security of your account'),
  announcement: msg('Announcement'),
}
export function notificationText(n: { kind: string; params: Record<string, any> }) {
  const [title, body] = texts[n.kind] ?? [n.kind]
  return { title: t(title, n.params), body: body ? t(body, n.params).trim() : '' }
}
