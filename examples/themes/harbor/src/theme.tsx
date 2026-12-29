import type { ServerCardProps } from '@airlink/theme-sdk'

/** A card that fills with the server's memory use. Everything else stays the panel's own. */
function ServerCard({ server, href, actions, label }: ServerCardProps) {
  const used = server.memoryLimit ? Math.min(100, (server.memory / server.memoryLimit) * 100) : 0
  return (
    <article
      style={{
        position: 'relative',
        overflow: 'hidden',
        background: 'var(--panel)',
        border: '1px solid var(--line)',
        borderRadius: 'var(--radius-lg)',
        padding: 16,
      }}
    >
      <div
        aria-hidden
        style={{
          position: 'absolute',
          insetInline: 0,
          bottom: 0,
          height: `${used}%`,
          background: 'var(--brand)',
          opacity: 0.08,
          transition: 'height .6s',
        }}
      />
      <h3 style={{ fontWeight: 600 }}>
        <a href={href}>{server.name}</a>
      </h3>
      <p style={{ color: 'var(--dim)' }}>
        {label}
        {server.players && `, ${server.players.online}/${server.players.max}`}
      </p>
      <p style={{ color: 'var(--dim)', fontFamily: 'var(--font-mono)', fontSize: 13 }}>{server.address}</p>
      <div style={{ marginTop: 12 }}>{actions}</div>
    </article>
  )
}
export default { ServerCard }
