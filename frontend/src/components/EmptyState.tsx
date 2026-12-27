type EmptyStateProps = { title: string; description: string; action?: { label: string; href: string } };

export function EmptyState({ title, description, action }: EmptyStateProps) {
  return (
    <div class="empty-state">
      <h2>{title}</h2>
      <p class="muted">{description}</p>
      {action && <a class="button" href={action.href}>{action.label}</a>}
    </div>
  );
}
