import { Flash } from '../components/Flash';
import { ThemeCard } from '../components/ThemeCard';
import type { PanelSettings } from '../lib/types';
import type { CommunityResult, CommunityTheme, ThemeListItem } from '../themes/types';

type AdminThemesSectionsProps = {
  settings?: PanelSettings;
  themes: ThemeListItem[];
  community: CommunityResult;
};

type StoreTheme = ThemeListItem | CommunityTheme;

/** Tiny progressive-enhancement layer: native <dialog> modals, no framework. */
const THEME_DIALOG_SCRIPT = `
function setThemePreview(dialog, index) {
  if (!dialog) return;
  var count = Number(dialog.getAttribute('data-preview-count') || 0);
  if (!count) return;
  var next = ((index % count) + count) % count;
  dialog.setAttribute('data-preview-index', String(next));

  var heroImage = dialog.querySelector('.theme-dialog-hero-img');
  var thumbs = dialog.querySelectorAll('.theme-dialog-thumb');
  var source = thumbs[next] ? thumbs[next].getAttribute('data-hero-src') : null;
  if (heroImage && source) heroImage.setAttribute('src', source);

  dialog.querySelectorAll('.theme-dialog-thumb').forEach(function (item, itemIndex) {
    item.classList.toggle('is-active', itemIndex === next);
  });
  dialog.querySelectorAll('.theme-preview-dot').forEach(function (item, itemIndex) {
    item.classList.toggle('is-active', itemIndex === next);
  });
}

document.addEventListener('click', function (event) {
  var target = event.target instanceof Element ? event.target : null;
  if (!target) return;

  var opener = target.closest('[data-dialog-open]');
  if (opener) {
    var dialog = document.getElementById(opener.getAttribute('data-dialog-open') || '');
    if (dialog) {
      if (!dialog.open && typeof dialog.showModal === 'function') dialog.showModal();
      else dialog.setAttribute('open', '');
    }
    return;
  }

  var step = target.closest('[data-preview-step]');
  if (step) {
    var stepDialog = step.closest('dialog');
    var current = Number(stepDialog ? stepDialog.getAttribute('data-preview-index') : 0);
    setThemePreview(stepDialog, current + Number(step.getAttribute('data-preview-step') || 0));
    return;
  }

  var dot = target.closest('[data-preview-go]');
  if (dot) {
    setThemePreview(dot.closest('dialog'), Number(dot.getAttribute('data-preview-go') || 0));
    return;
  }

  var thumb = target.closest('[data-hero-src]');
  if (thumb) {
    var thumbDialog = thumb.closest('dialog');
    var thumbList = thumbDialog ? thumbDialog.querySelectorAll('.theme-dialog-thumb') : [];
    setThemePreview(thumbDialog, Array.prototype.indexOf.call(thumbList, thumb));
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
`;

function displayName(theme: StoreTheme): string {
  return theme.info?.name || theme.name;
}

function fullDescription(theme: StoreTheme): string {
  return theme.info?.longDescription || theme.info?.description || theme.description || 'No description supplied.';
}

function themeMeta(theme: StoreTheme): string {
  const author = theme.info?.author || theme.author || 'Unknown author';
  const version = theme.info?.version || theme.version || '1.0';
  return `${author} · v${version}`;
}

function hero(theme: StoreTheme) {
  const name = displayName(theme);
  const multiple = theme.imageUrls.length > 1;
  return (
    <div class="theme-dialog-hero">
      {theme.coverUrl ? (
        <img class="theme-dialog-hero-img" src={theme.coverUrl} alt={`${name} preview`} />
      ) : (
        <div class="theme-dialog-hero-placeholder" aria-hidden="true">{name.slice(0, 1)}</div>
      )}
      {multiple && (
        <>
          <button type="button" class="theme-preview-arrow theme-preview-prev" data-preview-step="-1" aria-label="Previous preview">
            ‹
          </button>
          <button type="button" class="theme-preview-arrow theme-preview-next" data-preview-step="1" aria-label="Next preview">
            ›
          </button>
          <div class="theme-preview-dots">
            {theme.imageUrls.map((_, index) => (
              <button
                type="button"
                class={`theme-preview-dot${index === 0 ? ' is-active' : ''}`}
                data-preview-go={index}
                aria-label={`Show preview ${index + 1}`}
              />
            ))}
          </div>
        </>
      )}
      <div class="theme-dialog-hero-copy">
        <span class="badge badge-glass">{theme.mode}</span>
        <h3>{name}</h3>
        <span class="theme-dialog-meta">{themeMeta(theme)}</span>
      </div>
      <button type="button" class="theme-dialog-close" data-dialog-close aria-label="Close theme details">
        ×
      </button>
    </div>
  );
}

function gallery(theme: StoreTheme) {
  if (theme.imageUrls.length < 2) return null;
  const name = displayName(theme);
  return (
    <div class="theme-preview">
      <span class="muted small theme-preview-label">Preview</span>
      <div class="theme-dialog-thumbs">
        {theme.imageUrls.map((url, index) => (
          <button
            type="button"
            class={`theme-dialog-thumb${index === 0 ? ' is-active' : ''}`}
            data-hero-src={url}
            aria-label={`Show ${name} preview ${index + 1}`}
          >
            <img src={url} alt="" loading="lazy" />
          </button>
        ))}
      </div>
    </div>
  );
}

/**
 * Appearance settings content: installed themes plus the community store.
 * Used by the Appearance tab on the admin Settings page.
 */
export function AdminThemesSections({ settings, themes, community }: AdminThemesSectionsProps) {
  const isSelected = (id: string) =>
    settings?.theme === id || settings?.lightTheme === id || settings?.darkTheme === id;

  return (
    <>
      <div class="theme-layout">
        <section class="card theme-section" id="installed-themes">
          <div class="theme-section-heading">
            <div>
              <h2>Installed themes</h2>
              <p class="muted small">Open a card to preview it or pick a light/dark slot.</p>
            </div>
            <a class="button button-small" href="#community-store">View more</a>
          </div>
          <div class="theme-grid">
            {themes.map((theme) => (
              <ThemeCard
                key={theme.id}
                theme={theme}
                dialogId={`installed-dialog-${theme.id}`}
                selected={isSelected(theme.id)}
              />
            ))}
          </div>

          {themes.map((theme) => {
            return (
              <dialog
                class="theme-dialog"
                id={`installed-dialog-${theme.id}`}
                key={`dialog-${theme.id}`}
                data-preview-count={theme.imageUrls.length}
                data-preview-index="0"
              >
                {hero(theme)}
                <div class="theme-dialog-body">
                  {gallery(theme)}
                  <p class="theme-dialog-description">{fullDescription(theme)}</p>
                </div>
                <div class="theme-dialog-actions">
                  {theme.mode !== 'dark' && (
                    <form method="post" action="/admin/settings/themes" class="inline-form">
                      <input type="hidden" name="action" value="activate" />
                      <input type="hidden" name="lightTheme" value={theme.id} />
                      <button type="submit" class="button button-primary button-small">Use for light</button>
                    </form>
                  )}
                  {theme.mode !== 'light' && (
                    <form method="post" action="/admin/settings/themes" class="inline-form">
                      <input type="hidden" name="action" value="activate" />
                      <input type="hidden" name="darkTheme" value={theme.id} />
                      <button type="submit" class="button button-small">Use for dark</button>
                    </form>
                  )}
                  {theme.origin === 'installed' && (
                    <form method="post" action="/admin/settings/themes" class="inline-form">
                      <input type="hidden" name="action" value="uninstall" />
                      <input type="hidden" name="themeId" value={theme.id} />
                      <button type="submit" class="button button-danger button-small">Uninstall</button>
                    </form>
                  )}
                </div>
              </dialog>
            );
          })}
        </section>

        <section class="card theme-section" id="community-store">
          <div class="theme-section-heading">
            <div>
              <h2>Community themes</h2>
              <p class="muted small">Browse and install packages shared by the community.</p>
            </div>
            <a class="button button-small" href="#installed-themes">Back to installed</a>
          </div>
          {community.error && <Flash message={`Could not load the store: ${community.error}`} />}
          {!community.error && community.themes.length === 0 && (
            <p class="muted small section-spacing">No community themes are indexed yet.</p>
          )}
          <div class="theme-grid">
            {community.themes.map((theme) => (
              <ThemeCard
                key={`community-tile-${theme.id}`}
                theme={theme}
                dialogId={`community-dialog-${theme.id}`}
                installed={themes.some((item) => item.id === theme.id)}
              />
            ))}
          </div>

          {community.themes.map((theme) => {
            const installed = themes.some((item) => item.id === theme.id);
            return (
              <dialog
                class="theme-dialog"
                id={`community-dialog-${theme.id}`}
                key={`community-dialog-${theme.id}`}
                data-preview-count={theme.imageUrls.length}
                data-preview-index="0"
              >
                {hero(theme)}
                <div class="theme-dialog-body">
                  {gallery(theme)}
                  <p class="theme-dialog-description">{fullDescription(theme)}</p>
                </div>
                <div class="theme-dialog-actions">
                  {installed ? (
                    <span class="badge badge-blue">Installed - open it above to activate</span>
                  ) : (
                    <form method="post" action="/admin/settings/themes" class="inline-form">
                      <input type="hidden" name="action" value="install" />
                      <input type="hidden" name="themeId" value={theme.id} />
                      <button type="submit" class="button button-primary button-small">Install</button>
                    </form>
                  )}
                  {theme.sourceUrl && (
                    <a class="button button-small" href={theme.sourceUrl} target="_blank" rel="noreferrer">GitHub</a>
                  )}
                </div>
              </dialog>
            );
          })}
        </section>
      </div>
      <script dangerouslySetInnerHTML={{ __html: THEME_DIALOG_SCRIPT }} />
    </>
  );
}
