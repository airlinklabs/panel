import type { ServerSummary } from '../lib/types';

type FolderControl = {
  folders: Array<{ id: number; name: string }>;
  currentFolderId: number | null;
};

/**
 * Server tile for the dashboard. Pass `folderControl` to show a small
 * "move to folder" form under the card.
 *
 * Cards are draggable: drag a card onto a folder section to move the server
 * into that folder, or onto the "Other servers" section to remove it from
 * its folder.
 */
export function ServerCard({ server, folderControl }: { server: ServerSummary; folderControl?: FolderControl }) {
  const status = server.Installing
    ? 'Installing'
    : server.Suspended
      ? 'Suspended'
      : 'Ready';

  return (
    <article class="card server-card" draggable="true" data-server-uuid={server.UUID} data-folder-id={folderControl?.currentFolderId ?? 0}>
      <div class="card-heading">
        <h2><a href={`/server/${server.UUID}/`}>{server.name}</a></h2>
        <span class={`badge badge-${status.toLowerCase()}`}>{status}</span>
      </div>
      <p class="muted">{server.description || 'No description'}</p>
      <dl class="stats-grid">
        <div><dt>Memory</dt><dd>{server.Memory} MB</dd></div>
        <div><dt>CPU</dt><dd>{server.Cpu}%</dd></div>
        <div><dt>Disk</dt><dd>{server.Storage} GB</dd></div>
      </dl>
      <p class="muted small">
        Node {server.node.name} · Owner {server.owner.username || server.owner.id}
      </p>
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
    </article>
  );
}