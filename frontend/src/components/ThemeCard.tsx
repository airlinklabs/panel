import type { CommunityTheme, ThemeListItem } from '../themes/types';

type ThemeCardProps = {
  theme: ThemeListItem | CommunityTheme;
  dialogId: string;
  /** Active in light/dark settings - adds the green border and check mark. */
  selected?: boolean;
  /** Community theme that has already been installed. */
  installed?: boolean;
};

/** Full-bleed preview card: image reaches the border, details sit at the bottom. */
export function ThemeCard({ theme, dialogId, selected = false, installed = false }: ThemeCardProps) {
  const name = theme.info?.name || theme.name;
  const description = theme.info?.description || theme.description || 'No description supplied.';
  const badge = installed
    ? { label: 'Installed', className: 'badge-blue' }
    : { label: theme.mode, className: 'badge-glass' };

  return (
    <button
      type="button"
      class={`card theme-card theme-tile${selected ? ' theme-card-selected' : ''}`}
      data-dialog-open={dialogId}
      aria-label={`Open ${name} details`}
    >
      <span class="theme-card-cover">
        {theme.coverUrl ? (
          <img src={theme.coverUrl} alt="" loading="lazy" />
        ) : (
          <span class="theme-cover-placeholder" aria-hidden="true">{name.slice(0, 1)}</span>
        )}
      </span>
      <span class="theme-card-shade" aria-hidden="true" />
      {selected && <span class="theme-card-check" aria-label="Active theme">✓</span>}
      <span class="theme-card-info">
        <span class="theme-card-name">{name}</span>
        <span class="theme-card-meta">
          <span class={`badge ${badge.className}`}>{badge.label}</span>
          <span class="theme-card-desc">{description}</span>
        </span>
      </span>
    </button>
  );
}
