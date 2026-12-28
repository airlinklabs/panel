import type { ServerSummary } from '../lib/types';

export function ServerCard({ server, currentFolderId = null }: { server: ServerSummary; currentFolderId?: number | null }) {
  const status = server.Installing
    ? 'Installing'
    : server.Suspended
      ? 'Suspended'
      : 'Ready';

  const stateColor =
    status === 'Ready' ? 'green' : status === 'Installing' ? 'yellow' : 'red';

  return (
    <article
      class="server-card-glass"
      draggable="true"
      data-server-uuid={server.UUID}
      data-folder-id={currentFolderId ?? 0}
    >
      <div class="server-card-top">
        <span class={`state-dot state-${stateColor}`} />
        <a href={`/server/${server.UUID}/`} class="server-card-name">{server.name}</a>
        <span class={`state-label state-${stateColor}`}>{status}</span>
      </div>
      <div class="server-card-meta">
        <span>{server.Memory}MB · {server.Cpu}% · {server.Storage}GB</span>
      </div>
      <div class="server-card-footer">
        <span class="muted small">{server.node.name}</span>
      </div>
    </article>
  );
}
