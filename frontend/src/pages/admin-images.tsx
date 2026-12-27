import { EmptyState } from '../components/EmptyState';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { AdminImage, PanelSettings, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  images: AdminImage[];
  loadError?: boolean;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

function parsed(value: string | null | undefined, fallback: unknown): unknown {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function countItems(value: string | null | undefined): number {
  const data = parsed(value, []);
  return Array.isArray(data) ? data.length : data && typeof data === 'object' ? Object.keys(data).length : 0;
}

const FILTER_SCRIPT = `
(function () {
  var input = document.getElementById('imageFilterInput');
  if (!input) return;
  input.addEventListener('input', function () {
    var query = input.value.toLowerCase().trim();
    var visible = 0;
    document.querySelectorAll('.image-row').forEach(function (row) {
      var match = !query || (row.getAttribute('data-search') || '').indexOf(query) !== -1;
      row.style.display = match ? '' : 'none';
      if (match) visible++;
    });
    var empty = document.getElementById('imageNoResults');
    if (empty) empty.style.display = visible === 0 && query ? '' : 'none';
  });
})();`;

export function AdminImagesPage({ user, images, loadError, settings, path, notice, error }: Props) {
  const servers = images.reduce((sum, image) => sum + image._count.servers, 0);
  const variables = images.reduce((sum, image) => sum + countItems(image.variables), 0);
  return (
    <Layout title="Images" user={user} settings={settings} path={path}>
      <PageHeader
        title="Images"
        subtitle="Server-creation templates migrated from the legacy admin panel."
      />
      <div class="page-actions">
        <a class="button" href="/admin/images/import">Import JSON</a>
        <a class="button button-primary" href="/admin/images/create">New image</a>
      </div>
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {loadError ? (
        <EmptyState
          title="Could not load images"
          description="The API did not answer. Check that the API process is running and API_BASE_URL is correct."
        />
      ) : (
        <>
          <section class="card-grid section-spacing">
            <div class="card"><h2>{images.length}</h2><p class="muted">Total images</p></div>
            <div class="card"><h2>{variables}</h2><p class="muted">Egg variables</p></div>
            <div class="card"><h2>{servers}</h2><p class="muted">Servers using an image</p></div>
          </section>

          <div class="admin-tabs section-spacing">
            <span class="admin-tab active">Installed <span class="muted">{images.length}</span></span>
            <a class="admin-tab" href="/admin/images/store">Community store</a>
          </div>

          {images.length === 0 ? (
            <section class="card section-spacing">
              <p class="muted">No images installed yet. Import an egg JSON file or create one manually.</p>
            </section>
          ) : (
            <>
              <label class="image-filter section-spacing">
                <input
                  id="imageFilterInput"
                  type="search"
                  placeholder="Filter images…"
                  autocomplete="off"
                />
              </label>

              <section class="card table-card section-spacing">
                <div class="admin-table-head">
                  <h2>All images</h2>
                  <span class="muted small">Egg JSON import/export uses the classic Pterodactyl format.</span>
                </div>
                <div class="table-wrap">
                  <table class="table admin-table">
                    <thead>
                      <tr>
                        <th>Name</th>
                        <th>Author</th>
                        <th>Created</th>
                        <th>Instances</th>
                        <th>Actions</th>
                      </tr>
                    </thead>
                    <tbody>
                      {images.map((image) => (
                        <tr
                          key={image.id}
                          class="image-row"
                          data-search={`${image.name ?? ''} ${image.author ?? ''} ${image.authorName ?? ''}`.toLowerCase()}
                        >
                          <td>
                            <span class="admin-image-name">
                              {image.icon && (
                                <img class="admin-image-thumb" src={image.icon} alt="" loading="lazy" />
                              )}
                              <span>
                                <strong>{image.name || 'Untitled image'}</strong>
                                <span class="cell-sub">{image.description || 'No description'}</span>
                              </span>
                            </span>
                          </td>
                          <td>{image.authorName || image.author || '-'}</td>
                          <td>{new Date(image.createdAt).toLocaleDateString()}</td>
                          <td>{image._count.servers}</td>
                          <td>
                            <div class="row-actions">
                              <a class="button button-small" href={`/admin/images/${image.id}/edit`}>Edit</a>
                              <a class="button button-small" href={`/api/images/${image.id}/export`}>Export</a>
                              <form
                                method="post"
                                action={`/admin/images/${image.id}/delete`}
                                class="inline-form"
                                data-confirm="Delete this image? Images used by servers cannot be removed."
                              >
                                <button type="submit" class="button button-small button-danger">Delete</button>
                              </form>
                            </div>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <p id="imageNoResults" class="muted small image-no-results">No images match your search.</p>
              </section>
            </>
          )}
        </>
      )}
      <script dangerouslySetInnerHTML={{ __html: FILTER_SCRIPT }} />
    </Layout>
  );
}
