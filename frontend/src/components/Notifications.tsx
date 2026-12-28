import type { Child } from 'hono/jsx';

/**
 * Shared notification / pending stack in the bottom-left corner.
 *
 * Layout mounts it once on every page. Other scripts and pages call:
 *   window.notifications.push({ id?, key?, kind?, title?, message?, action?, persistent?, timeout?, onDismiss? })
 *   window.notifications.update(id, options)   // replaces the toast options in place
 *   window.notifications.dismiss(id)
 *
 * Kinds: info, success, error, pending.
 * Success and info toasts auto-dismiss after 4 seconds, errors after 6 seconds.
 * Pending toasts and toasts with persistent: true stay until closed or dragged away.
 *
 * This component also shows:
 * - A persistent panel update toast for admins (until dismissed or updated).
 * - A pending toast when a new server was just created, which turns into a
 *   success toast when installation finishes.
 */
export function Notifications({ isAdmin = false }: { isAdmin?: boolean }): Child {
  return (
    <>
      <div id="notification-stack" class="toast-stack" aria-live="polite" aria-atomic="false"></div>
      <script
        dangerouslySetInnerHTML={{ __html: NOTIFICATIONS_SCRIPT.replace('__AIRLINK_IS_ADMIN__', isAdmin ? 'true' : 'false') }}
      />
    </>
  );
}

const NOTIFICATIONS_SCRIPT = `(function () {
  if (window.notifications) return;
  var stack = document.getElementById('notification-stack');
  if (!stack) {
    stack = document.createElement('div');
    stack.id = 'notification-stack';
    stack.className = 'toast-stack';
    document.body.appendChild(stack);
  }

  var items = {};
  var seq = 0;
  var STORAGE_KEY = 'airlink:notifications';
  var restoring = true;

  function persist() {
    if (restoring) return;
    var list = [];
    for (var id in items) {
      var item = items[id];
      var options = item.options || {};
      var kind = options.kind || 'info';
      var persistent = options.persistent !== undefined ? !!options.persistent : kind === 'pending';
      var remaining = null;
      if (!persistent && item.deadline) remaining = Math.max(0, item.deadline - Date.now());
      list.push({
        id: item.id,
        key: item.key,
        kind: kind,
        title: options.title || '',
        message: options.message || '',
        persistent: persistent,
        remaining: remaining,
        actionLabel: options.action && options.action.label ? options.action.label : null
      });
    }
    try {
      if (list.length) sessionStorage.setItem(STORAGE_KEY, JSON.stringify(list));
      else sessionStorage.removeItem(STORAGE_KEY);
    } catch (e) { /* storage can be blocked */ }
  }

  function schedule(item) {
    if (item.timer) { clearTimeout(item.timer); item.timer = null; }
    var options = item.options || {};
    var kind = options.kind || 'info';
    var persistent = options.persistent !== undefined ? !!options.persistent : kind === 'pending';
    if (persistent) { item.deadline = 0; return; }
    if (typeof item.remaining === 'number') {
      var remaining = item.remaining;
      item.remaining = null;
      if (!remaining || remaining <= 0) { dismiss(item.id); return; }
      item.deadline = Date.now() + remaining;
      item.timer = setTimeout(function () { dismiss(item.id); }, remaining);
      return;
    }
    var delay = typeof options.timeout === 'number'
      ? options.timeout
      : kind === 'success' ? 4000 : kind === 'error' ? 6000 : 4000;
    item.deadline = delay && delay > 0 ? Date.now() + delay : 0;
    if (!delay || delay <= 0) return;
    item.timer = setTimeout(function () { dismiss(item.id); }, delay);
  }

  function dismiss(id) {
    var item = items[id];
    if (!item) return;
    delete items[id];
    if (item.timer) { clearTimeout(item.timer); item.timer = null; }
    var el = item.el;
    if (el && el.parentNode) {
      el.classList.add('is-leaving');
      setTimeout(function () { if (el.parentNode) el.parentNode.removeChild(el); }, 220);
    }
    persist();
    if (typeof item.onDismiss === 'function') {
      try { item.onDismiss(item.options || {}); } catch (e) { /* ignore */ }
    }
  }

  function bindDrag(item) {
    if (item.dragBound) return;
    item.dragBound = true;
    var el = item.el;
    var drag = null;
    el.addEventListener('pointerdown', function (e) {
      if (e.button !== undefined && e.button !== 0) return;
      if (e.target && e.target.closest && e.target.closest('button')) return;
      drag = { id: e.pointerId, x: e.clientX, y: e.clientY, dx: 0, dy: 0 };
      try { el.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      el.classList.add('is-dragging');
    });
    el.addEventListener('pointermove', function (e) {
      if (!drag || e.pointerId !== drag.id) return;
      drag.dx = e.clientX - drag.x;
      drag.dy = e.clientY - drag.y;
      el.style.transform = 'translate(' + drag.dx + 'px,' + drag.dy + 'px)';
      el.style.opacity = String(Math.max(0.2, 1 - Math.max(Math.abs(drag.dx), Math.abs(drag.dy)) / 220));
    });
    function end(e) {
      if (!drag || (e && e.pointerId !== undefined && e.pointerId !== drag.id)) return;
      var dx = drag.dx;
      var dy = drag.dy;
      drag = null;
      try { if (e && e.pointerId !== undefined) el.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      el.classList.remove('is-dragging');
      el.style.transform = '';
      el.style.opacity = '';
      if (Math.abs(dx) > 70 || Math.abs(dy) > 60) dismiss(item.id);
    }
    el.addEventListener('pointerup', end);
    el.addEventListener('pointercancel', end);
  }

  function render(item) {
    var el = item.el;
    var options = item.options || {};
    var kind = options.kind || 'info';
    el.setAttribute('data-kind', kind);
    el.textContent = '';

    var icon = document.createElement('span');
    icon.className = 'toast-icon';
    if (kind === 'pending') {
      var spinner = document.createElement('span');
      spinner.className = 'toast-spinner';
      icon.appendChild(spinner);
    } else {
      icon.textContent = kind === 'success' ? '\\u2713' : kind === 'error' ? '!' : 'i';
    }
    el.appendChild(icon);

    var body = document.createElement('div');
    body.className = 'toast-body';
    if (options.title) {
      var title = document.createElement('div');
      title.className = 'toast-title';
      title.textContent = options.title;
      body.appendChild(title);
    }
    if (options.message) {
      var message = document.createElement('div');
      message.className = 'toast-message';
      message.textContent = options.message;
      body.appendChild(message);
    }
    if (options.action && options.action.label) {
      var actions = document.createElement('div');
      actions.className = 'toast-actions';
      var button = document.createElement('button');
      button.type = 'button';
      button.className = 'toast-action';
      button.textContent = options.action.label;
      button.addEventListener('click', function (e) {
        e.stopPropagation();
        var current = (item.options || {}).action;
        if (current && typeof current.onClick === 'function') current.onClick(item.id);
      });
      actions.appendChild(button);
      body.appendChild(actions);
    }
    el.appendChild(body);

    var close = document.createElement('button');
    close.type = 'button';
    close.className = 'toast-close';
    close.setAttribute('aria-label', 'Dismiss notification');
    close.textContent = '\\u00d7';
    close.addEventListener('click', function (e) {
      e.stopPropagation();
      dismiss(item.id);
    });
    el.appendChild(close);

    bindDrag(item);
  }

  function create(options) {
    options = options || {};
    var id = options.id ? String(options.id) : 'toast-' + (++seq);
    var existing = items[id];
    if (existing) {
      var prev = existing.options || {};
      var same = (prev.kind || 'info') === (options.kind || 'info')
        && (prev.title || '') === (options.title || '')
        && (prev.message || '') === (options.message || '')
        && ((prev.action && prev.action.label) || '') === ((options.action && options.action.label) || '');
      existing.options = options;
      existing.onDismiss = options.onDismiss;
      existing.key = options.key || existing.key;
      if (same) { persist(); return id; }
      if (existing.timer) { clearTimeout(existing.timer); existing.timer = null; }
      render(existing);
      schedule(existing);
      persist();
      return id;
    }
    var item = {
      id: id,
      key: options.key ? String(options.key) : null,
      el: document.createElement('div'),
      options: options,
      onDismiss: options.onDismiss,
      timer: null,
      dragBound: false,
      deadline: 0,
      remaining: typeof options.remaining === 'number' ? options.remaining : null
    };
    item.el.className = 'toast' + (options.restoring ? ' is-restored' : '');
    items[id] = item;
    render(item);
    stack.appendChild(item.el);
    schedule(item);
    persist();
    return id;
  }

  function push(options) {
    options = options || {};
    if (options.key) {
      for (var id in items) {
        if (items[id].key === String(options.key)) return create(Object.assign({}, options, { id: id }));
      }
    }
    return create(options);
  }

  function update(id, options) {
    var item = items[id] || items[String(id)];
    if (!item) return null;
    return create(Object.assign({}, options || {}, { id: item.id, key: (options && options.key) || item.key }));
  }

  window.notifications = {
    push: push,
    update: update,
    dismiss: dismiss,
    close: dismiss
  };

  // Bring back the stack after a page load without replaying the entry animation.
  try {
    var saved = JSON.parse(sessionStorage.getItem(STORAGE_KEY) || '[]');
    if (Array.isArray(saved)) {
      saved.forEach(function (entry) {
        if (!entry || typeof entry !== 'object' || !entry.id) return;
        create({
          id: entry.id,
          key: entry.key || null,
          kind: entry.kind || 'info',
          title: entry.title || '',
          message: entry.message || '',
          persistent: !!entry.persistent,
          remaining: typeof entry.remaining === 'number' ? entry.remaining : undefined,
          action: entry.actionLabel ? { label: entry.actionLabel, onClick: null } : undefined,
          restoring: true
        });
      });
    }
  } catch (e) { /* storage can be blocked */ }
  restoring = false;
  persist();

  function postJson(url, body) {
    return fetch(url, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined
    }).then(function (response) {
      return response.json().catch(function () { return null; }).then(function (data) {
        return { ok: response.ok, status: response.status, data: data };
      });
    });
  }

  // ── Server creation pending -> success ────────────────────────────────────
  (function () {
    var match = window.location.pathname.match(/^\\/server\\/([^/]+)/);
    if (!match) return;
    var params = new URLSearchParams(window.location.search);
    if (params.get('created') !== '1') return;
    var uuid = decodeURIComponent(match[1].replace(/\\/$/, ''));
    try {
      params.delete('created');
      var rest = params.toString();
      window.history.replaceState({}, '', window.location.pathname + (rest ? '?' + rest : ''));
    } catch (e) { /* ignore */ }
    push({ id: 'server-create', key: 'server-create', kind: 'pending', title: 'Creating server', message: 'Waiting for the node to finish installation...', persistent: true });
    var attempts = 0;
    function poll() {
      attempts += 1;
      fetch('/api/servers/' + encodeURIComponent(uuid), { credentials: 'include', cache: 'no-store' })
        .then(function (response) {
          return response.json().catch(function () { return null; }).then(function (data) {
            return { ok: response.ok, data: data };
          });
        })
        .then(function (result) {
          if (!result.ok || !result.data || !result.data.data) {
            if (attempts < 20) { retry(); return; }
            push({ id: 'server-create', key: 'server-create', kind: 'error', title: 'Server creation', message: 'Could not check the server status.', timeout: 5000 });
            return;
          }
          var server = result.data.data;
          if (server.Installing) { retry(); return; }
          push({ id: 'server-create', key: 'server-create', kind: 'success', title: 'Server created', message: (server.name || 'Your server') + ' is ready.', timeout: 4000 });
        })
        .catch(function () { retry(); });
    }
    function retry() { if (attempts < 150) setTimeout(poll, 2000); }
    setTimeout(poll, 1200);
  })();

  // ── Panel update toast for admins ─────────────────────────────────────────
  if (__AIRLINK_IS_ADMIN__) {
    var updatePoll = null;
    var updateFlowRunning = false;
    var updateFlowStartedAt = 0;
    var lastUpdate = null;
    var STORAGE_KEY = 'airlink:panel-update-dismissed';

    function dismissKey(update) {
      return String(update.latest || update.current || '') + ':' + String(update.behind || 0);
    }
    function isDismissed(key) {
      try { return localStorage.getItem(STORAGE_KEY) === key; } catch (e) { return false; }
    }
    function markDismissed(key) {
      try { localStorage.setItem(STORAGE_KEY, key); } catch (e) { /* ignore */ }
    }

    function scheduleRefresh(delay) {
      if (updatePoll) clearTimeout(updatePoll);
      updatePoll = setTimeout(refresh, delay);
    }

    function startUpdate() {
      updateFlowRunning = true;
      updateFlowStartedAt = Date.now();
      push({
        id: 'panel-update',
        key: 'panel-update',
        kind: 'pending',
        title: 'Updating panel',
        message: 'Pulling the latest changes and restarting...',
        persistent: true,
        onDismiss: function () { if (lastUpdate) markDismissed(dismissKey(lastUpdate)); }
      });
      postJson('/api/system/update').then(function (result) {
        if (!result.ok) {
          updateFlowRunning = false;
          push({
            id: 'panel-update',
            key: 'panel-update',
            kind: 'error',
            title: 'Panel update failed',
            message: (result.data && result.data.error) || 'Could not start the update.',
            timeout: 6000
          });
          return;
        }
        scheduleRefresh(2500);
      }).catch(function () {
        updateFlowRunning = false;
        push({
          id: 'panel-update',
          key: 'panel-update',
          kind: 'error',
          title: 'Panel update failed',
          message: 'Could not reach the panel API.',
          timeout: 6000
        });
      });
    }

    function step(update) {
      lastUpdate = update;
      if (!update) return;
      if (update.lastUpdate && update.lastUpdate.state === 'error' && (!update.updating || updateFlowRunning)) {
        var errorAt = Date.parse(update.lastUpdate.at);
        var staleForNewRun = updateFlowRunning && Number.isFinite(errorAt) && errorAt < updateFlowStartedAt - 2000;
        if (!staleForNewRun) {
          updateFlowRunning = false;
          push({
            id: 'panel-update',
            key: 'panel-update',
            kind: 'error',
            title: 'Panel update failed',
            message: update.lastUpdate.message || 'Check logs/update.log.',
            timeout: 6000
          });
          return;
        }
      }
      if (update.updating) {
        updateFlowRunning = true;
        push({
          id: 'panel-update',
          key: 'panel-update',
          kind: 'pending',
          title: 'Updating panel',
          message: (update.lastUpdate && update.lastUpdate.message) || 'Pulling the latest changes and restarting...',
          persistent: true,
          onDismiss: function () { markDismissed(dismissKey(update)); }
        });
        scheduleRefresh(3000);
        return;
      }
      if (updateFlowRunning) {
        updateFlowRunning = false;
        push({
          id: 'panel-update',
          key: 'panel-update',
          kind: 'success',
          title: 'Panel updated',
          message: 'The panel is up to date (' + (update.current || 'latest') + ').',
          timeout: 4000
        });
        return;
      }
      if (update.updateAvailable) {
        var key = dismissKey(update);
        if (isDismissed(key)) return;
        var parts = [update.parts && update.parts.api ? 'API' : '', update.parts && update.parts.frontend ? 'Frontend' : ''].filter(Boolean).join(' + ');
        push({
          id: 'panel-update',
          key: 'panel-update',
          kind: 'info',
          title: 'Panel update available',
          message: update.behind + ' new change' + (update.behind === 1 ? '' : 's') + ' on GitHub' + (parts ? ' (' + parts + ')' : '') + '.',
          persistent: true,
          action: { label: 'Update panel', onClick: function () { startUpdate(); } },
          onDismiss: function () { markDismissed(key); }
        });
      }
    }

    function refresh() {
      fetch('/api/system/update', { credentials: 'include', cache: 'no-store' })
        .then(function (response) { return response.json().catch(function () { return null; }); })
        .then(function (update) {
          if (update && update.checkout !== false) step(update);
          else if (updateFlowRunning) scheduleRefresh(3000);
        })
        .catch(function () {
          if (updateFlowRunning) scheduleRefresh(3000);
        });
    }

    refresh();
  }
})();`;
