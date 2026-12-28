import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import { imageJson, type CommunityImage, type CommunitySource } from '../images/community-images';
import { coverForImageName } from '../images/game-covers';
import type { PanelSettings, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  images: CommunityImage[];
  sources: CommunitySource[];
  installedNames: string[];
  updatedAt?: string;
  description?: string;
  catalogError?: string | null;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

const STORE_SCRIPT = `
(function () {
  var search = document.getElementById('storeSearch');
  var category = document.getElementById('storeCategory');
  var grid = document.getElementById('storeGrid');

  function applyFilter() {
    if (!grid) return;
    var query = search ? search.value.toLowerCase().trim() : '';
    var selected = category ? category.value : '';
    var visibleByGroup = {};
    document.querySelectorAll('.store-image-card').forEach(function (card) {
      var text = card.getAttribute('data-search') || '';
      var group = card.getAttribute('data-group') || '';
      var match = (!query || text.indexOf(query) !== -1) &&
        (!selected || card.getAttribute('data-category') === selected);
      card.style.display = match ? '' : 'none';
      if (match) visibleByGroup[group] = true;
    });
    document.querySelectorAll('.store-group-heading').forEach(function (heading) {
      var group = heading.getAttribute('data-group') || '';
      heading.style.display = visibleByGroup[group] ? '' : 'none';
    });
    var empty = document.getElementById('storeNoResults');
    if (empty) empty.style.display = Object.keys(visibleByGroup).length === 0 ? 'block' : 'none';
  }

  if (search) search.addEventListener('input', applyFilter);
  if (category) category.addEventListener('change', applyFilter);

  document.querySelectorAll('[data-store-view]').forEach(function (button) {
    button.addEventListener('click', function () {
      document.querySelectorAll('[data-store-view]').forEach(function (item) {
        item.classList.toggle('active', item === button);
      });
      if (grid) grid.setAttribute('data-view', button.getAttribute('data-store-view') || 'all');
    });
  });

  document.addEventListener('click', function (event) {
    var target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    var opener = target.closest('[data-dialog-open]');
    if (opener) {
      var dialog = document.getElementById(opener.getAttribute('data-dialog-open') || '');
      if (dialog && typeof dialog.showModal === 'function') dialog.showModal();
      return;
    }

    var closer = target.closest('[data-dialog-close]');
    if (closer) {
      var openDialog = closer.closest('dialog');
      if (openDialog && typeof openDialog.close === 'function') openDialog.close();
      return;
    }

    if (event.target instanceof HTMLDialogElement && event.target.open) {
      var box = event.target.getBoundingClientRect();
      if (event.clientX < box.left || event.clientX > box.right ||
          event.clientY < box.top || event.clientY > box.bottom) {
        event.target.close();
      }
    }
  });

  applyFilter();
})();`;

function cardGlyph(name: string): string {
  return name.trim().slice(0, 1).toUpperCase() || '?';
}

/** Real game cover for the store card, or null when the game has no cover. */
function cardCover(name: string): string | null {
  return coverForImageName(name);
}

/** Admin image store: a pinned third-party catalog rendered like the legacy store page. */
export function AdminImagesStorePage({
  user,
  images,
  sources,
  installedNames,
  updatedAt,
  description,
  catalogError,
  settings,
  path,
  notice,
  error,
}: Props) {
  const categories = [...new Set(images.map((image) => image.category))].sort();
  const installed = new Set(installedNames.map((name) => name.toLowerCase()));
  const ordered = [...images].sort((a, b) =>
    a.group.localeCompare(b.group) || a.name.localeCompare(b.name),
  );
  let lastGroup = '';

  return (
    <Layout title="Image store" user={user} settings={settings} path={path}>
      <PageHeader
        title="Image store"
        subtitle="Airlink v2 (AL_V1) images from github.com/airlinklabs/images."
        action={{ label: 'Back to images', href: '/admin/images' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />
      {catalogError && <Flash message={`Catalog error: ${catalogError}`} />}

      <div class="admin-tabs section-spacing">
        <a class="admin-tab" href="/admin/images">Installed</a>
        <span class="admin-tab active">Community store <span class="muted">{images.length}</span></span>
      </div>

      {images.length === 0 ? (
        <section class="card section-spacing">
          <p class="muted">No community images are available. Check the pinned Airlink catalog file.</p>
        </section>
      ) : (
        <>
          <p class="muted small section-spacing">
            {description || 'Browse the Airlink v2 image catalog and install an image into the local image list.'}
            {updatedAt && ` Catalog updated ${updatedAt}.`}
          </p>

          <div class="store-toolbar section-spacing">
            <label class="store-search">
              <input
                id="storeSearch"
                type="search"
                placeholder="Search community images…"
                autocomplete="off"
              />
            </label>
            <label class="store-category">
              <select id="storeCategory">
                <option value="">All categories</option>
                {categories.map((category) => <option value={category} key={category}>{category}</option>)}
              </select>
            </label>
            <div class="store-view-toggle" aria-label="Store layout">
              <button type="button" class="admin-tab active" data-store-view="all">All</button>
              <button type="button" class="admin-tab" data-store-view="app">By app</button>
            </div>
          </div>

          <section id="storeGrid" class="store-grid section-spacing" data-view="all">
            {ordered.map((image) => {
              const showHeading = image.group !== lastGroup;
              lastGroup = image.group;
              const isInstalled = installed.has(image.name.toLowerCase());
              return (
                <>
                  {showHeading && (
                    <h2 class="store-group-heading" data-group={image.group} key={`group-${image.id}`}>
                      {image.group}
                    </h2>
                  )}
                  <button
                    type="button"
                    class="store-image-card"
                    data-dialog-open={`image-store-dialog-${image.id}`}
                    data-search={`${image.name} ${image.group} ${image.category} ${image.description}`.toLowerCase()}
                    data-category={image.category}
                    data-group={image.group}
                    key={image.id}
                  >
                    <span class="store-card-cover" aria-hidden="true">
                      {cardCover(image.name) ? (
                        <img class="store-card-img" src={cardCover(image.name) ?? undefined} alt="" loading="lazy" />
                      ) : (
                        <span class="store-card-glyph">{cardGlyph(image.name)}</span>
                      )}
                    </span>
                    <span class="store-card-body">
                      <span class="store-card-title">{image.name}</span>
                      <span class="store-card-group">{image.group}</span>
                      <span class="store-card-desc">{image.description}</span>
                      <span class="store-card-meta">
                        <span class="badge badge-neutral">{image.category}</span>
                        {isInstalled && <span class="badge badge-blue">Installed</span>}
                      </span>
                    </span>
                  </button>
                </>
              );
            })}
          </section>
          <p id="storeNoResults" class="muted small image-no-results">No community images match your search.</p>

          {sources.length > 0 && (
            <p class="muted small section-spacing">
              Sources: {sources.map((source, index) => (
                <>
                  {index > 0 && ', '}
                  <a href={source.url} target="_blank" rel="noreferrer">{source.label}</a>
                </>
              ))}
            </p>
          )}

          {ordered.map((image) => {
            const isInstalled = installed.has(image.name.toLowerCase());
            return (
              <dialog
                class="image-store-dialog"
                id={`image-store-dialog-${image.id}`}
                key={`dialog-${image.id}`}
              >
                <div class="store-dialog-hero">
                  <span class="store-dialog-glyph" aria-hidden="true">{cardGlyph(image.name)}</span>
                  <div class="store-dialog-hero-copy">
                    <span class="badge badge-glass">{image.category} · {image.group}</span>
                    <h3>{image.name}</h3>
                    <span class="muted small">by {image.author}</span>
                  </div>
                  <button type="button" class="theme-dialog-close" data-dialog-close aria-label="Close image details">×</button>
                </div>
                <div class="store-dialog-body">
                  <p class="store-dialog-description">{image.description}</p>
                  <div>
                    <span class="muted small theme-preview-label">Readme</span>
                    <pre class="store-readme mono">{image.readme}</pre>
                  </div>
                  {image.dockerImages.length > 0 && (
                    <div>
                      <span class="muted small theme-preview-label">Docker images</span>
                      <ul class="store-meta-list">
                        {image.dockerImages.map((docker) => (
                          <li key={`${image.id}-${docker.label}`}>
                            <strong>{docker.label}</strong> <span class="mono">{docker.image}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                  {image.variables.length > 0 && (
                    <div>
                      <span class="muted small theme-preview-label">Variables</span>
                      <ul class="store-meta-list">
                        {image.variables.map((variable) => (
                          <li key={`${image.id}-${variable.env}`}>
                            <strong>{variable.name}</strong> <span class="mono">{variable.env}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  )}
                </div>
                <div class="theme-dialog-actions">
                  {isInstalled ? (
                    <span class="badge badge-blue">Installed - open it in the image list to edit</span>
                  ) : (
                    <form method="post" action="/admin/images/store/install" class="inline-form">
                      <input type="hidden" name="name" value={image.name} />
                      <input type="hidden" name="egg" value={imageJson(image)} />
                      <button type="submit" class="button button-primary button-small">Install image</button>
                    </form>
                  )}
                  {image.sourceUrl && (
                    <a class="button button-small" href={image.sourceUrl} target="_blank" rel="noreferrer">Source</a>
                  )}
                  <a class="button button-small" href="/admin/images">Installed images</a>
                </div>
              </dialog>
            );
          })}
        </>
      )}
      <script dangerouslySetInnerHTML={{ __html: STORE_SCRIPT }} />
    </Layout>
  );
}
