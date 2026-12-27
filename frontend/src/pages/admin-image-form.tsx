import { Flash } from '../components/Flash';
import { iconFromMeta } from '../images/game-covers';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { AdminImage, PanelSettings, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  target?: AdminImage;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

function prettyJson(value: string | null | undefined, fallback: string): string {
  const source = value && value.trim() ? value : fallback;
  try {
    return JSON.stringify(JSON.parse(source), null, 2);
  } catch {
    // config_files may be a raw file body rather than JSON; keep it verbatim.
    return source;
  }
}

const TAB_SCRIPT = `
(function () {
  var buttons = document.querySelectorAll('[data-image-tab]');
  var panels = document.querySelectorAll('[data-image-panel]');
  function activate(name) {
    buttons.forEach(function (button) {
      var active = button.getAttribute('data-image-tab') === name;
      button.classList.toggle('active', active);
    });
    panels.forEach(function (panel) {
      panel.hidden = panel.getAttribute('data-image-panel') !== name;
    });
  }
  buttons.forEach(function (button) {
    button.addEventListener('click', function () {
      activate(button.getAttribute('data-image-tab'));
    });
  });
  activate('general');
})();`;

export function AdminImageFormPage({ user, target, settings, path, notice, error }: Props) {
  const editing = Boolean(target);
  const action = target ? `/admin/images/${target.id}/edit` : '/admin/images/create';
  const title = editing ? (target?.name || 'Edit image') : 'New image';

  return (
    <Layout title={title} user={user} settings={settings} path={path}>
      <PageHeader
        title={title}
        subtitle={editing
          ? 'Edit the template used when a server is created.'
          : 'Create an empty image, then add Docker images and variables below.'}
        action={{ label: 'Back to images', href: '/admin/images' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      <form method="post" action={action} class="card image-form section-spacing">
        <div class="admin-tabs">
          <button type="button" class="admin-tab active" data-image-tab="general">General</button>
          <button type="button" class="admin-tab" data-image-tab="docker">Docker Images</button>
          <button type="button" class="admin-tab" data-image-tab="variables">Variables</button>
          <button type="button" class="admin-tab" data-image-tab="install">Install Script</button>
          <button type="button" class="admin-tab" data-image-tab="advanced">Advanced JSON</button>
        </div>

        <div data-image-panel="general" class="image-panel">
          <div class="form-grid">
            <label>
              Name <span class="required">*</span>
              <input name="name" type="text" value={target?.name ?? ''} placeholder="e.g. Minecraft Java" required />
            </label>
            <label>
              Author
              <input name="author" type="text" value={target?.author ?? ''} placeholder="e.g. github.com/you" />
            </label>
            <label>
              Author name
              <input name="authorName" type="text" value={target?.authorName ?? ''} placeholder="Your name" />
            </label>
            <label>
              Stop command
              <input name="stop" type="text" value={target?.stop ?? 'stop'} placeholder="stop" />
            </label>
            <label class="form-span">
              Startup command <span class="required">*</span>
              <input
                name="startup"
                type="text"
                value={target?.startup ?? ''}
                placeholder="java -Xms128M -Xmx{{SERVER_MEMORY}}M -jar {{SERVER_JARFILE}}"
                required
              />
              <span class="muted small">Use {'{{VARIABLE_NAME}}'} to reference egg variables.</span>
            </label>
            <label class="form-span">
              Startup done signal
              <input name="startup_done" type="text" value={target?.startup_done ?? ''} placeholder="e.g. For help, type" />
              <span class="muted small">Text in the server output that marks the end of startup.</span>
            </label>
            <label class="form-span">
              Description
              <textarea name="description" rows={3} placeholder="What does this image run?">{target?.description ?? ''}</textarea>
            </label>
            <label class="form-span">
              Cover picture URL <span class="muted">(optional)</span>
              <input name="icon" type="text" value={iconFromMeta(target?.meta) ?? ''} placeholder="Leave empty to use the built-in cover for this game" />
              <span class="muted small">Known games get a real cover picture from the bundled game list.</span>
            </label>
          </div>
        </div>

        <div data-image-panel="docker" class="image-panel" hidden={true}>
          <h2>Docker images</h2>
          <p class="muted small">
            Map a display label to a Docker image. A map or an array of single-key objects both work.
          </p>
          <label>
            Docker image JSON
            <textarea name="dockerImages" rows={12} spellcheck={false} class="mono">
              {prettyJson(target?.dockerImages, '[]')}
            </textarea>
          </label>
          <pre class="json-example">{`[\n  { "Java 21": "eclipse-temurin:21-jdk-jammy" }\n]`}</pre>
        </div>

        <div data-image-panel="variables" class="image-panel" hidden={true}>
          <h2>Egg variables</h2>
          <p class="muted small">
            Variables are injected as environment variables. <code>env_variable</code> is the name used
            in the startup command.
          </p>
          <label>
            Variables JSON
            <textarea name="variables" rows={14} spellcheck={false} class="mono">
              {prettyJson(target?.variables, '[]')}
            </textarea>
          </label>
        </div>

        <div data-image-panel="install" class="image-panel" hidden={true}>
          <h2>Installation script</h2>
          <p class="muted small">
            The daemon runs this script when a server is first installed. v2 stores it but does not
            execute install scripts itself yet.
          </p>
          <label>
            Scripts JSON
            <textarea name="scripts" rows={16} spellcheck={false} class="mono">
              {prettyJson(target?.scripts, '{}')}
            </textarea>
          </label>
        </div>

        <div data-image-panel="advanced" class="image-panel" hidden={true}>
          <h2>Advanced JSON</h2>
          <p class="muted small">
            These fields are preserved from imported eggs. Edit them only when you need to change
            metadata, config files or the original feature flags.
          </p>
          <div class="form-grid">
            <label>
              Meta JSON
              <textarea name="meta" rows={8} spellcheck={false} class="mono">
                {prettyJson(target?.meta, '{"version":"AL_V1"}')}
              </textarea>
            </label>
            <label>
              Info JSON
              <textarea name="info" rows={8} spellcheck={false} class="mono">
                {prettyJson(target?.info, '{"features":[]}')}
              </textarea>
            </label>
            <label class="form-span">
              Config files JSON
              <textarea name="config_files" rows={8} spellcheck={false} class="mono">
                {prettyJson(target?.config_files, '{}')}
              </textarea>
            </label>
          </div>
        </div>

        <div class="form-actions section-spacing">
          <button type="submit" class="button button-primary">{editing ? 'Save changes' : 'Create image'}</button>
          {editing && <a class="button" href={`/api/images/${target?.id}/export`}>Export egg JSON</a>}
          <a class="button" href="/admin/images">Cancel</a>
        </div>
      </form>
      <script dangerouslySetInnerHTML={{ __html: TAB_SCRIPT }} />
    </Layout>
  );
}
