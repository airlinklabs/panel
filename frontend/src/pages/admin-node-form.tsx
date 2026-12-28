import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import { buildNodeSetupCommands, type NodeSetupCommand } from '../nodes/setup-commands';
import type { AdminNode, CreatedNode, PanelSettings, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  target?: AdminNode;
  created?: CreatedNode;
  /** Daemon key to show with the setup commands (after create, "Show key" or a key change). */
  setupKey?: string;
  panelUrl?: string;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

const SETUP_SCRIPT = `
(function () {
  document.querySelectorAll('[data-node-setup-tab]').forEach(function (tab) {
    tab.addEventListener('click', function () {
      var name = tab.getAttribute('data-node-setup-tab');
      var scope = tab.closest('[data-node-setup]') || document;
      scope.querySelectorAll('[data-node-setup-tab]').forEach(function (item) {
        item.classList.toggle('active', item === tab);
      });
      scope.querySelectorAll('[data-node-setup-panel]').forEach(function (panel) {
        panel.hidden = panel.getAttribute('data-node-setup-panel') !== name;
      });
    });
  });

  function copied(button) {
    var previous = button.textContent;
    button.textContent = 'Copied!';
    setTimeout(function () { button.textContent = previous; }, 1800);
  }
  function fallbackCopy(text, button) {
    var area = document.createElement('textarea');
    area.value = text;
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);
    area.select();
    try { document.execCommand('copy'); copied(button); } catch (error) {
      button.textContent = 'Select the command manually';
    }
    document.body.removeChild(area);
  }
  document.querySelectorAll('[data-node-setup-copy]').forEach(function (button) {
    button.addEventListener('click', function () {
      var panel = button.closest('[data-node-setup-panel]');
      var code = panel ? panel.querySelector('code') : null;
      if (!code) return;
      var text = code.textContent || '';
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(function () { copied(button); }, function () { fallbackCopy(text, button); });
      } else {
        fallbackCopy(text, button);
      }
    });
  });
})();`;

function SetupCommandsCard({
  commands,
  headline,
  info,
  panelUrl,
  created,
}: {
  commands: NodeSetupCommand[];
  headline: string;
  info: AdminNode | CreatedNode;
  panelUrl: string;
  created?: boolean;
}) {
  return (
    <section class="card section-spacing node-setup-card" data-node-setup id="node-setup">
      <div class="card-heading">
        <div>
          <h2>{headline}</h2>
          <p class="muted small">
            Node #{info.id} · {info.address}:{info.port} · panel {panelUrl}
          </p>
        </div>
      </div>
      <ol class="node-setup-steps">
        <li>Copy the command for the node machine below. It already contains the daemon key of this node.</li>
        <li>
          Run it on the node machine. It downloads the daemon from this panel, writes <code>.env</code> and starts the daemon.
        </li>
        <li>
          Open <a href="/admin/nodes">Nodes</a>. The node shows <strong>Online</strong> when the daemon answers.
        </li>
      </ol>
      <div class="node-setup-tabs" aria-label="Platform">
        {commands.map((command, index) => (
          <button
            type="button"
            class={`admin-tab${index === 0 ? ' active' : ''}`}
            data-node-setup-tab={command.id}
            key={command.id}
          >
            {command.label}
          </button>
        ))}
      </div>
      {commands.map((command, index) => (
        <div class="node-setup-panel" data-node-setup-panel={command.id} hidden={index !== 0} key={`panel-${command.id}`}>
          <p class="muted small">{command.hint}</p>
          <pre class="node-setup-code mono"><code>{command.command}</code></pre>
          <div class="node-setup-actions">
            <button type="button" class="button button-primary button-small" data-node-setup-copy>Copy command</button>
            <span class="muted small">The command contains the node key. Keep it secret.</span>
          </div>
        </div>
      ))}
      <p class="muted small">
        {created
          ? 'You can view this key and get a new install command later on the Edit node page.'
          : 'After you change the key, run this command again on the node, or update key= in its .env file and restart the daemon. Run the same command again at any time to update the node to the newest daemon build served by the panel.'}
      </p>
    </section>
  );
}

export function AdminNodeFormPage({
  user,
  target,
  created,
  setupKey,
  panelUrl = '',
  settings,
  path,
  notice,
  error,
}: Props) {
  const editing = Boolean(target);
  const action = target ? `/admin/nodes/${target.id}/edit` : '/admin/nodes/create';
  const info = created ?? target;
  const activeKey = setupKey ?? created?.key;
  const commands = info && activeKey
    ? buildNodeSetupCommands({
        panelUrl,
        id: info.id,
        name: info.name,
        address: info.address,
        port: info.port,
        sftpPort: info.sftpPort,
        key: activeKey,
      })
    : [];

  return (
    <Layout title={editing ? 'Edit node' : 'Create node'} user={user} settings={settings} path={path}>
      <PageHeader
        title={editing ? 'Edit node' : 'Create node'}
        subtitle={editing
          ? 'Update daemon connection details, the daemon key and allocated ports.'
          : created
            ? 'Node registered. Copy the install command below and run it on the node machine.'
            : 'Register a daemon node. The install command with its API key appears after you create it.'}
        action={{ label: 'Back to nodes', href: '/admin/nodes' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {created && commands.length > 0 && (
        <SetupCommandsCard
          commands={commands}
          headline={`Install the daemon for ${created.name}`}
          info={created}
          panelUrl={panelUrl}
          created
        />
      )}

      {editing && target && (
        <section class="card section-spacing">
          <div class="card-heading">
            <div>
              <h2>Daemon key</h2>
              <p class="muted small">
                The daemon on the node sends this key with every request. The install command below writes it into the
                node's <code>.env</code>. Change the key here if it leaked or you move the node to a new machine.
                After a change, run the new install command or update <code>key=</code> in the node's <code>.env</code>{' '}
                and restart the daemon. The node shows Offline until then.
              </p>
            </div>
          </div>
          {!setupKey && (
            <form method="post" action={`/admin/nodes/${target.id}/setup`} class="node-key-show">
              <button type="submit" class="button">Show key and install command</button>
              <span class="muted small"> Shows the current key and rebuilds the install command.</span>
            </form>
          )}
          {setupKey && (
            <div class="node-key-box">
              <span class="muted small">Key of this node (keep it secret):</span>
              <pre class="node-setup-code mono"><code>{setupKey}</code></pre>
            </div>
          )}
          <div class="node-key-actions section-spacing">
            <form
              method="post"
              action={`/admin/nodes/${target.id}/key`}
              data-confirm="Generate a new key? The node goes offline until its daemon uses the new key."
            >
              <input type="hidden" name="action" value="regenerate" />
              <button type="submit" class="button button-small">Generate new key</button>
            </form>
            <form method="post" action={`/admin/nodes/${target.id}/key`} class="node-key-form">
              <input type="hidden" name="action" value="custom" />
              <label>
                <span class="muted small">Or set your own key</span>
                <input
                  name="key"
                  type="text"
                  minlength={16}
                  maxlength={128}
                  pattern="[A-Za-z0-9._-]{16,128}"
                  placeholder="16 to 128 letters, digits, . _ -"
                  required
                  spellcheck={false}
                  autocomplete="off"
                />
              </label>
              <button type="submit" class="button button-small">Use this key</button>
            </form>
          </div>
        </section>
      )}

      {editing && target && setupKey && commands.length > 0 && (
        <SetupCommandsCard
          commands={commands}
          headline="Install command"
          info={target}
          panelUrl={panelUrl}
        />
      )}

      <form method="post" action={action} class="card form-card section-spacing">
        <div class="form-grid">
          <label>
            Name
            <input name="name" type="text" minlength={3} maxlength={50} value={target?.name ?? ''} required />
          </label>
          <label>
            IP address
            <input name="address" type="text" value={target?.address ?? '127.0.0.1'} required />
            <span class="muted small">Use localhost, an IPv4 address or a hostname.</span>
          </label>
          <label>
            Daemon port
            <input name="port" type="number" min="1025" max="65535" value={target?.port ?? 3002} required />
            <span class="muted small">The daemon listens here. Keep the default unless the port is taken.</span>
          </label>
        </div>

        <details class="advanced-fields">
          <summary>Advanced options <small>(capacity limits, allocated ports)</small></summary>
          <div class="advanced-fields-body">
            <div class="form-grid">
              <label>
                RAM (GB)
                <input name="ram" type="number" min="1" value={target?.ram ?? 1} required />
              </label>
              <label>
                Disk (GB)
                <input name="disk" type="number" min="1" value={target?.disk ?? 1} required />
              </label>
              <label>
                CPU
                <input name="cpu" type="number" min="1" value={target?.cpu ?? 1} required />
              </label>
            </div>

            {editing && (
              <label>
                Allocated ports
                <input
                  name="allocatedPorts"
                  type="text"
                  value={(target?.allocatedPorts ?? []).join(', ')}
                  placeholder="25565, 25570-25575"
                />
                <span class="muted small">Separate single ports or ranges with commas. In-use ports cannot be removed.</span>
              </label>
            )}
          </div>
        </details>

        <div class="form-actions section-spacing">
          <button type="submit" class="button button-primary">{editing ? 'Update node' : 'Create node'}</button>
          <a class="button" href="/admin/nodes">Cancel</a>
        </div>
      </form>
      <script dangerouslySetInnerHTML={{ __html: SETUP_SCRIPT }} />
    </Layout>
  );
}
