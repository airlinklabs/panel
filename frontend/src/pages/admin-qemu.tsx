import { config } from '../config';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type { PanelSettings, SessionUser } from '../lib/types';

type Props = {
  user: SessionUser;
  settings?: PanelSettings;
  path?: string;
};

const QEMU_SCRIPT = `(function () {
  var API = window.__AIRLINK_API_BASE__ || '';
  var root = document.getElementById('qemu-root');
  if (!root) return;
  var state = { nodes: [], data: {} };

  function esc(value) {
    return String(value === null || value === undefined ? '' : value)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }
  function formatBytes(value) {
    var amount = Number(value || 0);
    if (!amount) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB', 'TB'];
    var i = 0;
    while (amount >= 1024 && i < units.length - 1) { amount /= 1024; i++; }
    return amount.toFixed(i === 0 ? 0 : 1) + ' ' + units[i];
  }
  function notify(kind, title, message) {
    if (window.notifications && window.notifications.push) {
      window.notifications.push({ kind: kind, title: title, message: message });
    } else if (window.modal && window.modal.alert) {
      window.modal.alert(esc(title) + (message ? '<br>' + esc(message) : ''));
    }
  }
  function ask(message, value) {
    if (window.modal && window.modal.prompt) return window.modal.prompt(message, value || '');
    return Promise.resolve(window.prompt(message, value || ''));
  }
  function confirmAction(message) {
    if (window.modal && window.modal.confirm) return window.modal.confirm(message);
    return Promise.resolve(window.confirm(message));
  }
  function api(method, path, body) {
    var options = { method: method, credentials: 'include', cache: 'no-store', headers: {} };
    if (body !== undefined) {
      options.headers['Content-Type'] = 'application/json';
      options.body = JSON.stringify(body);
    }
    return fetch(API + path, options).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        if (!response.ok) {
          var message = data && data.error ? data.error : 'Request failed (' + response.status + ')';
          throw new Error(message);
        }
        return data && data.data !== undefined ? data.data : data;
      });
    });
  }
  function fail(error) {
    notify('error', 'QEMU', error && error.message ? error.message : 'Request failed.');
  }

  function render() {
    if (!state.nodes.length) {
      root.innerHTML = '<section class="card"><p class="muted">No nodes configured yet.</p></section>';
      return;
    }
    var html = '';
    state.nodes.forEach(function (node) {
      var data = state.data[node.id];
      var info = node.info || {};
      var enabled = node.online && node.enabled;
      html += '<section class="card section-spacing" data-node-card="' + node.id + '">';
      html += '<div class="card-heading"><div><h2>' + esc(node.name) + ' <span class="muted small">#' + node.id + ' · ' + esc(node.address) + ':' + esc(node.port) + '</span></h2>';
      html += '<p class="muted small">' + esc(info.message || node.error || '') + '</p></div>';
      html += '<span class="badge ' + (enabled ? 'badge-ready' : 'badge-suspended') + '">' + (enabled ? 'QEMU enabled' : node.online ? 'QEMU disabled' : 'Offline') + '</span></div>';
      if (!enabled) {
        html += '<p class="muted small">' + (node.online
          ? 'Add <code>qemu=true</code> to the daemon config (or set QEMU=true) and restart this node to enable its disk pool and virtual machines.'
          : 'The daemon for this node is not reachable.') + '</p></section>';
        return;
      }
      html += '<dl class="stats-grid"><div><dt>Pool files</dt><dd>' + esc(info.diskCount || 0) + '</dd></div>';
      html += '<div><dt>Pool size</dt><dd>' + formatBytes(info.totalBytes) + '</dd></div>';
      html += '<div><dt>VMs</dt><dd>' + esc(info.vmCount || 0) + ' (' + esc(info.runningVms || 0) + ' running)</dd></div>';
      html += '<div><dt>Binaries</dt><dd>' + (info.qemuSystem && info.qemuImg ? 'QEMU ready' : 'QEMU missing') + ' · ' + (info.seedTool ? esc(info.seedTool) : 'no Cloud-Init tool') + '</dd></div></dl>';
      if (!data) {
        html += '<p class="muted small section-spacing">Loading node data...</p></section>';
        return;
      }
      var vms = data.vms.vms || [];
      var files = data.pool.files || [];
      var isos = files.filter(function (file) { return file.kind === 'iso'; });

      html += '<h3 class="section-spacing">Virtual machines</h3>';
      html += '<div class="table-wrap"><table class="table admin-table"><thead><tr><th>Name</th><th>Resources</th><th>Disk</th><th>SSH</th><th>Status</th><th>Actions</th></tr></thead><tbody>';
      if (!vms.length) {
        html += '<tr><td colspan="6" class="muted">No virtual machines on this node yet.</td></tr>';
      }
      vms.forEach(function (vm) {
        html += '<tr><td><strong>' + esc(vm.name) + '</strong>' + (vm.cloudInit ? '<span class="cell-sub">Cloud-Init</span>' : '') + (vm.warnings && vm.warnings.length ? '<span class="cell-sub">' + esc(vm.warnings.join(' ')) + '</span>' : '') + '</td>';
        html += '<td>' + esc(vm.cpus) + ' vCPU · ' + esc(vm.memoryMb) + ' MB</td>';
        html += '<td>' + esc(vm.disk) + (vm.iso ? '<span class="cell-sub">ISO: ' + esc(vm.iso) + '</span>' : '') + '</td>';
        html += '<td>' + (vm.sshPort ? esc(vm.sshPort) : '-') + '</td>';
        html += '<td><span class="badge ' + (vm.running ? 'badge-ready' : 'badge-suspended') + '">' + (vm.running ? 'Running' : 'Stopped') + '</span></td>';
        html += '<td><div class="row-actions">';
        if (vm.running) {
          html += '<button type="button" class="button button-small" data-vm-action="stop" data-node="' + node.id + '" data-vm="' + esc(vm.id) + '">Stop</button>';
        } else {
          html += '<button type="button" class="button button-small button-primary" data-vm-action="start" data-node="' + node.id + '" data-vm="' + esc(vm.id) + '">Start</button>';
        }
        html += '<button type="button" class="button button-small" data-vm-logs="' + esc(vm.id) + '" data-node="' + node.id + '">Logs</button>';
        html += '<button type="button" class="button button-small button-danger" data-vm-delete="' + esc(vm.id) + '" data-node="' + node.id + '" data-name="' + esc(vm.name) + '">Delete</button>';
        html += '</div></td></tr>';
      });
      html += '</tbody></table></div>';

      html += '<h3 class="section-spacing">Create virtual machine</h3>';
      html += '<form class="card form-card" data-vm-create="' + node.id + '">';
      html += '<div class="form-grid">';
      html += '<label>Name<input name="name" type="text" required placeholder="ubuntu-web" /></label>';
      html += '<label>vCPUs<input name="cpus" type="number" min="1" max="128" value="2" /></label>';
      html += '<label>Memory (MB)<input name="memoryMb" type="number" min="128" step="128" value="2048" /></label>';
      html += '<label>Disk size (GB)<input name="diskGb" type="number" min="1" max="4096" value="10" /></label>';
      html += '<label>SSH port forward<span class="muted small">Optional host port that is forwarded to VM port 22.</span><input name="sshPort" type="number" min="1" max="65535" placeholder="e.g. 2222" /></label>';
      html += '<label>Attach existing disk<span class="muted small">Optional. Leave empty to create a new disk with the name above.</span><select name="disk"><option value="">Create new disk</option>';
      files.filter(function (file) { return file.kind === 'disk'; }).forEach(function (file) {
        html += '<option value="' + esc(file.name) + '">' + esc(file.name) + ' (' + formatBytes(file.sizeBytes) + ')</option>';
      });
      html += '</select></label>';
      html += '<label>Boot ISO<span class="muted small">Optional installer ISO from the pool.</span><select name="iso"><option value="">No ISO</option>';
      isos.forEach(function (file) {
        html += '<option value="' + esc(file.name) + '">' + esc(file.name) + '</option>';
      });
      html += '</select></label>';
      html += '</div>';
      html += '<details class="advanced-fields" open><summary>Cloud-Init <small>' + (info.seedTool ? 'seed ISO tool: ' + esc(info.seedTool) : 'no seed ISO tool installed on this node') + '</small></summary><div class="advanced-fields-body"><div class="form-grid">';
      html += '<label>Cloud user<input name="user" type="text" value="airlink" /></label>';
      html += '<label>Password<input name="password" type="password" autocomplete="new-password" /></label>';
      html += '<label>SSH public keys<span class="muted small">One key per line.</span><textarea name="sshKeys" rows="2" spellcheck="false"></textarea></label>';
      html += '</div></div></details>';
      html += '<div class="form-actions section-spacing"><button type="submit" class="button button-primary">Create VM</button></div></form>';

      html += '<div class="card-heading section-spacing"><div><h3>Disk pool</h3><p class="muted small">' + esc(data.pool.poolDir || '') + ' · ' + formatBytes(data.pool.usedBytes) + ' in ' + files.length + ' file(s). Put installer ISOs into this folder, then refresh the page.</p></div>';
      html += '<div class="row-actions"><button type="button" class="button button-small" data-pool-refresh="' + node.id + '">Refresh</button><button type="button" class="button button-small button-primary" data-pool-create="' + node.id + '">New disk</button></div></div>';
      html += '<div class="table-wrap"><table class="table admin-table"><thead><tr><th>File</th><th>Kind</th><th>Size</th><th>Actions</th></tr></thead><tbody>';
      if (!files.length) {
        html += '<tr><td colspan="4" class="muted">The pool is empty.</td></tr>';
      }
      files.forEach(function (file) {
        html += '<tr><td><strong>' + esc(file.name) + '</strong></td><td>' + (file.kind === 'iso' ? 'ISO' : 'Disk') + '</td><td>' + formatBytes(file.sizeBytes) + '</td><td><div class="row-actions">';
        if (file.kind === 'disk') {
          html += '<button type="button" class="button button-small" data-pool-resize="' + node.id + '" data-name="' + esc(file.name) + '">Resize</button>';
        }
        html += '<button type="button" class="button button-small button-danger" data-pool-delete="' + node.id + '" data-name="' + esc(file.name) + '">Delete</button>';
        html += '</div></td></tr>';
      });
      html += '</tbody></table></div>';
      html += '</section>';
    });
    root.innerHTML = html;
  }

  function loadNode(node) {
    if (!(node.online && node.enabled)) return Promise.resolve();
    return Promise.all([
      api('GET', '/api/qemu/nodes/' + node.id + '/pool'),
      api('GET', '/api/qemu/nodes/' + node.id + '/vms'),
    ]).then(function (result) {
      state.data[node.id] = { pool: result[0], vms: result[1] };
    }).catch(function (error) {
      state.data[node.id] = { pool: { files: [] }, vms: { vms: [] } };
      fail(error);
    });
  }
  function loadAll() {
    return api('GET', '/api/qemu/nodes').then(function (nodes) {
      state.nodes = nodes || [];
      render();
      return Promise.all(state.nodes.map(loadNode));
    }).then(function () {
      render();
    }).catch(function (error) {
      root.innerHTML = '<section class="card"><p class="muted">Could not load QEMU nodes: ' + esc(error.message) + '</p></section>';
    });
  }

  root.addEventListener('click', function (event) {
    var button = event.target.closest('button');
    if (!button) return;
    var node = button.getAttribute('data-node');
    var vm = button.getAttribute('data-vm');
    var action = button.getAttribute('data-vm-action');
    if (action && node && vm) {
      button.disabled = true;
      api('POST', '/api/qemu/nodes/' + node + '/vms/action', { id: vm, action: action }).then(function () {
        return loadAll();
      }).catch(fail);
      return;
    }
    var logs = button.getAttribute('data-vm-logs');
    if (logs && node) {
      api('GET', '/api/qemu/nodes/' + node + '/vms/' + encodeURIComponent(logs) + '/logs').then(function (result) {
        var text = result.logs || 'No log output yet.';
        if (window.modal && window.modal.alert) window.modal.alert('<pre class="mono small" style="white-space:pre-wrap">' + esc(text) + '</pre>');
        else notify('info', 'VM logs', text);
      }).catch(fail);
      return;
    }
    var delVm = button.getAttribute('data-vm-delete');
    if (delVm && node) {
      confirmAction('Delete virtual machine ' + (button.getAttribute('data-name') || '') + '? Its disk stays in the pool.').then(function (ok) {
        if (!ok) return null;
        return api('DELETE', '/api/qemu/nodes/' + node + '/vms/' + encodeURIComponent(delVm), { deleteDisk: false }).then(loadAll);
      }).catch(fail);
      return;
    }
    var createNode = button.getAttribute('data-pool-create');
    if (createNode) {
      ask('Disk name (for example ubuntu1 or ubuntu1.qcow2)', 'disk1').then(function (name) {
        if (!name) return null;
        return ask('Disk size in GB', '10').then(function (size) {
          if (!size) return null;
          return api('POST', '/api/qemu/nodes/' + createNode + '/pool/create', { name: name, sizeGb: parseInt(size, 10) });
        });
      }).then(function (result) {
        if (!result) return;
        notify('success', 'Disk created', result.name || '');
        return loadAll();
      }).catch(fail);
      return;
    }
    var resizeNode = button.getAttribute('data-pool-resize');
    if (resizeNode) {
      var diskName = button.getAttribute('data-name') || '';
      ask('New size in GB for ' + diskName, '20').then(function (size) {
        if (!size) return null;
        return api('POST', '/api/qemu/nodes/' + resizeNode + '/pool/resize', { name: diskName, sizeGb: parseInt(size, 10) });
      }).then(function (result) {
        if (!result) return;
        notify('success', 'Disk resized', result.message || '');
        return loadAll();
      }).catch(fail);
      return;
    }
    var deleteNode = button.getAttribute('data-pool-delete');
    if (deleteNode) {
      var fileName = button.getAttribute('data-name') || '';
      confirmAction('Delete ' + fileName + ' from the pool? This cannot be undone.').then(function (ok) {
        if (!ok) return null;
        return api('DELETE', '/api/qemu/nodes/' + deleteNode + '/pool/disk', { name: fileName }).then(loadAll);
      }).catch(fail);
      return;
    }
    var refreshNode = button.getAttribute('data-pool-refresh');
    if (refreshNode) loadAll().catch(fail);
  });

  root.addEventListener('submit', function (event) {
    var form = event.target.closest('form[data-vm-create]');
    if (!form) return;
    event.preventDefault();
    var node = form.getAttribute('data-vm-create');
    var fields = new FormData(form);
    var payload = {
      name: String(fields.get('name') || '').trim(),
      cpus: parseInt(fields.get('cpus') || '2', 10),
      memoryMb: parseInt(fields.get('memoryMb') || '1024', 10),
      diskGb: parseInt(fields.get('diskGb') || '10', 10),
      cloudInit: true,
      user: String(fields.get('user') || 'airlink').trim(),
      password: String(fields.get('password') || ''),
      sshKeys: String(fields.get('sshKeys') || ''),
    };
    var disk = String(fields.get('disk') || '').trim();
    if (disk) payload.disk = disk;
    var iso = String(fields.get('iso') || '').trim();
    if (iso) payload.iso = iso;
    var sshPort = String(fields.get('sshPort') || '').trim();
    if (sshPort) payload.sshPort = parseInt(sshPort, 10);
    var submit = form.querySelector('button[type="submit"]');
    if (submit) submit.disabled = true;
    api('POST', '/api/qemu/nodes/' + node + '/vms/create', payload).then(function (result) {
      notify('success', 'VM created', result.message || '');
      return loadAll();
    }).catch(function (error) {
      fail(error);
      if (submit) submit.disabled = false;
    });
  });

  loadAll();
})();`;

export function AdminQemuPage({ user, settings, path }: Props) {
  return (
    <Layout title="Virtualization" user={user} settings={settings} path={path}>
      <PageHeader
        title="Virtualization"
        subtitle="Experimental QEMU support for nodes with qemu=true: shared disk pools and virtual machines with Cloud-Init."
      />
      <section class="card section-spacing">
        <p class="muted small">
          Enable this feature per node in the daemon config: set <code>qemu=true</code> (or <code>QEMU=true</code> in the
          environment/.env) and restart the daemon. The node also needs <code>qemu-system-x86_64</code> and <code>qemu-img</code>.
          For Cloud-Init seed images it needs <code>cloud-localds</code>, <code>genisoimage</code> or <code>mkisofs</code>.
          Virtual machines use the QEMU user network with an optional SSH port forward.
        </p>
      </section>
      <div id="qemu-root">
        <section class="card"><p class="muted">Loading nodes...</p></section>
      </div>
      <script dangerouslySetInnerHTML={{ __html: `window.__AIRLINK_API_BASE__=${JSON.stringify(config.apiBaseUrl)};` }} />
      <script dangerouslySetInnerHTML={{ __html: QEMU_SCRIPT }} />
    </Layout>
  );
}
