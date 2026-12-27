import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, ServerCreationCatalog, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  mode: 'user' | 'admin';
  catalog: ServerCreationCatalog;
  settings?: PanelSettings;
  path?: string;
  notice?: string;
  error?: string;
};

/** Keeps the classic stepper behavior from the v1 create-server screen. */
const CREATE_SERVER_SCRIPT = `
(function () {
  var dataEl = document.getElementById('server-catalog-data');
  var form = document.getElementById('create-server-form');
  if (!dataEl || !form) return;
  var catalog = {};
  try { catalog = JSON.parse(dataEl.textContent || '{}'); } catch (e) { return; }

  function byId(list, id) {
    list = list || [];
    for (var i = 0; i < list.length; i++) {
      if (String(list[i].id) === String(id)) return list[i];
    }
    return null;
  }

  function setOptions(select, options, placeholder, autoFirst) {
    if (!select) return;
    select.innerHTML = '';
    var first = document.createElement('option');
    first.value = '';
    first.textContent = placeholder;
    first.disabled = !autoFirst;
    first.selected = true;
    select.appendChild(first);
    for (var i = 0; i < options.length; i++) {
      var option = document.createElement('option');
      option.value = options[i].value;
      option.textContent = options[i].label;
      select.appendChild(option);
    }
    if (autoFirst && options.length > 0) {
      select.value = options[0].value;
    }
    select.disabled = options.length === 0;
  }

  var nodeSelect = document.getElementById('nodeId');
  var imageSelect = document.getElementById('imageId');
  var dockerSelect = document.getElementById('dockerImage');
  var portSelect = document.getElementById('port');
  var variablesBox = document.getElementById('variables-box');
  var variablesHidden = document.getElementById('variables-json');

  function renderVariables(variables) {
    if (!variablesBox) return;
    variablesBox.innerHTML = '';
    variables = variables || [];
    variablesBox.hidden = variables.length === 0;
    for (var i = 0; i < variables.length; i++) {
      var variable = variables[i];
      var label = document.createElement('label');
      var title = document.createElement('span');
      title.textContent = variable.name + (variable.required ? ' *' : '');
      label.appendChild(title);
      if (variable.description) {
        var description = document.createElement('span');
        description.className = 'muted small';
        description.textContent = variable.description;
        label.appendChild(description);
      }
      var input = document.createElement('input');
      input.type = variable.fieldType === 'number' ? 'number' : 'text';
      input.value = variable.defaultValue || '';
      input.required = !!variable.required;
      input.setAttribute('data-variable-env', variable.env || '');
      label.appendChild(input);
      variablesBox.appendChild(label);
    }
  }

  function updateDocker() {
    var image = byId(catalog.images, imageSelect.value);
    var preview = document.getElementById('imagePreview');
    if (preview) {
      if (image && image.icon) {
        preview.src = image.icon;
        preview.hidden = false;
      } else {
        preview.hidden = true;
        preview.removeAttribute('src');
      }
    }
    var variants = image ? image.dockerVariants : [];
    setOptions(dockerSelect, (variants || []).map(function (variant) {
      return { value: variant.label, label: variant.label + ' - ' + variant.image };
    }), variants && variants.length ? 'Default variant' : 'Select an image first', true);
    renderVariables(image ? image.variables : []);
  }

  function updatePorts() {
    if (!portSelect) return;
    var node = byId(catalog.nodes, nodeSelect.value);
    var freePorts = node ? node.freePorts : [];
    setOptions(portSelect, (freePorts || []).map(function (port) {
      return { value: port + ':' + port, label: node.address + ':' + port };
    }), freePorts && freePorts.length ? 'Automatic (first free port)' : 'No ports available', false);
  }

  function collectVariables() {
    if (!variablesHidden || !variablesBox) return;
    var values = [];
    var inputs = variablesBox.querySelectorAll('input[data-variable-env]');
    for (var i = 0; i < inputs.length; i++) {
      var env = inputs[i].getAttribute('data-variable-env');
      if (!env) continue;
      values.push({ env_variable: env, env: env, value: inputs[i].value });
    }
    variablesHidden.value = JSON.stringify(values);
  }

  nodeSelect.addEventListener('change', updatePorts);
  imageSelect.addEventListener('change', updateDocker);
  form.addEventListener('submit', async function (event) {
    collectVariables();
    event.preventDefault();
    var ok = await window.modal.confirm('Create this server? It will be queued for provisioning.');
    if (ok) form.submit();
  });

  document.querySelectorAll('[data-stepper]').forEach(function (button) {
    button.addEventListener('click', function () {
      var input = document.getElementById(button.getAttribute('data-target'));
      if (!input) return;
      var step = Number(button.getAttribute('data-step') || 1);
      var min = Number(button.getAttribute('data-min') || input.min || 0);
      var max = Number(button.getAttribute('data-max') || input.max || 999999);
      var next = Number(input.value) || min;
      next = button.getAttribute('data-action') === 'inc' ? next + step : next - step;
      input.value = String(Math.min(max, Math.max(min, next)));
    });
  });

  updateDocker();
  updatePorts();
})();`;

function startingValue(preferred: number, min: number, max: number): number {
  return Math.min(Math.max(preferred, min), max);
}

function claimMessage(reason: ServerCreationCatalog['reason']): string {
  if (reason === 'SERVER_CREATION_DISABLED') {
    return 'An admin has not enabled server creation for users yet.';
  }
  if (reason === 'SERVER_LIMIT_REACHED') {
    return 'You have reached your server limit. Ask an admin for a higher limit.';
  }
  return 'Server creation is unavailable.';
}

export function CreateServerPage({ user, mode, catalog, settings, path, notice, error }: Props) {
  const admin = mode === 'admin';
  const limits = catalog.limits;
  const memory = startingValue(admin ? 1024 : 512, 128, limits.maxMemory);
  const cpu = startingValue(100, 50, limits.maxCpu);
  const storage = startingValue(admin ? 20 : 5, 1, limits.maxStorage);
  const catalogJson = JSON.stringify(catalog).replace(/</g, '\\u003c');
  const action = admin ? '/admin/servers/create' : '/create-server';

  return (
    <Layout title="Create server" user={user} settings={settings} path={path}>
      <PageHeader
        title="Create a server"
        subtitle={admin
          ? 'Create a server record for any panel user. Daemon provisioning is wired up in phase 5.'
          : 'Choose an image, a node and the resources for your new server.'}
        action={{ label: admin ? 'Back to admin' : 'Back to dashboard', href: admin ? '/admin' : '/dashboard' }}
      />
      <Flash message={notice} kind="success" />
      <Flash message={error} />

      {!admin && !catalog.canCreate ? (
        <section class="card">
          <h2>Server creation is unavailable</h2>
          <p class="muted section-spacing">{claimMessage(catalog.reason)}</p>
          <a class="button section-spacing" href="/dashboard">Back to dashboard</a>
        </section>
      ) : (
        <form id="create-server-form" method="post" action={action} class="card form-card server-form section-spacing">
          <script id="server-catalog-data" type="application/json" dangerouslySetInnerHTML={{ __html: catalogJson }} />

          <h2>What do you want to run?</h2>
          <div class="form-grid">
            <label class="form-span">
              Name <span class="required">*</span>
              <input name="name" type="text" maxlength={64} placeholder="My server" required />
            </label>
            <label>
              Node <span class="required">*</span>
              <select id="nodeId" name="nodeId" required>
                <option value="">Select a node</option>
                {catalog.nodes.map((node) => (
                  <option value={node.id} key={node.id}>
                    {node.name} - {node.address} ({node.freePorts.length} free port{node.freePorts.length === 1 ? '' : 's'})
                  </option>
                ))}
              </select>
            </label>
            <label>
              Image <span class="required">*</span>
              <select id="imageId" name="imageId" required>
                <option value="">Select an image</option>
                {catalog.images.map((image) => (
                  <option value={image.id} key={image.id}>{image.name}</option>
                ))}
              </select>
              <img id="imagePreview" class="image-preview" alt="" hidden={true} />
            </label>
          </div>

          <details class="advanced-fields">
            <summary>Advanced options <small>(description, resources, docker variant)</small></summary>
            <div class="advanced-fields-body">
              {admin && (
                <label>
                  Owner
                  <select name="ownerId">
                    {catalog.users.map((owner) => (
                      <option value={owner.id} selected={owner.id === user.id} key={owner.id}>
                        {owner.username || owner.email}
                      </option>
                    ))}
                  </select>
                </label>
              )}
              <label>
                Description <span class="muted">(optional)</span>
                <input name="description" type="text" maxlength={128} placeholder="What is this for?" />
              </label>
              <label>
                Docker variant
                <select id="dockerImage" name="dockerImage">
                  <option value="">Default variant</option>
                </select>
                <span class="muted small">The image's first variant is used when this is left on default.</span>
              </label>
              {admin && (
                <label>
                  Port
                  <select id="port" name="port">
                    <option value="">Automatic (first free port)</option>
                  </select>
                  <span class="muted small">Only free, allocated ports on the selected node are shown.</span>
                </label>
              )}

              <h2>Resources</h2>
              <div class="form-grid">
                <label>
                  RAM (MB)
                  <div class="stepper">
                    <button type="button" class="stepper-btn" data-stepper data-action="dec" data-target="Memory" data-min="128" aria-label="Decrease memory">−</button>
                    <input id="Memory" name="Memory" type="number" min="128" max={limits.maxMemory} value={memory} required />
                    <button type="button" class="stepper-btn" data-stepper data-action="inc" data-target="Memory" data-step="128" data-max={limits.maxMemory} aria-label="Increase memory">+</button>
                  </div>
                  <span class="muted small">Maximum {limits.maxMemory} MB</span>
                </label>
                <label>
                  CPU (%)
                  <div class="stepper">
                    <button type="button" class="stepper-btn" data-stepper data-action="dec" data-target="Cpu" data-min="50" data-step="50" aria-label="Decrease CPU">−</button>
                    <input id="Cpu" name="Cpu" type="number" min="50" max={limits.maxCpu} value={cpu} required />
                    <button type="button" class="stepper-btn" data-stepper data-action="inc" data-target="Cpu" data-step="50" data-max={limits.maxCpu} aria-label="Increase CPU">+</button>
                  </div>
                  <span class="muted small">50% = half a core. Maximum {limits.maxCpu}%</span>
                </label>
                <label>
                  Storage (GB)
                  <div class="stepper">
                    <button type="button" class="stepper-btn" data-stepper data-action="dec" data-target="Storage" data-min="1" aria-label="Decrease storage">−</button>
                    <input id="Storage" name="Storage" type="number" min="1" max={limits.maxStorage} value={storage} required />
                    <button type="button" class="stepper-btn" data-stepper data-action="inc" data-target="Storage" data-max={limits.maxStorage} aria-label="Increase storage">+</button>
                  </div>
                  <span class="muted small">Maximum {limits.maxStorage} GB</span>
                </label>
              </div>

              {admin && (
                <>
                  <h2>Variables</h2>
                  <p class="muted small">Values override the defaults stored in the selected image.</p>
                  <div id="variables-box" class="form-grid" hidden={true} />
                  <input id="variables-json" name="variables" type="hidden" value="[]" />
                  <label class="checkbox-row">
                    <input name="allowStartupEdit" type="checkbox" value="true" />
                    <span><strong>Allow startup edit</strong> Let users change this server's startup command.</span>
                  </label>
                </>
              )}
            </div>
          </details>

          <p class="muted small section-spacing">
            {admin
              ? 'The server record is created immediately. Install scripts and container provisioning still run from the legacy daemon worker until the v2 daemon client is ported.'
              : `You are using ${limits.currentServers} of ${limits.serverLimit ?? 'unlimited'} servers.`}
          </p>

          <div class="form-actions section-spacing">
            <button type="submit" class="button button-primary">Create server</button>
            <a class="button" href={admin ? '/admin' : '/dashboard'}>Cancel</a>
          </div>
        </form>
      )}
      <script dangerouslySetInnerHTML={{ __html: CREATE_SERVER_SCRIPT }} />
    </Layout>
  );
}
