import type { ServerSummary } from '../lib/types';

type FolderControl = {
  folders: Array<{ id: number; name: string }>;
  currentFolderId: number | null;
};

export function ServerCard({ server, folderControl }: { server: ServerSummary; folderControl?: FolderControl }) {
  const status = server.Installing
    ? 'Installing'
    : server.Suspended
      ? 'Suspended'
      : 'Ready';

  const stateColor =
    status === 'Ready' ? 'green' : status === 'Installing' ? 'yellow' : 'red';

  return (
    <article class="server-card-glass" draggable="true" data-server-uuid={server.UUID} data-folder-id={folderControl?.currentFolderId ?? 0}>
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
        {folderControl && (
          <form method="post" action="/dashboard/servers/folder" class="folder-move-form">
            <input type="hidden" name="serverUUID" value={server.UUID} />
            <select name="folderId" aria-label={`Folder for ${server.name}`} onchange="this.form.submit()">
              <option value="0" selected={folderControl.currentFolderId === null}>No folder</option>
              {folderControl.folders.map((folder) => (
                <option value={String(folder.id)} selected={folderControl.currentFolderId === folder.id}>
                  {folder.name}
                </option>
              ))}
            </select>
            <noscript><button type="submit" class="button button-small">Move</button></noscript>
          </form>
        )}
      </div>
    </article>
  );
}