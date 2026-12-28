import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import { ServerCard } from '../components/ServerCard';
import type { PanelSettings, PanelUpdateInfo, ServerFolder, ServerSummary, SessionUser, Website } from '../lib/types';

type DashboardProps = {
  user: SessionUser;
  servers: ServerSummary[];
  websites?: Website[];
  folders?: ServerFolder[];
  update?: PanelUpdateInfo | null;
  loadError?: boolean;
  welcome?: boolean;
  notice?: string;
  error?: string;
  canCreateServer?: boolean;
  settings?: PanelSettings;
  path?: string;
};

export function DashboardPage({
  user,
  servers,
  websites = [],
  folders = [],
  update,
  loadError,
  welcome,
  notice,
  error,
  canCreateServer = false,
  settings,
  path,
}: DashboardProps) {
  const actions = [
    ...(user.isAdmin ? [{ label: 'Create folder', button: true, id: 'create-folder-btn', primary: false }] : []),
    ...(canCreateServer ? [{ label: 'New server', href: '/servers/create', primary: true }] : []),
    ...(user.isAdmin ? [{ label: 'Admin area', href: '/admin' }] : []),
  ];

  const serverByUuid = new Map(servers.map((server) => [server.UUID, server]));
  const foldered = new Set<string>();
  const folderGroups = folders.map((folder) => {
    const members = folder.members
      .map((member) => serverByUuid.get(member.serverUUID))
      .filter((server): server is ServerSummary => Boolean(server));
    for (const server of members) foldered.add(server.UUID);
    return { folder, servers: members };
  });
  const unfiled = servers.filter((server) => !foldered.has(server.UUID));
  const folderOptions = folders.map((folder) => ({ id: folder.id, name: folder.name }));

  const DASHBOARD_SCRIPT = `
(function () {
  var FOLDERS = ${JSON.stringify(folderOptions).replace(/</g, '\\u003c')};
  // Create folder button -> modal prompt
  var createFolderBtn = document.getElementById('create-folder-btn');
  if (createFolderBtn) {
    createFolderBtn.addEventListener('click', async function () {
      var name = await window.modal.prompt('Folder name');
      if (!name) return;
      var form = document.createElement('form');
      form.method = 'post';
      form.action = '/dashboard/folders';
      var input = document.createElement('input');
      input.type = 'hidden';
      input.name = 'name';
      input.value = name;
      form.appendChild(input);
      document.body.appendChild(form);
      form.submit();
    });
  }

  // Pencil icon on a folder -> modal to rename it
  document.querySelectorAll('[data-folder-rename]').forEach(function (btn) {
    btn.addEventListener('click', async function () {
      var folderId = btn.getAttribute('data-folder-rename');
      var current = btn.getAttribute('data-folder-name') || '';
      var name;
      if (window.modal && window.modal.prompt) {
        name = await window.modal.prompt('Enter a new name for this folder.', current);
      } else {
        name = window.prompt('Rename folder', current);
      }
      if (name === null || name === undefined) return;
      name = String(name).trim();
      if (!name || name === current) return;
      var form = document.createElement('form');
      form.method = 'post';
      form.action = '/dashboard/folders/' + encodeURIComponent(folderId) + '/rename';
      var input = document.createElement('input');
      input.type = 'hidden';
      input.name = 'name';
      input.value = name;
      form.appendChild(input);
      document.body.appendChild(form);
      form.submit();
    });
  });

  // Drag and drop for server cards
  var draggedUUID = null;
  var draggedEl = null;

  function moveServer(serverUUID, folderId) {
    var form = document.createElement('form');
    form.method = 'post';
    form.action = '/dashboard/servers/folder';
    var uuidInput = document.createElement('input');
    uuidInput.type = 'hidden';
    uuidInput.name = 'serverUUID';
    uuidInput.value = serverUUID;
    form.appendChild(uuidInput);
    var folderInput = document.createElement('input');
    folderInput.type = 'hidden';
    folderInput.name = 'folderId';
    folderInput.value = String(folderId);
    form.appendChild(folderInput);
    document.body.appendChild(form);
    form.submit();
  }

  // Make all server cards draggable
  document.querySelectorAll('.server-card[draggable="true"], .server-card-glass[draggable="true"]').forEach(function (card) {
    card.addEventListener('dragstart', function (e) {
      draggedUUID = card.getAttribute('data-server-uuid');
      draggedEl = card;
      card.classList.add('opacity-50');
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', draggedUUID);
    });
    card.addEventListener('dragend', function () {
      card.classList.remove('opacity-50');
      draggedUUID = null;
      draggedEl = null;
      // Remove all drop highlights
      document.querySelectorAll('.drop-target').forEach(function (el) {
        el.classList.remove('drop-target', 'ring-2', 'ring-blue-500');
      });
    });
  });

  // Set up drop zones on folder sections and the unfiled section
  function setupDropZone(selector, folderId) {
    var zones = document.querySelectorAll(selector);
    zones.forEach(function (zone) {
      zone.addEventListener('dragover', function (e) {
        e.preventDefault();
        e.dataTransfer.dropEffect = 'move';
        zone.classList.add('drop-target', 'ring-2', 'ring-blue-500');
      });
      zone.addEventListener('dragleave', function () {
        zone.classList.remove('drop-target', 'ring-2', 'ring-blue-500');
      });
      zone.addEventListener('drop', function (e) {
        e.preventDefault();
        zone.classList.remove('drop-target', 'ring-2', 'ring-blue-500');
        if (draggedUUID) {
          moveServer(draggedUUID, folderId);
        }
      });
    });
  }

  // Folder sections: drop into a specific folder
  document.querySelectorAll('[data-folder-id]').forEach(function (section) {
    var fid = parseInt(section.getAttribute('data-folder-id'), 10);
    setupDropZone('[data-folder-drop="' + fid + '"]', fid);
  });

  // "Other servers" section: drop to remove from folder (folderId = 0)
  setupDropZone('[data-folder-drop="0"]', 0);

  // Also make folder headings themselves drop targets
  document.querySelectorAll('.folder-section').forEach(function (section) {
    var fidAttr = section.getAttribute('data-folder-id');
    if (fidAttr === null) return;
    var fid = parseInt(fidAttr, 10);
    section.addEventListener('dragover', function (e) {
      e.preventDefault();
      e.dataTransfer.dropEffect = 'move';
      section.classList.add('ring-2', 'ring-blue-500', 'rounded-lg');
    });
    section.addEventListener('dragleave', function () {
      section.classList.remove('ring-2', 'ring-blue-500', 'rounded-lg');
    });
    section.addEventListener('drop', function (e) {
      e.preventDefault();
      section.classList.remove('ring-2', 'ring-blue-500', 'rounded-lg');
      if (draggedUUID) {
        moveServer(draggedUUID, fid);
      }
    });
  });

  // Right-click context menu on server cards (shared window.contextMenu)
  document.querySelectorAll('.server-card-glass').forEach(function (card) {
    card.addEventListener('contextmenu', function (e) {
      if (!window.contextMenu) return;
      e.preventDefault();
      var uuid = card.getAttribute('data-server-uuid');
      if (!uuid) return;
      var currentFolderId = parseInt(card.getAttribute('data-folder-id') || '0', 10) || 0;
      var nameEl = card.querySelector('.server-card-name');
      var items = [
        { label: 'Open server', onSelect: function () { window.location.href = '/server/' + encodeURIComponent(uuid) + '/'; } },
      ];
      if (FOLDERS.length > 0 || currentFolderId !== 0) {
        items.push({ type: 'separator' });
        items.push({ type: 'label', label: 'Move to folder' });
        FOLDERS.forEach(function (folder) {
          if (folder.id === currentFolderId) return;
          items.push({ label: folder.name, onSelect: function () { moveServer(uuid, folder.id); } });
        });
        if (currentFolderId !== 0) {
          items.push({ label: 'No folder', onSelect: function () { moveServer(uuid, 0); } });
        }
      }
      window.contextMenu.open(e.clientX, e.clientY, {
        title: nameEl ? nameEl.textContent : 'Server',
        items: items,
      });
    });
  });
})();
`;

  return (
    <Layout title="Dashboard" user={user} settings={settings} path={path}>
      <PageHeader
        title={`Hello, ${user.username || user.email}`}
        subtitle="Your servers, grouped by folder. Open a server to use the console and files. Drag cards between folders to reorganize."
        actions={actions}
      />
      <Flash
        message={welcome ? 'Setup complete - your admin account is ready.' : notice}
        kind="success"
      />
      <Flash message={error} />
      {loadError ? (
        <EmptyState
          title="Could not load servers"
          description="The API did not answer. Check that the API process is running and API_BASE_URL is correct."
        />
      ) : servers.length === 0 ? (
        <EmptyState
          title="No servers yet"
          description={canCreateServer
            ? 'Create your first server from an image and node, then it will appear here.'
            : 'An admin can create a server for you, or enable server creation in the admin overview.'}
          action={canCreateServer ? { label: 'Create a server', href: '/servers/create' } : undefined}
        />
      ) : (
        <>
          {folderGroups.map(({ folder, servers: members }) => (
            <section class="folder-section section-spacing" key={folder.id} data-folder-id={folder.id} data-folder-drop={folder.id}>
              <div class="folder-heading">
                <h2>{folder.name} <span class="muted small">{members.length}</span></h2>
                <div class="row-actions">
                  <button
                    type="button"
                    class="folder-edit-btn"
                    data-folder-rename={folder.id}
                    data-folder-name={folder.name}
                    aria-label={`Rename folder ${folder.name}`}
                    title="Rename folder"
                  >
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
                      <path d="M12 20h9" />
                      <path d="M16.5 3.5a2.121 2.121 0 0 1 3 3L7 19l-4 1 1-4Z" />
                    </svg>
                  </button>
                  <form
                    method="post"
                    action={`/dashboard/folders/${folder.id}/delete`}
                    class="inline-form"
                    data-confirm="Delete this folder? Its servers are kept."
                  >
                    <button type="submit" class="button button-small button-danger">Delete</button>
                  </form>
                </div>
              </div>
              {members.length === 0 ? (
                <p class="muted small drop-zone-placeholder">Drop a server here to add it to this folder.</p>
              ) : (
                <div class="card-grid" data-folder-drop={folder.id}>
                  {members.map((server) => (
                    <ServerCard
                      server={server}
                      currentFolderId={folder.id}
                      key={server.UUID}
                    />
                  ))}
                </div>
              )}
            </section>
          ))}

          {unfiled.length > 0 && (
            <section class="folder-section section-spacing" data-folder-id={0} data-folder-drop={0}>
              <div class="folder-heading">
                <h2>{folderGroups.length > 0 ? 'Other servers' : 'Servers'} <span class="muted small">{unfiled.length}</span></h2>
              </div>
              <div class="card-grid" data-folder-drop={0}>
                {unfiled.map((server) => (
                  <ServerCard
                    server={server}
                    currentFolderId={null}
                    key={server.UUID}
                  />
                ))}
              </div>
            </section>
          )}

          {websites.length > 0 && (
            <section class="folder-section section-spacing">
              <div class="folder-heading">
                <h2>Websites <span class="muted small">{websites.length}</span></h2>
              </div>
              <div class="card-grid">
                {websites.map((site) => (
                  <a class="card website-card" href={`/websites/${site.id}`} key={site.id}>
                    <span class="website-card-main">
                      <span class="website-card-top">
                        <strong>{site.name}</strong>
                        <span class={`badge badge-${site.status === 'running' ? 'running' : site.status === 'error' ? 'error' : 'stopped'}`}>{site.status}</span>
                      </span>
                      <span class="muted small">{site.kind} · {site.nodeName || 'node'}</span>
                      {site.url && <span class="website-url small mono">{site.url}</span>}
                    </span>
                  </a>
                ))}
              </div>
            </section>
          )}
        </>
      )}
      {update?.updateAvailable && !update.updating && (
        <section class="panel-update-strip section-spacing">
          <div class="panel-update-strip-text">
            <strong>Panel update available</strong>
            <span class="muted small">
              {update.behind} new change{update.behind === 1 ? '' : 's'} on GitHub
              {update.parts.api || update.parts.frontend
                ? ` (${[update.parts.api ? 'API' : '', update.parts.frontend ? 'Frontend' : ''].filter(Boolean).join(' + ')})`
                : ''}
              .
            </span>
          </div>
          <form method="post" action="/admin/update" class="inline-form">
            <button type="submit" class="button button-small button-primary">Update panel</button>
          </form>
        </section>
      )}
      <script dangerouslySetInnerHTML={{ __html: DASHBOARD_SCRIPT }} />
    </Layout>
  );
}