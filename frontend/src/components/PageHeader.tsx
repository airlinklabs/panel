type PageHeaderAction = { label: string; href?: string; primary?: boolean; id?: string; button?: boolean };

type PageHeaderProps = {
  title: string;
  subtitle?: string;
  /** `action` is kept for older screens; new screens can pass several actions. */
  action?: PageHeaderAction;
  actions?: PageHeaderAction[];
};

export function PageHeader({ title, subtitle, action, actions }: PageHeaderProps) {
  const items = actions ?? (action ? [action] : []);
  return (
    <div class="page-header">
      <div>
        <h1>{title}</h1>
        {subtitle && <p class="muted">{subtitle}</p>}
      </div>
      {items.length > 0 && (
        <div class="page-actions">
          {items.map((item) => (
            item.button ? (
              <button type="button" id={item.id} class={item.primary ? 'button button-primary' : 'button'} key={item.label}>
                {item.label}
              </button>
            ) : (
              <a class={item.primary ? 'button button-primary' : 'button'} href={item.href} key={`${item.label}-${item.href}`}>
                {item.label}
              </a>
            )
          ))}
        </div>
      )}
    </div>
  );
}
