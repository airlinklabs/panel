import { config } from '../config';
import { Flash } from '../components/Flash';
import { Layout } from '../components/Layout';
import { PageHeader } from '../components/PageHeader';
import type {
  MinecraftPlayerEntry,
  MinecraftPlayersData,
  PanelPluginsData,
  PanelPropertiesData,
  PanelSettings,
  ServerBackup,
  ServerFiles,
  ServerPanelInfo,
  ServerPanelScreen,
  ServerStartup,
  ServerStatus,
  ServerSummary,
  ServerVersionInfo,
  ServerWorld,
  SessionUser,
  SftpCredential,
} from '../lib/types';

export type ServerTab = 'console' | 'files' | 'worlds' | 'startup' | 'backups' | 'sftp' | 'settings' | `panel-${string}`;

type Props = {
  user: SessionUser;
  server: ServerSummary | null;
  tab: ServerTab;
  error?: string | null;
  notice?: string | null;
  status?: ServerStatus | null;
  files?: ServerFiles | null;
  startup?: ServerStartup | null;
  backups?: ServerBackup[];
  sftp?: SftpCredential | null;
  worlds?: ServerWorld[] | null;
  panel?: ServerPanelInfo | null;
  panelData?: unknown;
  canDelete?: boolean;
  settings?: PanelSettings;
  path?: string;
};

const TABS: Array<{ id: ServerTab; label: string }> = [
  { id: 'console', label: 'Console' },
  { id: 'files', label: 'Files' },
  { id: 'worlds', label: 'Worlds' },
  { id: 'startup', label: 'Startup' },
  { id: 'backups', label: 'Backups' },
  { id: 'sftp', label: 'SFTP' },
  { id: 'settings', label: 'Settings' },
];

function tabsFor(panel?: ServerPanelInfo | null): Array<{ id: ServerTab; label: string }> {
  const screens = panel?.config?.screens ?? [];
  if (screens.length === 0) return TABS;
  const extra = screens.map((screen) => ({ id: `panel-${screen.id}` as ServerTab, label: screen.label }));
  const backupIndex = TABS.findIndex((entry) => entry.id === 'backups');
  const at = backupIndex === -1 ? TABS.length : backupIndex;
  return [...TABS.slice(0, at), ...extra, ...TABS.slice(at)];
}

function globals(uuid: string): string {
  return `window.__AIRLINK_API_BASE__=${JSON.stringify(config.apiBaseUrl)};window.__AIRLINK_SERVER_UUID__=${JSON.stringify(uuid)};`;
}

function formatBytes(value: number): string {
  if (!Number.isFinite(value) || value <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let amount = value;
  let index = 0;
  while (amount >= 1024 && index < units.length - 1) {
    amount /= 1024;
    index += 1;
  }
  return `${amount.toFixed(index === 0 ? 0 : 1)} ${units[index]}`;
}

/**
 * Browser console client. It uses the authenticated API WebSocket proxy, so
 * neither the daemon address nor the node key is ever exposed to the browser.
 */
const CONSOLE_SCRIPT = `(function () {
  var API = window.__AIRLINK_API_BASE__;
  var UUID = window.__AIRLINK_SERVER_UUID__;
  if (!API || !UUID) return;
  var out = document.getElementById('console-output');
  var form = document.getElementById('console-command-form');
  var input = document.getElementById('console-command');
  var statusEl = document.getElementById('server-state');
  var cpuEl = document.getElementById('server-cpu');
  var memEl = document.getElementById('server-memory');
  var diskEl = document.getElementById('server-disk');
  var banner = document.getElementById('server-banner');
  var eulaPrompt = document.getElementById('eula-prompt');
  var ramChart, cpuChart, diskChart, statusChart;
  var chartData = { ram: [], cpu: [], disk: [], status: [] };
  var MAX_POINTS = 20;
  var history = [];
  var historyIndex = 0;
  var pageLeft = false;
  var sockets = [];
  var retryTimers = [];
  var pollTimer = null;
  var chartTimer = null;

  function write(text) {
    if (!out) return;
    // Split by newlines and process each line separately
    var lines = text.split(/\\r?\\n/);
    lines.forEach(function (lineText) {
      if (!lineText.trim()) return;
      var line = document.createElement('span');
      // Strip ANSI escape sequences and display the plain text.
      var clean = '';
      var i = 0;
      while (i < lineText.length) {
        if (lineText.charCodeAt(i) === 27 && i + 1 < lineText.length && lineText.charAt(i + 1) === '[') {
          // Skip the ANSI escape sequence (ESC[...letter)
          var j = i + 2;
          while (j < lineText.length && !((lineText.charAt(j) >= 'A' && lineText.charAt(j) <= 'Z') || (lineText.charAt(j) >= 'a' && lineText.charAt(j) <= 'z'))) {
            j++;
          }
          if (j < lineText.length) j++; // skip the terminating letter
          i = j;
        } else {
          clean += lineText.charAt(i);
          i++;
        }
      }
      line.textContent = clean;
      var lower = clean.toLowerCase();
      if (eulaPrompt && lower.indexOf('eula') !== -1 && (lower.indexOf('agree') !== -1 || lower.indexOf('eula=false') !== -1 || lower.indexOf('accept') !== -1)) {
        eulaPrompt.hidden = false;
      }
      // Remove any previously added color classes to avoid conflicts
      line.className = '';
      if (lower.indexOf('error') !== -1 || lower.indexOf('exception') !== -1 || lower.indexOf('failed') !== -1) {
        line.classList.add('line-error');
      } else if (lower.indexOf('warn') !== -1) {
        line.classList.add('line-warn');
      } else if (lower.indexOf('info') !== -1 || lower.indexOf('started') !== -1 || lower.indexOf('connected') !== -1) {
        line.classList.add('line-info');
      } else if (lower.indexOf('success') !== -1 || lower.indexOf('done') !== -1 || lower.indexOf('pulled') !== -1) {
        line.classList.add('line-success');
      }
      out.appendChild(line);
    });
    out.scrollTop = out.scrollHeight;
  }
  function socketUrl(kind) {
    return API.replace(/^http/, 'ws') + '/api/servers/' + encodeURIComponent(UUID) + '/' + kind;
  }
  function connect(kind, onMessage) {
    var attempts = 0;
    function open() {
      if (pageLeft) return;
      var socket = new WebSocket(socketUrl(kind));
      sockets.push(socket);
      socket.onopen = function () {
        attempts = 0;
        // Console connected silently.
      };
      socket.onmessage = function (event) {
        var value = event.data;
        if (typeof value !== 'string') {
          var reader = new FileReader();
          reader.onload = function () { onMessage(String(reader.result || '')); };
          reader.readAsText(value);
          return;
        }
        onMessage(value);
      };
      socket.onclose = function () {
        if (pageLeft) return;
        // Reconnecting silently.
        attempts += 1;
        if (attempts <= 10) {
          var delay = Math.min(30000, 2000 * Math.pow(1.5, attempts - 1));
          retryTimers.push(setTimeout(open, delay));
        }
      };
    }
    open();
  }
  function parseFrame(text, handler) {
    try { handler(JSON.parse(text)); } catch (error) { /* plain output */ }
  }
  function formatBytes(value) {
    if (!value || value <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB'];
    var amount = value;
    var index = 0;
    while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index += 1; }
    return amount.toFixed(index === 0 ? 0 : 1) + ' ' + units[index];
  }
  function formatBytes2(value) {
    if (!value || value <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB'];
    var amount = value; var index = 0;
    while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index += 1; }
    return amount.toFixed(index === 0 ? 0 : 1) + ' ' + units[index];
  }
  function pushChart(chart, arr, value) {
    if (!chart) return;
    arr.push(value);
    if (arr.length > MAX_POINTS) arr.shift();
    chart.data.datasets[0].data = arr.slice();
    chart.data.labels = arr.map(function(_, i) { return ''; });
    chart.update('none');
  }
  function applyStats(stats) {
    if (!stats) return;
    var cpuPct = Number(stats.cpu.percentage || 0);
    if (cpuEl) cpuEl.textContent = cpuPct.toFixed(1) + '%';
    var ramUsage = stats.memory.usage || 0;
    var ramLimit = stats.memory.limit || 0;
    if (memEl) memEl.textContent = formatBytes2(ramUsage) + ' / ' + formatBytes2(ramLimit);
    if (diskEl) diskEl.textContent = stats.storage.usage;
    if (statusEl && stats.running) statusEl.textContent = 'Running';
    if (statusEl && !stats.running && !stats.stopping) statusEl.textContent = 'Stopped';
    updatePowerButtons(!!stats.running, !!stats.stopping);
    // Update charts
    pushChart(ramChart, chartData.ram, ramLimit > 0 ? (ramUsage / ramLimit * 100) : 0);
    pushChart(cpuChart, chartData.cpu, cpuPct);
    pushChart(diskChart, chartData.disk, Number(stats.storage.usage || 0));
  }

  connect('console', function (value) {
    parseFrame(value, function (frame) {
      if (frame && frame.error) { write('Error: ' + frame.error); return; }
    });
    write(value);
  });
  connect('status', function (value) {
    parseFrame(value, function (frame) {
      if (frame.event === 'state' && statusEl) {
        var running = !!(frame.data && frame.data.running);
        statusEl.textContent = running ? 'Running' : 'Stopped';
        if (!running) updatePowerButtons(false, false);
        else updatePowerButtons(true, false);
      }
      if (frame.event === 'stats') applyStats(frame.data);
    });
  });
  connect('events', function (value) {
    parseFrame(value, function (frame) {
      if (frame.event !== 'lifecycle') return;
      var message = frame.data && frame.data.message ? frame.data.message : '';
      if (banner) { banner.textContent = message; banner.hidden = false; }
      write('[' + (frame.data && frame.data.type ? frame.data.type : 'event') + '] ' + message);
    });
  });

  function initCharts() {
    if (typeof Chart === 'undefined') return;
    var colors = function() {
      var dark = document.documentElement.classList.contains('dark');
      return dark ? 'rgba(255,255,255,0.3)' : 'rgba(0,0,0,0.2)';
    };
    function makeChart(id, color) {
      var canvas = document.getElementById(id);
      if (!canvas) return null;
      return new Chart(canvas.getContext('2d'), {
        type: 'line',
        data: { labels: [], datasets: [{ data: [], borderColor: color, backgroundColor: color.replace('0.6', '0.1'), borderWidth: 1.5, pointRadius: 0, fill: true, tension: 0.3 }] },
        options: { responsive: true, maintainAspectRatio: false, plugins: { legend: { display: false }, tooltip: { enabled: false } }, scales: { x: { display: false }, y: { display: false, beginAtZero: true } }, animation: { duration: 300 } }
      });
    }
    ramChart = makeChart('ramChart', 'rgba(59,130,246,0.6)');
    cpuChart = makeChart('cpuChart', 'rgba(239,68,68,0.6)');
    diskChart = makeChart('diskChart', 'rgba(234,179,8,0.6)');
    statusChart = makeChart('statusChart', 'rgba(16,185,129,0.6)');
  }
  // Wait for Chart.js to load
  function tryInitCharts() {
    if (typeof Chart !== 'undefined') { initCharts(); }
    else { chartTimer = setTimeout(tryInitCharts, 200); }
  }
  tryInitCharts();

  document.querySelectorAll('[data-copy-value]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var value = btn.getAttribute('data-copy-value') || '';
      if (!value) return;
      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(value).then(function () {
          if (window.notifications && window.notifications.push) window.notifications.push({ kind: 'success', title: 'Copied', message: value });
        }, function () {});
      }
    });
  });

  function pollStats() {
    fetch(API + '/api/servers/' + encodeURIComponent(UUID) + '/stats', { credentials: 'include' })
      .then(function (response) { return response.json(); })
      .then(function (body) {
        if (body && body.data && body.data.stats) applyStats(body.data.stats);
        if (statusEl && body && body.data && !body.data.reachable) statusEl.textContent = 'Daemon offline';
      })
      .catch(function () {});
  }
  pollStats();
  pollTimer = setInterval(pollStats, 10000);

  if (form) form.addEventListener('submit', function (event) {
    event.preventDefault();
    var command = input ? input.value.trim() : '';
    if (!command) return;
    history.push(command);
    historyIndex = history.length;
    write('> ' + command);
    if (input) input.value = '';
    fetch(API + '/api/servers/' + encodeURIComponent(UUID) + '/console/command', {
      method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ command: command })
    }).then(function (response) {
      if (!response.ok) write('Command could not be sent.');
    }).catch(function () { write('Command could not be sent.'); });
  });
  if (input) input.addEventListener('keydown', function (event) {
    if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return;
    if (!history.length) return;
    event.preventDefault();
    historyIndex = Math.max(0, Math.min(history.length, historyIndex + (event.key === 'ArrowUp' ? -1 : 1)));
    input.value = history[historyIndex] || '';
  });

  var startBtn = document.getElementById('power-start');
  var restartBtn = document.getElementById('power-restart');
  var stopBtn = document.getElementById('power-stop');
  var killBtn = document.getElementById('power-kill');

  function updatePowerButtons(running, stopping) {
    if (startBtn) startBtn.disabled = running || stopping;
    if (restartBtn) restartBtn.disabled = !running || stopping;
    if (stopBtn) {
      if (stopping) {
        stopBtn.style.display = 'none';
      } else {
        stopBtn.style.display = '';
        stopBtn.disabled = !running;
      }
    }
    if (killBtn) {
      if (stopping) {
        killBtn.style.display = '';
      } else {
        killBtn.style.display = 'none';
      }
    }
  }
  var initialRunning = statusEl && statusEl.textContent === 'Running';
  updatePowerButtons(!!initialRunning, false);

  document.querySelectorAll('[data-power]').forEach(function (button) {
    button.addEventListener('click', function () {
      var action = button.getAttribute('data-power');
      if (action === 'stop') {
        updatePowerButtons(false, true);
      }
      button.disabled = true;
      fetch(API + '/api/servers/' + encodeURIComponent(UUID) + '/power/' + encodeURIComponent(action), {
        method: 'POST', credentials: 'include'
      }).then(function (response) { return response.json(); }).catch(function () {}).then(function () {
        button.disabled = false;
      });
    });
  });

  var ipTextEl = document.getElementById('server-ip-text');
  var copyIpBtn = document.getElementById('copy-ip-btn');
  if (copyIpBtn) copyIpBtn.addEventListener('click', function () {
    var ipValue = ipTextEl ? (ipTextEl.textContent || '').trim() : '';
    if (!ipValue) return;
    function copied() {
      copyIpBtn.textContent = 'Copied';
      if (window.notifications && window.notifications.push) {
        window.notifications.push({ key: 'copy-ip', kind: 'success', title: 'IP address copied', message: ipValue });
      }
      setTimeout(function () { copyIpBtn.textContent = 'Copy'; }, 1500);
    }
    function fallback() {
      var area = document.createElement('textarea');
      area.value = ipValue; area.setAttribute('readonly', '');
      area.style.position = 'fixed'; area.style.top = '-1000px'; area.style.opacity = '0';
      document.body.appendChild(area); area.select();
      try { document.execCommand('copy'); } catch (e) { /* ignore */ }
      document.body.removeChild(area);
      copied();
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(ipValue).then(copied, fallback);
    } else {
      fallback();
    }
  });

  function onConsoleLeave() {
    window.removeEventListener('airlink:page-leave', onConsoleLeave);
    pageLeft = true;
    sockets.forEach(function (socket) { try { socket.close(); } catch (e) {} });
    sockets = [];
    retryTimers.forEach(function (timer) { clearTimeout(timer); });
    retryTimers = [];
    if (pollTimer) clearInterval(pollTimer);
    if (chartTimer) clearTimeout(chartTimer);
    [ramChart, cpuChart, diskChart, statusChart].forEach(function (chart) {
      if (chart && typeof chart.destroy === 'function') { try { chart.destroy(); } catch (e) {} }
    });
  }
  window.addEventListener('airlink:page-leave', onConsoleLeave);
})();`;

const FILES_SCRIPT = `(function () {
  var API = window.__AIRLINK_API_BASE__ || '';
  var root = document.getElementById('file-manager');
  if (!root) return;
  var FILES_API = root.getAttribute('data-files-api') || '';
  var EDIT_BASE = root.getAttribute('data-edit-base') || '';
  if (!FILES_API || !EDIT_BASE) return;
  var path = '/';
  var entries = [];
  var filterText = '';
  var dragDepth = 0;
  var crumbs = document.getElementById('file-breadcrumb');
  var body = document.getElementById('file-rows');
  var dropZone = document.getElementById('file-drop');
  var message = document.getElementById('file-message');
  var upload = document.getElementById('file-upload');
  var filterInput = document.getElementById('file-filter');
  var upBtn = document.getElementById('file-up');
  var uploadOpen = document.getElementById('file-upload-open');
  var uploadModal = document.getElementById('file-upload-modal');
  var uploadDrop = document.getElementById('file-upload-drop');
  var uploadList = document.getElementById('file-upload-list');
  var uploadStart = document.getElementById('file-upload-start');
  var uploadClose = document.getElementById('file-upload-close');
  var uploadCancel = document.getElementById('file-upload-cancel');
  var uploadChoose = document.getElementById('file-upload-choose');
  var uploadDest = document.getElementById('file-upload-dest');
  var uploadQueue = [];
  var selectAll = document.getElementById('file-select-all');
  var selectBar = document.getElementById('file-select-bar');
  var selectCount = document.getElementById('file-select-count');
  var selected = {};

  function apiPath(extra) { return API + FILES_API + extra; }
  function makePath(name) {
    if (path === '/' || !path) return '/' + name;
    var base = path;
    while (base.length > 1 && base.charAt(base.length - 1) === '/') base = base.slice(0, -1);
    return (base === '/' ? '' : base) + '/' + name;
  }
  function fileCategory(entry) {
    if (entry.type === 'directory') return 'folder';
    var ext = String(entry.extension || '').toLowerCase();
    var name = String(entry.name || '').toLowerCase();
    if (ext === 'jar') return 'jar';
    if (ext === 'yml' || ext === 'yaml') return 'yml';
    if (ext === 'txt' || ext === 'md' || ext === 'log' || ext === 'conf' || ext === 'cfg' || ext === 'ini' || ext === 'properties' || ext === 'toml') return 'txt';
    if (ext === 'json') return 'json';
    if (ext === 'zip' || ext === 'tar' || ext === 'gz' || ext === 'tgz' || ext === 'rar' || ext === '7z' || ext === 'war') return 'archive';
    if (ext === 'png' || ext === 'jpg' || ext === 'jpeg' || ext === 'gif' || ext === 'webp' || ext === 'svg' || ext === 'ico' || ext === 'bmp') return 'image';
    if (['js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'py', 'java', 'kt', 'c', 'h', 'cpp', 'hpp', 'cs', 'go', 'rs', 'rb', 'php', 'sh', 'bash', 'bat', 'cmd', 'ps1', 'lua', 'sql', 'html', 'htm', 'css', 'scss', 'vue'].indexOf(ext) !== -1) return 'code';
    if (name === 'dockerfile' || name === 'makefile') return 'code';
    return 'file';
  }
  function iconSvg(category) {
    var base = '<path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/>';
    var inner;
    if (category === 'folder') inner = '<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>';
    else if (category === 'yml') inner = base + '<path d="M9 13l3 3 3-3M9 19h6"/>';
    else if (category === 'txt') inner = base + '<path d="M9 13h6M9 16h6M9 19h4"/>';
    else if (category === 'json') inner = base + '<path d="M10.5 12.5c-.8 0-1.2.4-1.2 1.2v1c0 .9-.4 1.3-1.3 1.3.9 0 1.3.4 1.3 1.3v1c0 .8.4 1.2 1.2 1.2M13.5 12.5c.8 0 1.2.4 1.2 1.2v1c0 .9.4 1.3 1.3 1.3-.9 0-1.3.4-1.3 1.3v1c0 .8-.4 1.2-1.2 1.2"/>';
    else if (category === 'jar') inner = '<path d="M8 4h8v2l2 2v11a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V8l2-2z"/><path d="M6 10h12M10 4v2M14 4v2"/>';
    else if (category === 'archive') inner = '<rect x="4" y="8" width="16" height="11" rx="2"/><path d="M4 8l2-3h12l2 3M10 12h4"/>';
    else if (category === 'image') inner = '<rect x="4" y="5" width="16" height="14" rx="2"/><circle cx="9" cy="10" r="1.5"/><path d="M5 18l5-5 4 4 2-2 4 4"/>';
    else if (category === 'code') inner = base + '<path d="M10 13l-2 2 2 2M14 13l2 2-2 2"/>';
    else inner = base;
    return '<svg xmlns="http://www.w3.org/2000/svg" width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + inner + '</svg>';
  }
  function visibleEntries() {
    var query = filterText.toLowerCase();
    return entries.filter(function (entry) {
      return !query || String(entry.name).toLowerCase().indexOf(query) !== -1;
    });
  }
  function clearSelection() {
    selected = {};
    updateSelection();
    renderRows();
  }
  function updateSelection() {
    var count = Object.keys(selected).length;
    if (selectBar) selectBar.hidden = count === 0;
    if (selectCount) selectCount.textContent = count + (count === 1 ? ' item selected' : ' items selected');
    if (selectAll) {
      var visible = visibleEntries();
      var allSelected = visible.length > 0 && visible.every(function (item) {
        return !!selected[makePath(item.name)];
      });
      selectAll.checked = allSelected;
      selectAll.indeterminate = !allSelected && count > 0;
    }
  }
  function deleteSelected() {
    var list = Object.keys(selected);
    if (!list.length) return;
    askConfirm('Delete ' + list.length + (list.length === 1 ? ' selected item?' : ' selected items?')).then(function (ok) {
      if (!ok) return;
      var done = 0;
      var failed = 0;
      function next(i) {
        if (i >= list.length) {
          if (failed) toast('error', 'Delete finished with errors', done + ' removed, ' + failed + ' failed.');
          else toast('success', 'Deleted', done + (done === 1 ? ' item removed.' : ' items removed.'));
          selected = {};
          load();
          return;
        }
        request(apiPath(''), { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: list[i] }) })
          .then(function () { done += 1; })
          .catch(function () { failed += 1; })
          .then(function () { next(i + 1); });
      }
      next(0);
    });
  }
  function archiveSelected() {
    var list = Object.keys(selected);
    if (!list.length) return;
    askPrompt('Archive name', 'archive').then(function (name) {
      if (name === null || name === undefined) return;
      name = String(name).trim();
      if (!name) return;
      if (name.toLowerCase().slice(-4) === '.zip') name = name.slice(0, -4);
      request(apiPath('/zip'), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ zipname: name, paths: list }),
      })
        .then(function () {
          toast('success', 'Archive created', name + '.zip is in this folder.');
          selected = {};
          load();
        })
        .catch(function (error) { toast('error', 'Archive failed', error.message); });
    });
  }
  function moveSelected() {
    var list = Object.keys(selected);
    if (!list.length) return;
    askPrompt('Move to folder (for example /plugins)', path).then(function (dest) {
      if (dest === null || dest === undefined) return;
      dest = String(dest).trim();
      if (!dest) return;
      if (dest.charAt(0) !== '/') dest = '/' + dest;
      while (dest.length > 1 && dest.charAt(dest.length - 1) === '/') dest = dest.slice(0, -1);
      if (dest === path) {
        toast('error', 'Move failed', 'The selected items are already in this folder.');
        return;
      }
      var done = 0;
      var failed = 0;
      function next(i) {
        if (i >= list.length) {
          if (failed) toast('error', 'Move finished with errors', done + ' moved, ' + failed + ' failed.');
          else toast('success', 'Moved', done + (done === 1 ? ' item moved to ' : ' items moved to ') + dest + '.');
          selected = {};
          load();
          return;
        }
        var item = list[i];
        var name = item.split('/').pop();
        var newPath = (dest === '/' ? '' : dest.slice(1)) + '/' + name;
        request(apiPath('/rename'), {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: item, newName: name, newPath: newPath }),
        })
          .then(function () { done += 1; })
          .catch(function () { failed += 1; })
          .then(function () { next(i + 1); });
      }
      next(0);
    });
  }
  function fileUrl(target) { return EDIT_BASE + '/' + target.split('/').filter(Boolean).map(encodeURIComponent).join('/'); }
  function toast(kind, title, text) {
    if (window.notifications && window.notifications.push) {
      window.notifications.push({ kind: kind, title: title, message: text });
    } else if (message) {
      message.textContent = text || title || '';
      message.className = kind === 'error' ? 'file-message error' : 'file-message';
    }
  }
  function notify(text, ok) {
    if (!message) return;
    message.textContent = text;
    message.className = ok === false ? 'file-message error' : 'file-message';
  }
  function request(url, options) {
    return fetch(url, Object.assign({ credentials: 'include' }, options || {}))
      .then(function (response) {
        return response.json().catch(function () { return null; }).then(function (data) {
          if (!response.ok) throw new Error((data && data.error) || 'Request failed');
          return data || {};
        });
      });
  }
  function askPrompt(label, value) {
    if (window.modal && window.modal.prompt) return window.modal.prompt(label, value);
    return Promise.resolve(window.prompt(label, value));
  }
  function askConfirm(text) {
    if (window.modal && window.modal.confirm) return window.modal.confirm(text);
    return Promise.resolve(window.confirm(text));
  }
  function formatBytes(value) {
    if (!value || value <= 0) return '0 B';
    var units = ['B', 'KB', 'MB', 'GB'];
    var amount = value; var index = 0;
    while (amount >= 1024 && index < units.length - 1) { amount /= 1024; index += 1; }
    return amount.toFixed(index === 0 ? 0 : 1) + ' ' + units[index];
  }
  function parentPath() {
    var parts = path.split('/').filter(Boolean);
    parts.pop();
    return '/' + parts.join('/');
  }
  function openEntry(target, isFolder) {
    if (isFolder) { selected = {}; path = target; load(); return; }
    if (window.__airlinkOpenFile) window.__airlinkOpenFile(target);
    else window.location.href = fileUrl(target);
  }
  function copyPath(target) {
    function done() { toast('success', 'Path copied', target); }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(target).then(done, function () { toast('error', 'Copy failed', 'Your browser blocked the clipboard.'); });
    } else {
      toast('error', 'Copy failed', 'Your browser blocked the clipboard.');
    }
  }
  function renderCrumbs() {
    if (!crumbs) return;
    crumbs.textContent = '';
    var parts = path.split('/').filter(Boolean);
    var current = '';
    var home = document.createElement('button');
    home.type = 'button'; home.className = 'link-button'; home.textContent = '/';
    home.addEventListener('click', function () { if (path !== '/') { selected = {}; path = '/'; load(); } });
    crumbs.appendChild(home);
    parts.forEach(function (part) {
      current += '/' + part;
      (function (target) {
        var sep = document.createElement('span');
        sep.className = 'file-explorer-breadcrumb-sep';
        sep.textContent = '/';
        crumbs.appendChild(sep);
        var button = document.createElement('button');
        button.type = 'button'; button.className = 'link-button'; button.textContent = part;
        button.addEventListener('click', function () { if (path !== target) { selected = {}; path = target; load(); } });
        crumbs.appendChild(button);
      })(current);
    });
    if (upBtn) upBtn.disabled = path === '/';
  }
  function renameEntry(target, name) {
    askPrompt('New name', name).then(function (newName) {
      if (!newName || newName === name) return;
      var parts = target.split('/');
      parts.pop();
      parts.push(newName);
      var newPath = '/' + parts.filter(Boolean).join('/');
      request(apiPath('/rename'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: target, newName: newName, newPath: newPath }) })
        .then(function () { toast('success', 'Renamed', name + ' is now ' + newName + '.'); load(); })
        .catch(function (error) { toast('error', 'Rename failed', error.message); });
    });
  }
  function deleteEntry(target, name) {
    askConfirm('Delete ' + name + '?').then(function (ok) {
      if (!ok) return;
      request(apiPath(''), { method: 'DELETE', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: target }) })
        .then(function () { toast('success', 'Deleted', name + ' was removed.'); load(); })
        .catch(function (error) { toast('error', 'Delete failed', error.message); });
    });
  }
  function openMenu(x, y, target, name, isFolder) {
    if (!window.contextMenu) return;
    var items = [];
    if (isFolder) {
      items.push({ label: 'Open', onSelect: function () { openEntry(target, true); } });
    } else {
      items.push({ label: 'Edit', onSelect: function () { openEntry(target, false); } });
      items.push({ label: 'Download', onSelect: function () {
        window.location.href = API + FILES_API + '/download?path=' + encodeURIComponent(target);
      } });
    }
    items.push({ label: 'Copy path', onSelect: function () { copyPath(target); } });
    items.push({ type: 'separator' });
    items.push({ label: 'Rename', onSelect: function () { renameEntry(target, name); } });
    items.push({ label: 'Delete', danger: true, onSelect: function () { deleteEntry(target, name); } });
    window.contextMenu.open(x, y, { title: name, items: items });
  }
  function renderRows() {
    if (!body) return;
    body.textContent = '';
    var visible = visibleEntries();
    if (!visible.length) {
      var empty = document.createElement('div');
      empty.className = 'file-explorer-empty';
      empty.textContent = entries.length ? 'No files match the filter.' : 'This folder is empty. Drop files here to upload them.';
      body.appendChild(empty);
      updateSelection();
      return;
    }
    visible.forEach(function (entry) {
      var isFolder = entry.type === 'directory';
      var target = makePath(entry.name);
      var row = document.createElement('div');
      row.className = 'file-row' + (isFolder ? ' is-folder' : '');
      row.setAttribute('role', 'button');
      row.tabIndex = 0;
      row.setAttribute('data-path', target);
      row.title = isFolder ? 'Open folder' : 'Open in editor';

      var check = document.createElement('input');
      check.type = 'checkbox';
      check.className = 'file-row-check';
      check.setAttribute('aria-label', 'Select ' + entry.name);
      check.checked = !!selected[target];
      check.addEventListener('click', function (e) { e.stopPropagation(); });
      check.addEventListener('change', function () {
        if (check.checked) selected[target] = entry;
        else delete selected[target];
        updateSelection();
      });
      row.appendChild(check);

      var icon = document.createElement('span');
      icon.className = 'file-row-icon';
      icon.innerHTML = iconSvg(fileCategory(entry));
      row.appendChild(icon);

      var name = document.createElement('span');
      name.className = 'file-row-name';
      name.textContent = entry.name;
      row.appendChild(name);

      var meta = document.createElement('span');
      meta.className = 'file-row-meta';
      meta.textContent = isFolder ? 'Folder' : formatBytes(entry.size);
      row.appendChild(meta);

      var more = document.createElement('button');
      more.type = 'button';
      more.className = 'file-row-more';
      more.setAttribute('aria-label', 'Actions for ' + entry.name);
      more.title = 'More actions';
      more.textContent = '\\u22ef';
      more.addEventListener('click', function (e) {
        e.stopPropagation();
        var rect = more.getBoundingClientRect();
        openMenu(rect.left, rect.bottom + 4, target, entry.name, isFolder);
      });
      row.appendChild(more);

      row.addEventListener('click', function (e) {
        if (e.target && e.target.closest && (e.target.closest('.file-row-more') || e.target.closest('input'))) return;
        openEntry(target, isFolder);
      });
      row.addEventListener('keydown', function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openEntry(target, isFolder); }
      });
      row.addEventListener('contextmenu', function (e) {
        e.preventDefault();
        openMenu(e.clientX, e.clientY, target, entry.name, isFolder);
      });
      body.appendChild(row);
    });
    updateSelection();
  }
  function load() {
    renderCrumbs();
    if (body) {
      body.textContent = '';
      var loading = document.createElement('div');
      loading.className = 'file-explorer-empty';
      loading.textContent = 'Loading files…';
      body.appendChild(loading);
    }
    request(apiPath('?path=' + encodeURIComponent(path)))
      .then(function (data) {
        var payload = data.data || {};
        entries = Array.isArray(payload.entries) ? payload.entries : [];
        var valid = {};
        entries.forEach(function (item) {
          var key = makePath(item.name);
          if (selected[key]) valid[key] = item;
        });
        selected = valid;
        if (payload.reachable === false) notify(payload.error || 'Daemon offline.', false);
        else notify(entries.length + (entries.length === 1 ? ' item' : ' items') + ' · right-click or use the menu for more actions.', true);
        renderRows();
      })
      .catch(function (error) { notify(error.message, false); entries = []; renderRows(); });
  }
  async function createNode(kind) {
    var name = await askPrompt(kind === 'folder' ? 'Folder name' : 'File name', '');
    if (!name) return;
    var target = makePath(name);
    var url = kind === 'folder' ? apiPath('/mkdir') : apiPath('/save');
    var payload = kind === 'folder' ? { path: target } : { path: target, content: '' };
    request(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) })
      .then(function () { toast('success', kind === 'folder' ? 'Folder created' : 'File created', name); load(); })
      .catch(function (error) { toast('error', 'Could not create ' + kind, error.message); });
  }
  function readFile(file) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { resolve(String(reader.result || '')); };
      reader.onerror = function () { reject(new Error('Could not read ' + file.name)); };
      reader.readAsDataURL(file);
    });
  }
  function uploadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    var accepted = files.filter(function (file) { return file.size <= 10 * 1024 * 1024; });
    if (accepted.length < files.length) {
      toast('error', 'Upload skipped', 'Files over 10 MB are not supported yet.');
    }
    if (!accepted.length) return;
    var pendingId = 'file-upload';
    if (window.notifications && window.notifications.push) {
      window.notifications.push({ id: pendingId, key: pendingId, kind: 'pending', title: 'Uploading ' + accepted.length + (accepted.length === 1 ? ' file' : ' files'), message: 'Sending files to the server volume…' });
    }
    var succeeded = 0;
    var failed = 0;
    function finish() {
      var title = failed ? 'Upload finished with errors' : 'Upload complete';
      var text = failed ? succeeded + ' uploaded, ' + failed + ' failed.' : succeeded + (succeeded === 1 ? ' file uploaded.' : ' files uploaded.');
      if (window.notifications && window.notifications.push) {
        window.notifications.push({ id: pendingId, key: pendingId, kind: failed ? 'error' : 'success', title: title, message: text });
      } else {
        toast(failed ? 'error' : 'success', title, text);
      }
      load();
    }
    function send(index) {
      if (index >= accepted.length) { finish(); return; }
      var file = accepted[index];
      readFile(file)
        .then(function (content) {
          return request(apiPath('/upload'), { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path: path, fileName: file.name, fileContent: content }) });
        })
        .then(function () { succeeded += 1; })
        .catch(function (error) { failed += 1; toast('error', 'Upload failed', file.name + ': ' + (error.message || 'unknown error')); })
        .then(function () {
          if (index + 1 < accepted.length && window.notifications && window.notifications.push) {
            window.notifications.push({ id: pendingId, key: pendingId, kind: 'pending', title: 'Uploading files', message: 'Uploaded ' + (index + 1) + ' of ' + accepted.length + '…' });
          }
          send(index + 1);
        });
    }
    send(0);
  }
  function renderUploadQueue() {
    if (!uploadList) return;
    uploadList.textContent = '';
    uploadList.hidden = uploadQueue.length === 0;
    uploadQueue.forEach(function (file, index) {
      var item = document.createElement('li');
      var label = document.createElement('span');
      var name = String(file.name || 'file');
      var tooBig = file.size > 10 * 1024 * 1024;
      label.textContent = name + (tooBig ? ' (over 10 MB, skipped)' : '');
      var meta = document.createElement('em');
      meta.textContent = formatBytes(file.size);
      var remove = document.createElement('button');
      remove.type = 'button';
      remove.className = 'file-row-more';
      remove.title = 'Remove from upload list';
      remove.setAttribute('aria-label', 'Remove ' + name);
      remove.innerHTML = '&times;';
      remove.addEventListener('click', function () {
        uploadQueue.splice(index, 1);
        renderUploadQueue();
      });
      item.appendChild(label);
      item.appendChild(meta);
      item.appendChild(remove);
      uploadList.appendChild(item);
    });
    if (uploadStart) {
      var usable = uploadQueue.filter(function (file) { return file.size <= 10 * 1024 * 1024; }).length;
      uploadStart.disabled = usable === 0;
      uploadStart.textContent = usable ? 'Upload ' + usable + (usable === 1 ? ' file' : ' files') : 'Upload files';
    }
  }
  function addUploadFiles(fileList) {
    var files = Array.prototype.slice.call(fileList || []);
    if (!files.length) return;
    files.forEach(function (file) { uploadQueue.push(file); });
    renderUploadQueue();
  }
  function openUploadModal() {
    if (!uploadModal) { if (upload) upload.click(); return; }
    uploadQueue = [];
    renderUploadQueue();
    if (uploadDest) uploadDest.textContent = path === '/' ? '/' : path;
    uploadModal.hidden = false;
    if (uploadDrop) uploadDrop.classList.remove('is-dragover');
  }
  function closeUploadModal() {
    if (!uploadModal) return;
    uploadModal.hidden = true;
    uploadQueue = [];
    if (upload) upload.value = '';
    renderUploadQueue();
  }
  var newFile = document.getElementById('new-file');
  var newFolder = document.getElementById('new-folder');
  var refresh = document.getElementById('file-refresh');
  if (newFile) newFile.addEventListener('click', function () { createNode('file'); });
  if (newFolder) newFolder.addEventListener('click', function () { createNode('folder'); });
  if (refresh) refresh.addEventListener('click', load);
  if (upBtn) upBtn.addEventListener('click', function () { if (path !== '/') { selected = {}; path = parentPath(); load(); } });
  if (filterInput) filterInput.addEventListener('input', function () { filterText = filterInput.value || ''; renderRows(); });
  if (selectAll) selectAll.addEventListener('change', function () {
    var visible = visibleEntries();
    if (selectAll.checked) {
      visible.forEach(function (entry) { selected[makePath(entry.name)] = entry; });
    } else {
      visible.forEach(function (entry) { delete selected[makePath(entry.name)]; });
    }
    renderRows();
  });
  var selArchive = document.getElementById('sel-archive');
  var selMove = document.getElementById('sel-move');
  var selDelete = document.getElementById('sel-delete');
  if (selArchive) selArchive.addEventListener('click', archiveSelected);
  if (selMove) selMove.addEventListener('click', moveSelected);
  if (selDelete) selDelete.addEventListener('click', deleteSelected);
  if (uploadOpen) uploadOpen.addEventListener('click', openUploadModal);
  if (uploadChoose) uploadChoose.addEventListener('click', function () { if (upload) upload.click(); });
  if (uploadClose) uploadClose.addEventListener('click', closeUploadModal);
  if (uploadCancel) uploadCancel.addEventListener('click', closeUploadModal);
  if (uploadModal) uploadModal.addEventListener('click', function (e) { if (e.target === uploadModal) closeUploadModal(); });
  if (uploadStart) uploadStart.addEventListener('click', function () {
    var files = uploadQueue.slice();
    closeUploadModal();
    uploadFiles(files);
  });
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape' && uploadModal && !uploadModal.hidden) closeUploadModal();
  });
  if (uploadDrop) {
    var modalDragDepth = 0;
    uploadDrop.addEventListener('dragenter', function (e) { e.preventDefault(); modalDragDepth += 1; uploadDrop.classList.add('is-dragover'); });
    uploadDrop.addEventListener('dragover', function (e) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    uploadDrop.addEventListener('dragleave', function () { modalDragDepth = Math.max(0, modalDragDepth - 1); if (!modalDragDepth) uploadDrop.classList.remove('is-dragover'); });
    uploadDrop.addEventListener('drop', function (e) {
      e.preventDefault();
      modalDragDepth = 0;
      uploadDrop.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) addUploadFiles(e.dataTransfer.files);
    });
  }
  if (upload) upload.addEventListener('change', function () {
    addUploadFiles(upload.files);
    upload.value = '';
  });
  if (dropZone) {
    dropZone.addEventListener('dragenter', function (e) { e.preventDefault(); dragDepth += 1; dropZone.classList.add('is-dragover'); });
    dropZone.addEventListener('dragover', function (e) { e.preventDefault(); if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy'; });
    dropZone.addEventListener('dragleave', function () { dragDepth = Math.max(0, dragDepth - 1); if (!dragDepth) dropZone.classList.remove('is-dragover'); });
    dropZone.addEventListener('drop', function (e) {
      e.preventDefault();
      dragDepth = 0;
      dropZone.classList.remove('is-dragover');
      if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
        openUploadModal();
        addUploadFiles(e.dataTransfer.files);
      }
    });
  }
  load();
  function refreshFromWindow() { load(); }
  function onFilesLeave() {
    window.removeEventListener('airlink:files-changed', refreshFromWindow);
    window.removeEventListener('airlink:page-leave', onFilesLeave);
  }
  window.addEventListener('airlink:files-changed', refreshFromWindow);
  window.addEventListener('airlink:page-leave', onFilesLeave);
})();`;

const EDITOR_SCRIPT = `(function () {
  var API = window.__AIRLINK_API_BASE__;
  var UUID = window.__AIRLINK_SERVER_UUID__;
  var path = document.getElementById('file-path').value;
  var status = document.getElementById('editor-status');
  var save = document.getElementById('file-save');
  var editorContainer = document.getElementById('monaco-editor');
  if (!save || !editorContainer) return;
  
  var initialContent = window.__FILE_CONTENT__ || '';
  var filePath = window.__FILE_PATH__ || '';
  
  // Determine language from file extension
  var ext = (filePath.split('.').pop() || '').toLowerCase();
  var language = 'plaintext';
  var langMap = {
    'js': 'javascript', 'ts': 'typescript', 'jsx': 'javascript', 'tsx': 'typescript',
    'json': 'json', 'xml': 'xml', 'html': 'html', 'css': 'css', 'scss': 'scss',
    'md': 'markdown', 'py': 'python', 'java': 'java', 'c': 'c', 'cpp': 'cpp',
    'cs': 'csharp', 'go': 'go', 'rs': 'rust', 'php': 'php', 'rb': 'ruby',
    'sh': 'shell', 'bash': 'shell', 'yaml': 'yaml', 'yml': 'yaml',
    'sql': 'sql', 'ini': 'ini', 'properties': 'ini', 'toml': 'ini',
    'dockerfile': 'dockerfile', 'conf': 'ini', 'cfg': 'ini',
    'lua': 'lua', 'r': 'r', 'kt': 'kotlin', 'swift': 'swift',
  };
  if (langMap[ext]) language = langMap[ext];
  
  // Load Monaco editor
  if (window.require) {
    window.require.config({ paths: { vs: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min/vs' } });
    window.require(['vs/editor/editor.main'], function () {
      var editor = monaco.editor.create(editorContainer, {
        value: initialContent,
        language: language,
        theme: 'vs-dark',
        automaticLayout: true,
        minimap: { enabled: true },
        fontSize: 14,
        lineNumbers: 'on',
        wordWrap: 'on',
        scrollBeyondLastLine: false,
        tabSize: 2,
        insertSpaces: true,
      });
      
      save.addEventListener('click', function () {
        save.disabled = true;
        if (status) status.textContent = 'Saving...';
        fetch(API + '/api/servers/' + encodeURIComponent(UUID) + '/files/save', {
          method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path: path, content: editor.getValue() })
        }).then(function (response) {
          if (!response.ok) throw new Error('Save failed');
          if (status) status.textContent = 'Saved.';
          window.location.href = '/server/' + encodeURIComponent(UUID) + '/files?notice=File saved.';
        }).catch(function () {
          if (status) status.textContent = 'Save failed.';
          save.disabled = false;
        });
      });
    });
  } else {
    // Fallback to textarea if Monaco fails to load
    editorContainer.innerHTML = '<textarea id="file-content" class="file-editor mono" spellcheck="false" style="width: 100%; height: 100%; border: none; background: transparent; color: inherit; font-family: monospace; font-size: 14px; padding: 8px;">' + initialContent.replace(/</g, '&lt;').replace(/>/g, '&gt;') + '</textarea>';
    save.addEventListener('click', function () {
      save.disabled = true;
      if (status) status.textContent = 'Saving...';
      var textarea = document.getElementById('file-content');
      fetch(API + '/api/servers/' + encodeURIComponent(UUID) + '/files/save', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ path: path, content: textarea ? textarea.value : '' })
      }).then(function (response) {
        if (!response.ok) throw new Error('Save failed');
        if (status) status.textContent = 'Saved.';
        window.location.href = '/server/' + encodeURIComponent(UUID) + '/files?notice=File saved.';
      }).catch(function () {
        if (status) status.textContent = 'Save failed.';
        save.disabled = false;
      });
    });
  }
})();`;

/**
 * Client shell for the server workspace:
 * - Opens files in a draggable, resizable, full-screenable floating window.
 * - Switches server tabs with fetch + DOM swap so the window stays open.
 * - Keeps the window state across reloads on the same server, and clears it
 *   when the user leaves the server pages.
 */
export function workspaceShellScript(id: string, kind: 'server' | 'website' = 'server'): string {
  const apiBase = JSON.stringify(config.apiBaseUrl);
  const idJson = JSON.stringify(id);
  const kindJson = JSON.stringify(kind);
  return `(function () {
  if (window.__airlinkServerShell) return;
  var API = ${apiBase};
  var UUID = ${idJson};
  var KIND = ${kindJson};
  if (!API || !UUID) return;

  var STORAGE_KEY = KIND === 'website' ? 'airlink:websiteEditorWindow' : 'airlink:editorWindow';
  var TABS = KIND === 'website'
    ? ['console', 'files', 'domains', 'software', 'settings']
    : ['console', 'files', 'worlds', 'startup', 'backups', 'sftp', 'settings'];
  var FILE_API = API + (KIND === 'website'
    ? '/api/websites/' + encodeURIComponent(UUID) + '/files'
    : '/api/servers/' + encodeURIComponent(UUID) + '/files');
  var PATH_PREFIX = (KIND === 'website' ? '/websites/' : '/server/') + UUID;
  var state = null;
  var zIndex = 1000;
  var persistTimer = null;
  var monacoCallbacks = [];
  var monacoLoading = false;
  var monacoFailed = false;

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function isServerPath(pathname) {
    var prefix = PATH_PREFIX;
    if (pathname === prefix || pathname === prefix + '/') return true;
    if (pathname.indexOf(prefix + '/') !== 0) return false;
    var rest = pathname.slice(prefix.length + 1);
    var parts = rest.split('/');
    if (parts.length === 1) return TABS.indexOf(parts[0]) !== -1;
    if (parts.length === 2) return parts[1] === '' && TABS.indexOf(parts[0]) !== -1;
    return false;
  }

  // ── Persist the open window across reloads on this server ───────────────
  function getContent() {
    if (!state) return '';
    if (state.editor && state.monacoReady) {
      try { return state.editor.getValue(); } catch (e) { return state.content || ''; }
    }
    if (state.useTextarea && state.textarea) return state.textarea.value;
    return state.content || '';
  }

  function persist() {
    try {
      if (!state || !state.el) {
        sessionStorage.removeItem(STORAGE_KEY);
        return;
      }
      sessionStorage.setItem(STORAGE_KEY, JSON.stringify({
        uuid: UUID,
        path: state.path,
        content: getContent(),
        dirty: !!state.dirty,
        rect: state.rect,
        fullscreen: !!state.fullscreen,
        minimized: !!state.minimized
      }));
    } catch (e) { /* storage can be blocked */ }
  }

  function schedulePersist() {
    if (persistTimer) clearTimeout(persistTimer);
    persistTimer = setTimeout(function () { persistTimer = null; persist(); }, 400);
  }

  // ── Monaco loader (shared by every file opened in the window) ────────────
  function ensureMonaco(callback) {
    if (window.monaco && window.monaco.editor) { callback(false); return; }
    if (monacoFailed) { callback(true); return; }
    monacoCallbacks.push(callback);
    if (monacoLoading) return;
    monacoLoading = true;
    var settled = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      monacoLoading = false;
      if (!ok) monacoFailed = true;
      var callbacks = monacoCallbacks.slice();
      monacoCallbacks = [];
      callbacks.forEach(function (fn) { try { fn(!ok); } catch (e) { /* ignore */ } });
    }
    function loadMain() {
      try {
        window.require.config({ paths: { vs: 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min/vs' } });
        window.require(['vs/editor/editor.main'], function () { finish(true); });
      } catch (e) { finish(false); }
    }
    if (window.require && window.require.config) { loadMain(); return; }
    var script = document.createElement('script');
    script.src = 'https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min/vs/loader.min.js';
    script.onload = loadMain;
    script.onerror = function () { finish(false); };
    document.head.appendChild(script);
    setTimeout(function () { if (!settled) finish(false); }, 12000);
  }

  function languageFor(filePath) {
    var ext = (filePath.split('.').pop() || '').toLowerCase();
    var map = {
      'js': 'javascript', 'ts': 'typescript', 'jsx': 'javascript', 'tsx': 'typescript',
      'json': 'json', 'xml': 'xml', 'html': 'html', 'css': 'css', 'scss': 'scss',
      'md': 'markdown', 'py': 'python', 'java': 'java', 'c': 'c', 'cpp': 'cpp',
      'cs': 'csharp', 'go': 'go', 'rs': 'rust', 'php': 'php', 'rb': 'ruby',
      'sh': 'shell', 'bash': 'shell', 'yaml': 'yaml', 'yml': 'yaml',
      'sql': 'sql', 'ini': 'ini', 'properties': 'ini', 'toml': 'ini',
      'dockerfile': 'dockerfile', 'conf': 'ini', 'cfg': 'ini',
      'lua': 'lua', 'r': 'r', 'kt': 'kotlin', 'swift': 'swift'
    };
    return map[ext] || 'plaintext';
  }

  // ── Floating window ───────────────────────────────────────────────────────
  function setStatus(text) {
    if (state && state.statusEl) state.statusEl.textContent = text || '';
  }

  function bringToFront() {
    if (!state) return;
    zIndex += 1;
    state.el.style.zIndex = String(zIndex);
  }

  function updateRect() {
    if (!state) return;
    state.el.style.left = state.rect.x + 'px';
    state.el.style.top = state.rect.y + 'px';
    state.el.style.width = state.rect.width + 'px';
    state.el.style.height = state.rect.height + 'px';
  }

  function updateChrome() {
    if (!state) return;
    var name = state.path.split('/').pop() || 'file';
    state.nameEl.textContent = name + (state.dirty && !state.useTextarea ? ' \u2022' : (state.dirty ? ' \u2022' : ''));
    state.pathEl.textContent = state.path;
    state.el.classList.toggle('is-dirty', !!state.dirty);
    if (state.dirty) {
      setStatus('Unsaved changes');
    } else if (state.statusEl.textContent === 'Unsaved changes') {
      setStatus('');
    }
  }

  function applyWindowState() {
    if (!state) return;
    state.el.classList.toggle('is-fullscreen', !!state.fullscreen);
    state.el.classList.toggle('is-minimized', !!state.minimized);
    updateRect();
    if (state.editor) {
      setTimeout(function () {
        if (state && state.editor) { try { state.editor.layout(); } catch (e) { /* ignore */ } }
      }, 60);
    }
  }

  function confirmAction(message) {
    if (window.modal && window.modal.confirm) return window.modal.confirm(message);
    return Promise.resolve(window.confirm(message));
  }

  function useTextarea(content) {
    if (!state) return;
    state.useTextarea = true;
    state.monacoReady = false;
    state.editorContainer.style.display = 'none';
    state.textarea.style.display = '';
    state.textarea.value = content;
    state.content = content;
    updateChrome();
    setStatus(state.dirty ? 'Unsaved changes' : '');
    setTimeout(function () { if (state && state.useTextarea) { try { state.textarea.focus(); } catch (e) {} } }, 20);
  }

  function loadIntoEditor(content, filePath, initialDirty) {
    if (!state) return;
    state.content = content;
    state.dirty = !!initialDirty;
    state.useTextarea = false;
    state.textarea.style.display = 'none';
    state.editorContainer.style.display = '';
    if (state.editor && state.monacoReady) {
      try {
        state.suppressChange = true;
        state.editor.setValue(content);
        if (window.monaco && window.monaco.editor) {
          window.monaco.editor.setModelLanguage(state.editor.getModel(), languageFor(filePath));
        }
      } catch (e) { /* keep the editor usable */ }
      state.suppressChange = false;
      try { state.editor.layout(); } catch (e) { /* ignore */ }
      updateChrome();
      setStatus(state.dirty ? 'Unsaved changes' : '');
      return;
    }
    setStatus('Loading editor...');
    ensureMonaco(function (failed) {
      if (!state) return;
      if (failed || !window.monaco || !window.monaco.editor) {
        useTextarea(content);
        return;
      }
      if (!state.editor) {
        state.editor = window.monaco.editor.create(state.editorContainer, {
          value: content,
          language: languageFor(filePath),
          theme: document.documentElement.classList.contains('dark') ? 'vs-dark' : 'vs',
          automaticLayout: true,
          minimap: { enabled: true },
          fontSize: 13.5,
          lineNumbers: 'on',
          wordWrap: 'on',
          scrollBeyondLastLine: false,
          tabSize: 2,
          insertSpaces: true
        });
        state.monacoReady = true;
        state.editor.onDidChangeModelContent(function () {
          if (!state || state.suppressChange) return;
          if (!state.dirty) {
            state.dirty = true;
            updateChrome();
          } else {
            setStatus('Unsaved changes');
          }
          schedulePersist();
        });
        try { state.editor.layout(); } catch (e) { /* ignore */ }
      } else {
        try {
          state.suppressChange = true;
          state.editor.setValue(content);
          window.monaco.editor.setModelLanguage(state.editor.getModel(), languageFor(filePath));
        } catch (e) { /* ignore */ }
        state.suppressChange = false;
      }
      state.dirty = !!initialDirty;
      updateChrome();
      setStatus(state.dirty ? 'Unsaved changes' : '');
      applyWindowState();
    });
  }

  function bindDrag(el, bar) {
    var drag = null;
    bar.addEventListener('pointerdown', function (e) {
      if (!state) return;
      if (e.button !== undefined && e.button !== 0) return;
      var target = e.target;
      if (target && target.closest && target.closest('button')) return;
      if (state.fullscreen || state.minimized) return;
      drag = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, x: state.rect.x, y: state.rect.y };
      try { bar.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
    });
    bar.addEventListener('pointermove', function (e) {
      if (!drag || !state || e.pointerId !== drag.pointerId) return;
      var nx = drag.x + (e.clientX - drag.startX);
      var ny = drag.y + (e.clientY - drag.startY);
      state.rect.x = clamp(nx, -(state.rect.width - 120), window.innerWidth - 120);
      state.rect.y = clamp(ny, 0, Math.max(0, window.innerHeight - 40));
      updateRect();
    });
    function endDrag(e) {
      if (!drag) return;
      drag = null;
      try { if (e && e.pointerId !== undefined) bar.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      persist();
      if (state && state.editor) { try { state.editor.layout(); } catch (err) { /* ignore */ } }
    }
    bar.addEventListener('pointerup', endDrag);
    bar.addEventListener('pointercancel', endDrag);
    bar.addEventListener('dblclick', function (e) {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      toggleFullscreen();
    });
  }

  function bindResize(handle) {
    var resize = null;
    handle.addEventListener('pointerdown', function (e) {
      if (!state) return;
      if (state.fullscreen || state.minimized) return;
      resize = { pointerId: e.pointerId, startX: e.clientX, startY: e.clientY, width: state.rect.width, height: state.rect.height };
      try { handle.setPointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      e.preventDefault();
      e.stopPropagation();
    });
    handle.addEventListener('pointermove', function (e) {
      if (!resize || !state || e.pointerId !== resize.pointerId) return;
      var maxWidth = Math.max(360, window.innerWidth - state.rect.x);
      var maxHeight = Math.max(220, window.innerHeight - state.rect.y);
      state.rect.width = clamp(resize.width + (e.clientX - resize.startX), 360, maxWidth);
      state.rect.height = clamp(resize.height + (e.clientY - resize.startY), 220, maxHeight);
      updateRect();
    });
    function endResize(e) {
      if (!resize) return;
      resize = null;
      try { if (e && e.pointerId !== undefined) handle.releasePointerCapture(e.pointerId); } catch (err) { /* ignore */ }
      persist();
      if (state && state.editor) { try { state.editor.layout(); } catch (err) { /* ignore */ } }
    }
    handle.addEventListener('pointerup', endResize);
    handle.addEventListener('pointercancel', endResize);
  }

  function toggleFullscreen(force) {
    if (!state) return;
    state.fullscreen = typeof force === 'boolean' ? force : !state.fullscreen;
    if (state.fullscreen) state.minimized = false;
    applyWindowState();
    persist();
  }

  function toggleMinimize() {
    if (!state) return;
    state.minimized = !state.minimized;
    if (state.minimized) state.fullscreen = false;
    applyWindowState();
    persist();
  }

  function destroyWindow() {
    if (!state) return;
    if (state.editor) { try { state.editor.dispose(); } catch (e) { /* ignore */ } }
    if (state.el && state.el.parentNode) state.el.parentNode.removeChild(state.el);
    state = null;
    try { sessionStorage.removeItem(STORAGE_KEY); } catch (e) { /* ignore */ }
  }

  function requestClose() {
    if (!state) return;
    if (state.dirty) {
      confirmAction('Close without saving?').then(function (ok) { if (ok) destroyWindow(); });
    } else {
      destroyWindow();
    }
  }

  function saveFile() {
    if (!state) return;
    var st = state;
    var content = getContent();
    st.saveBtn.disabled = true;
    setStatus('Saving...');
    fetch(FILE_API + '/save', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ path: st.path, content: content })
    }).then(function (response) {
      if (!response.ok) {
        return response.text().then(function (body) {
          var message = 'Save failed.';
          try {
            var parsed = JSON.parse(body);
            if (parsed && parsed.error) message = parsed.error;
          } catch (e) { /* plain text error */ }
          throw new Error(message);
        });
      }
      return response.text();
    }).then(function () {
      if (!state || state !== st) return;
      st.dirty = false;
      st.content = content;
      updateChrome();
      setStatus('Saved.');
      persist();
      try { window.dispatchEvent(new CustomEvent('airlink:files-changed')); } catch (e) { /* ignore */ }
    }).catch(function (error) {
      if (!state || state !== st) return;
      setStatus(error && error.message ? error.message : 'Save failed.');
    }).then(function () {
      if (state && state === st) st.saveBtn.disabled = false;
    });
  }

  function openFileWindow(filePath, content, options) {
    options = options || {};
    if (state && state.el && document.body.contains(state.el)) {
      state.path = filePath;
      state.minimized = false;
      loadIntoEditor(content, filePath, !!options.dirty);
      applyWindowState();
      bringToFront();
      persist();
      return;
    }

    var defaultWidth = Math.min(780, Math.max(360, window.innerWidth - 40));
    var defaultHeight = Math.min(580, Math.max(240, window.innerHeight - 120));
    var savedRect = options.rect && typeof options.rect.x === 'number'
      ? options.rect
      : { x: Math.max(16, Math.floor((window.innerWidth - defaultWidth) / 2)), y: 72, width: defaultWidth, height: defaultHeight };
    var rect = {
      x: clamp(savedRect.x, -(savedRect.width - 120), window.innerWidth - 120),
      y: clamp(savedRect.y, 0, Math.max(0, window.innerHeight - 40)),
      width: clamp(savedRect.width, 360, Math.max(360, window.innerWidth)),
      height: clamp(savedRect.height, 220, Math.max(220, window.innerHeight))
    };

    var el = document.createElement('div');
    el.className = 'file-window';
    el.id = 'airlink-file-window';
    el.setAttribute('role', 'dialog');
    el.setAttribute('aria-label', 'File editor');
    el.innerHTML =
      '<div class="file-window-bar" data-drag-handle>' +
        '<div class="file-window-lights">' +
          '<button type="button" class="file-window-light close" data-win="close" title="Close" aria-label="Close"></button>' +
          '<button type="button" class="file-window-light min" data-win="min" title="Minimize" aria-label="Minimize"></button>' +
          '<button type="button" class="file-window-light full" data-win="full" title="Full screen" aria-label="Full screen"></button>' +
        '</div>' +
        '<div class="file-window-title"><span class="file-window-name"></span><span class="file-window-path"></span></div>' +
        '<div class="file-window-bar-spacer"></div>' +
      '</div>' +
      '<div class="file-window-body">' +
        '<div class="file-window-editor"></div>' +
        '<textarea class="file-window-textarea mono" spellcheck="false" style="display:none"></textarea>' +
      '</div>' +
      '<div class="file-window-footer">' +
        '<span class="file-window-status muted small"></span>' +
        '<button type="button" class="button button-primary button-small file-window-save">Save</button>' +
      '</div>' +
      '<div class="file-window-resize" data-resize-handle title="Drag to resize"></div>';
    document.body.appendChild(el);

    var bar = el.querySelector('.file-window-bar');
    var textarea = el.querySelector('.file-window-textarea');
    state = {
      el: el,
      bar: bar,
      nameEl: el.querySelector('.file-window-name'),
      pathEl: el.querySelector('.file-window-path'),
      editorContainer: el.querySelector('.file-window-editor'),
      textarea: textarea,
      saveBtn: el.querySelector('.file-window-save'),
      statusEl: el.querySelector('.file-window-status'),
      editor: null,
      monacoReady: false,
      suppressChange: false,
      useTextarea: false,
      path: filePath,
      content: content,
      dirty: !!options.dirty,
      rect: rect,
      fullscreen: !!options.fullscreen,
      minimized: !!options.minimized
    };

    el.querySelector('[data-win="close"]').addEventListener('click', function (e) { e.stopPropagation(); requestClose(); });
    el.querySelector('[data-win="min"]').addEventListener('click', function (e) { e.stopPropagation(); toggleMinimize(); });
    el.querySelector('[data-win="full"]').addEventListener('click', function (e) { e.stopPropagation(); toggleFullscreen(); });
    state.saveBtn.addEventListener('click', saveFile);
    textarea.addEventListener('input', function () {
      if (!state) return;
      state.content = textarea.value;
      if (!state.dirty) {
        state.dirty = true;
        updateChrome();
      } else {
        setStatus('Unsaved changes');
      }
      schedulePersist();
    });
    bindDrag(el, bar);
    bindResize(el.querySelector('.file-window-resize'));

    el.addEventListener('pointerdown', bringToFront);
    applyWindowState();
    updateChrome();
    loadIntoEditor(content, filePath, !!options.dirty);
    bringToFront();
    persist();
  }

  window.__airlinkOpenFile = function (filePath) {
    if (!filePath) return;
    if (state && state.el && state.path === filePath) {
      if (state.minimized) toggleMinimize();
      bringToFront();
      return;
    }
    function load() {
      fetch(FILE_API + '/content?path=' + encodeURIComponent(filePath), { credentials: 'include' })
        .then(function (response) {
          if (!response.ok) {
            return response.text().then(function (body) {
              var message = 'Could not read the file.';
              try {
                var parsed = JSON.parse(body);
                if (parsed && parsed.error) message = parsed.error;
              } catch (e) { /* plain text error */ }
              throw new Error(message);
            });
          }
          return response.text();
        })
        .then(function (content) { openFileWindow(filePath, content, {}); })
        .catch(function (error) {
          var message = error && error.message ? error.message : 'Could not read the file.';
          if (window.modal && window.modal.alert) window.modal.alert(message);
          else window.alert(message);
        });
    }
    if (state && state.dirty) {
      confirmAction('Discard unsaved changes in ' + (state.path.split('/').pop() || 'this file') + '?').then(function (ok) { if (ok) load(); });
    } else {
      load();
    }
  };

  // ── In-page navigation between the tabs of this server ───────────────────
  var navSeq = 0;

  function executeScripts(container) {
    var scripts = Array.prototype.slice.call(container.querySelectorAll('script'));
    scripts.forEach(function (old) {
      var script = document.createElement('script');
      for (var i = 0; i < old.attributes.length; i++) {
        var attr = old.attributes[i];
        if (attr.name === 'src') script.src = attr.value;
        else script.setAttribute(attr.name, attr.value);
      }
      if (!old.src) script.textContent = old.textContent;
      old.parentNode.replaceChild(script, old);
    });
  }

  function loadPage(url, fromHistory) {
    var seq = ++navSeq;
    fetch(url, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-Airlink-Partial': '1' } })
      .then(function (response) {
        if (!response.ok) throw new Error('load failed');
        var type = response.headers.get('content-type') || '';
        if (type.indexOf('text/html') === -1) throw new Error('not html');
        return response.text();
      })
      .then(function (html) {
        if (seq !== navSeq) return;
        var parsed = new DOMParser().parseFromString(html, 'text/html');
        var next = parsed.getElementById('page-content');
        var current = document.getElementById('page-content');
        if (!next || !current) throw new Error('page content missing');
        window.dispatchEvent(new CustomEvent('airlink:page-leave'));
        current.innerHTML = next.innerHTML;
        if (parsed.title) document.title = parsed.title;
        executeScripts(current);
        current.classList.remove('page-swap-enter');
        void current.offsetWidth;
        current.classList.add('page-swap-enter');
        window.setTimeout(function () { current.classList.remove('page-swap-enter'); }, 250);
        if (!fromHistory) history.pushState({}, '', url);
        window.scrollTo(0, 0);
      })
      .catch(function () { window.location.href = url; });
  }

  document.addEventListener('click', function (event) {
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    var link = event.target && event.target.closest ? event.target.closest('a[href]') : null;
    if (!link) return;
    if (link.target && link.target !== '_self') return;
    if (link.hasAttribute('download')) return;
    var href = link.getAttribute('href') || '';
    if (!href || href.charAt(0) === '#') return;
    var url;
    try { url = new URL(link.href, window.location.href); } catch (e) { return; }
    if (url.origin !== window.location.origin) return;
    if (!isServerPath(url.pathname)) return;
    event.preventDefault();
    var next = url.pathname + url.search + url.hash;
    var here = window.location.pathname + window.location.search + window.location.hash;
    if (next === here) return;
    loadPage(next, false);
  });

  window.addEventListener('popstate', function () {
    if (isServerPath(window.location.pathname)) {
      loadPage(window.location.pathname + window.location.search + window.location.hash, true);
    } else {
      window.location.reload();
    }
  });

  window.addEventListener('pagehide', persist);
  window.addEventListener('beforeunload', persist);

  window.__airlinkServerShell = { uuid: UUID, kind: KIND };

  // Restore an editor window that was open before a reload on this server.
  try {
    var raw = sessionStorage.getItem(STORAGE_KEY);
    if (raw) {
      var saved = JSON.parse(raw);
      if (saved && saved.uuid === UUID && saved.path) {
        openFileWindow(saved.path, saved.content || '', {
          dirty: !!saved.dirty,
          rect: saved.rect,
          fullscreen: !!saved.fullscreen,
          minimized: !!saved.minimized
        });
      } else {
        sessionStorage.removeItem(STORAGE_KEY);
      }
    }
  } catch (e) { /* storage can be blocked */ }
})();`;
}

function ServerTabs({ uuid, active, tabs = TABS }: { uuid: string; active: ServerTab; tabs?: Array<{ id: ServerTab; label: string }> }) {
  return (
    <nav class="server-tabs" aria-label="Server sections">
      {tabs.map((tab) => (
        <a
          href={tab.id === 'console' ? `/server/${encodeURIComponent(uuid)}/` : `/server/${encodeURIComponent(uuid)}/${tab.id}`}
          class={`server-tab${tab.id === active ? ' active' : ''}`}
        >
          {tab.label}
        </a>
      ))}
    </nav>
  );
}

function ConsoleTab({ server, status, addresses = [] }: { server: ServerSummary; status?: ServerStatus | null; addresses?: ServerPanelInfo['addresses'] }) {
  const state = status?.reachable === false
    ? 'Daemon offline'
    : status?.state === 'installing'
      ? 'Installing'
      : status?.running
        ? 'Running'
        : 'Stopped';
  const ports = (() => {
    try {
      const entries: unknown = JSON.parse(server.Ports || '[]');
      if (!Array.isArray(entries)) return '';
      const first = (entries[0] as { Port?: unknown } | undefined)?.Port;
      // Stored ports look like "25575:25575"; show only the host port once.
      return first ? String(first).split(':')[0] : '';
    } catch {
      return '';
    }
  })();
  const ipText = `${server.node.address}${ports ? ':' + ports : ''}`;

  return (
    <>
      {/* Left side: Console only (no power bar) */}
      <div class="flex flex-col lg:flex-row gap-5 mt-6">
        <div class="w-full lg:w-2/3 flex flex-col min-w-0 gap-4">
          <p id="server-banner" class="server-banner" hidden={!(server.Installing || status?.state === 'installing')}>
            Installation is in progress. This page will show lifecycle messages when the daemon is online.
          </p>
          <div id="eula-prompt" class="eula-prompt" hidden>
            <div>
              <strong>Accept the Minecraft EULA to start this server</strong>
              <p class="muted small">
                The server stopped because the Minecraft EULA is not accepted yet. Accepting writes
                <span class="mono">eula=true</span> to <span class="mono">eula.txt</span>. Start the server again after you accept.
              </p>
            </div>
            <form method="post" action={`/server/${encodeURIComponent(server.UUID)}/eula`} class="inline-form">
              <button type="submit" class="button button-primary button-small">Accept EULA</button>
            </form>
          </div>
          <section class="console-card flex-1">
            <div id="console-output" class="console-output mono" aria-live="polite" />
            <form id="console-command-form" class="console-form">
              <input id="console-command" type="text" autocomplete="off" placeholder="Type a command and press Enter" />
              <button type="submit" class="console-send-btn">Send</button>
            </form>
          </section>
        </div>

        {/* Right side: Stats */}
        <div class="w-full lg:w-1/3 mt-4 lg:mt-0 flex flex-col space-y-3">
          {/* Status Card with Power buttons */}
          <div class="stats-card overflow-hidden card relative" style="--i:0">
            <canvas id="statusChart" class="absolute inset-0 w-full h-full opacity-40" />
            <div class="relative z-10">
              <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">Status</h2>
              <p id="server-state" class="mt-1 text-lg font-medium tracking-tight text-neutral-800 dark:text-white leading-snug">{state}</p>
              <p id="status-msg" class="text-xs font-medium mt-0.5 leading-snug transition-all duration-300 opacity-0 translate-y-1 pointer-events-none" />
              <div class="power-buttons mt-3 flex gap-2">
                <button type="button" id="power-start" class="button button-primary button-small flex-1" data-power="start">Start</button>
                <button type="button" id="power-restart" class="button button-small flex-1" data-power="restart">Restart</button>
                <button type="button" id="power-stop" class="button button-small flex-1" data-power="stop">Stop</button>
                <button type="button" id="power-kill" class="button button-danger button-small flex-1" data-power="kill" style="display:none">Kill</button>
              </div>
            </div>
          </div>

          {/* IP Address Card - below status */}
          <div class="stats-card overflow-hidden card relative" style="--i:1">
            <div class="relative z-10">
              <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">IP address</h2>
              {addresses.length > 0 ? addresses.map((address, index) => {
                const value = `${address.host}:${address.port}`;
                return (
                  <div class="ip-line" key={`${address.label}-${address.port}`}>
                    <div class="min-w-0">
                      <span class="muted small">{address.label} · {address.protocol.toUpperCase()}</span>
                      <p id={index === 0 ? 'server-ip-text' : undefined} class="text-sm font-medium font-mono tracking-tight text-neutral-800 dark:text-white break-all">{value}</p>
                    </div>
                    <button
                      type="button"
                      id={index === 0 ? 'copy-ip-btn' : undefined}
                      class="button button-small"
                      data-copy-value={value}
                      title={`Copy ${address.label} address`}
                    >
                      Copy
                    </button>
                  </div>
                );
              }) : (
                <div class="ip-line">
                  <p id="server-ip-text" class="text-sm font-medium font-mono tracking-tight text-neutral-800 dark:text-white break-all">{ipText}</p>
                  <button type="button" id="copy-ip-btn" class="button button-small" title="Copy IP address">Copy</button>
                </div>
              )}
            </div>
          </div>

          {/* RAM Usage Card */}
          <div class="stats-card overflow-hidden card relative" style="--i:2">
            <canvas id="ramChart" class="absolute inset-0 w-full h-full opacity-40" />
            <div class="relative z-10">
              <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">RAM usage</h2>
              <p id="server-memory" class="mt-1 text-lg font-medium tracking-tight text-neutral-800 dark:text-white">0% (0 MB / 0 MB)</p>
            </div>
          </div>

          {/* CPU Usage Card */}
          <div class="stats-card overflow-hidden card relative" style="--i:3">
            <canvas id="cpuChart" class="absolute inset-0 w-full h-full opacity-40" />
            <div class="relative z-10">
              <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">CPU usage</h2>
              <p id="server-cpu" class="mt-1 text-lg font-medium tracking-tight text-neutral-800 dark:text-white">0%</p>
            </div>
          </div>

          {/* Disk Usage Card */}
          <div class="stats-card overflow-hidden card relative" style="--i:4">
            <canvas id="diskChart" class="absolute inset-0 w-full h-full opacity-40" />
            <div class="relative z-10">
              <h2 class="text-sm font-medium text-neutral-500 dark:text-neutral-400">Disk usage</h2>
              <p id="server-disk" class="mt-1 text-lg font-medium tracking-tight text-neutral-800 dark:text-white">-</p>
            </div>
          </div>
        </div>
      </div>

      <script src="https://cdnjs.cloudflare.com/ajax/libs/Chart.js/3.7.0/chart.min.js" />
      <script dangerouslySetInnerHTML={{ __html: CONSOLE_SCRIPT }} />
    </>
  );
}


export function FilesTab({ files, filesApi, editBase }: { files?: ServerFiles | null; filesApi: string; editBase: string }) {
  return (
    <section class="file-explorer" id="file-manager" data-files-api={filesApi} data-edit-base={editBase}>
      <div class="file-explorer-toolbar">
        <div class="file-explorer-breadcrumb" id="file-breadcrumb" />
        <div class="file-explorer-actions">
          <label class="file-select-all" title="Select all files"><input id="file-select-all" type="checkbox" aria-label="Select all files" />All</label>
          <input id="file-filter" class="file-explorer-filter" type="search" placeholder="Filter files…" autocomplete="off" aria-label="Filter files" />
          <button type="button" id="file-up" class="file-explorer-btn" title="Go to the parent folder" disabled>&larr; Up</button>
          <button type="button" id="new-folder" class="file-explorer-btn" title="New folder">+ Folder</button>
          <button type="button" id="new-file" class="file-explorer-btn" title="New file">+ File</button>
          <button type="button" id="file-upload-open" class="file-explorer-btn" title="Upload files (up to 10 MB each)">Upload</button>
          <input id="file-upload" type="file" multiple hidden />
          <button type="button" id="file-refresh" class="file-explorer-btn" title="Refresh">Refresh</button>
        </div>
      </div>
      <p id="file-message" class="file-message">
        {files?.reachable === false ? files.error : 'Drop files on this list to upload them. Right-click a file for more actions.'}
      </p>
      <div class="file-explorer-body" id="file-drop">
        <div class="file-explorer-grid" id="file-rows" />
      </div>
      <div id="file-select-bar" class="file-select-bar" hidden>
        <span id="file-select-count" class="small">0 selected</span>
        <div class="file-select-actions">
          <button type="button" id="sel-archive" class="button button-small">Archive</button>
          <button type="button" id="sel-move" class="button button-small">Move</button>
          <button type="button" id="sel-delete" class="button button-small button-danger">Delete</button>
        </div>
      </div>
      <div id="file-upload-modal" class="file-upload-overlay" hidden>
        <div class="file-upload-dialog" role="dialog" aria-modal="true" aria-labelledby="file-upload-title">
          <div class="file-upload-head">
            <h3 id="file-upload-title">Upload files</h3>
            <button type="button" id="file-upload-close" class="file-row-more" aria-label="Close upload dialog">&times;</button>
          </div>
          <p class="file-upload-dest">Target folder: <strong id="file-upload-dest">/</strong> · up to 10 MB per file</p>
          <div id="file-upload-drop" class="file-upload-drop">
            <strong>Drag files here</strong>
            <span>or pick them from your computer</span>
            <button type="button" id="file-upload-choose" class="button button-small button-primary">Choose files</button>
          </div>
          <ul id="file-upload-list" class="file-upload-list" hidden />
          <div class="file-upload-actions">
            <button type="button" id="file-upload-cancel" class="button button-small">Cancel</button>
            <button type="button" id="file-upload-start" class="button button-small button-primary" disabled>Upload files</button>
          </div>
        </div>
      </div>
      <script dangerouslySetInnerHTML={{ __html: FILES_SCRIPT }} />
    </section>
  );
}

const VERSION_SELECTOR_SCRIPT = `
(function () {
  var dataEl = document.getElementById('versionSelectorData');
  var form = document.getElementById('versionSelectorForm');
  if (!dataEl || !form) return;
  var data = {};
  try { data = JSON.parse(dataEl.textContent || '{}'); } catch (e) { return; }
  var groups = Array.isArray(data.groups) ? data.groups : [];
  var major = document.getElementById('versionMajor');
  var detail = document.getElementById('versionDetail');
  var latestBtn = document.getElementById('versionUseLatest');
  if (!major || !detail || groups.length === 0) return;

  function groupFor(name) {
    for (var i = 0; i < groups.length; i += 1) {
      if (groups[i].major === name) return groups[i];
    }
    return groups[0];
  }

  function fillDetail(groupName, preferred) {
    var group = groupFor(groupName);
    detail.innerHTML = '';
    if (!group) return;
    for (var i = 0; i < group.versions.length; i += 1) {
      var opt = document.createElement('option');
      opt.value = group.versions[i];
      opt.textContent = group.versions[i];
      if (group.versions[i] === preferred) opt.selected = true;
      detail.appendChild(opt);
    }
  }

  function fillMajor() {
    major.innerHTML = '';
    for (var i = 0; i < groups.length; i += 1) {
      var opt = document.createElement('option');
      opt.value = groups[i].major;
      opt.textContent = groups[i].major;
      if (groups[i].major === data.currentMajor) opt.selected = true;
      major.appendChild(opt);
    }
  }

  fillMajor();
  fillDetail(data.currentMajor, data.current);
  major.addEventListener('change', function () { fillDetail(major.value, ''); });
  if (latestBtn) {
    latestBtn.addEventListener('click', function () {
      var top = groups[0];
      if (!top) return;
      major.value = top.major;
      fillDetail(top.major, top.versions[0]);
      form.submit();
    });
  }
})();`;

function VersionSelector({ server, version }: { server: ServerSummary; version: ServerVersionInfo }) {
  const action = `/server/${encodeURIComponent(server.UUID)}/version`;
  const currentMajor = version.currentMajor || version.groups[0]?.major || '';
  const currentGroup = version.groups.find((group) => group.major === currentMajor) ?? version.groups[0];
  const detailVersions = currentGroup?.versions ?? [];
  const data = JSON.stringify({
    groups: version.groups,
    current: version.current,
    currentMajor,
    latest: version.latest,
  }).replace(/</g, '\\u003c');

  return (
    <div class="version-selector section-spacing">
      <h3>Server version</h3>
      <p class="muted small">
        Live list from <a href={version.sourceUrl} target="_blank" rel="noreferrer">{version.sourceLabel}</a>.
        Pick a major version, then a detailed version.
      </p>
      <p class="muted small">
        Current: <strong class="mono">{version.current || 'unknown'}</strong>{' '}
        {version.updateAvailable
          ? <span class="badge badge-blue">Update available: {version.latest}</span>
          : <span class="badge badge-neutral">Up to date</span>}
      </p>
      <form id="versionSelectorForm" method="post" action={action} class="inline-form">
        <label>
          {version.label} - major
          <select id="versionMajor">
            {version.groups.map((group) => (
              <option value={group.major} selected={group.major === currentMajor}>{group.major}</option>
            ))}
          </select>
        </label>
        <label>
          {version.label} - detailed
          <select id="versionDetail" name="version">
            {detailVersions.map((item) => (
              <option value={item} selected={item === version.current}>{item}</option>
            ))}
          </select>
        </label>
        <button type="submit" class="button button-primary button-small">Apply version</button>
        {version.updateAvailable && (
          <button type="button" id="versionUseLatest" class="button button-small">
            Update to latest ({version.latest})
          </button>
        )}
      </form>
      <script type="application/json" id="versionSelectorData" dangerouslySetInnerHTML={{ __html: data }} />
      <script dangerouslySetInnerHTML={{ __html: VERSION_SELECTOR_SCRIPT }} />
    </div>
  );
}

function StartupTab({ server, startup, canEdit }: { server: ServerSummary; startup?: ServerStartup | null; canEdit: boolean }) {
  if (!startup) return <p class="muted">Startup data is unavailable.</p>;
  const editable = canEdit || startup.allowStartupEdit;
  const action = `/server/${encodeURIComponent(server.UUID)}/startup`;
  return (
    <section class="card section-spacing">
      <div class="card-heading">
        <div>
          <h2>Startup</h2>
          <p class="muted small">
            {editable
              ? 'Change the start command, Docker image and variable values.'
              : 'The effective command, image and variables for this server. Only admins can edit them.'}
          </p>
          <p class="muted small">
            Server setting <span class="mono">allowStartupEdit</span>: {startup.allowStartupEdit ? 'on (owners can edit startup)' : 'off (admins only)'}
          </p>
        </div>
      </div>
      {startup.version && <VersionSelector server={server} version={startup.version} />}
      {editable ? (
        <form method="post" action={action} class="stack">
          <div class="form-grid">
            <label>
              Start command
              <input name="startCommand" type="text" value={startup.startCommand} maxlength={2000} class="mono" />
            </label>
            <label>
              Docker image
              {startup.dockerVariants.length > 0 ? (
                <select name="dockerImage">
                  {startup.dockerVariants.map((variant) => (
                    <option value={variant.image} selected={variant.image === startup.dockerImage}>
                      {variant.label} - {variant.image}
                    </option>
                  ))}
                </select>
              ) : (
                <input name="dockerImage" type="text" value={startup.dockerImage} class="mono" readonly />
              )}
            </label>
          </div>
          {startup.variables.length > 0 && (
            <div class="form-grid">
              {startup.variables.map((variable) => (
                <label key={variable.env}>
                  <span><span class="mono">{variable.env}</span> - {variable.name}</span>
                  <input
                    name={`value_${variable.env}`}
                    type="text"
                    value={variable.value}
                    placeholder={variable.defaultValue || ''}
                    class="mono"
                  />
                </label>
              ))}
            </div>
          )}
          <div class="form-actions">
            <button type="submit" class="button button-primary">Save startup</button>
          </div>
        </form>
      ) : (
        <>
          <dl class="stats-grid">
            <div><dt>Image</dt><dd>{startup.image || 'Unknown image'}</dd></div>
            <div><dt>Docker image</dt><dd class="mono">{startup.dockerImage || '-'}</dd></div>
            <div class="wide"><dt>Start command</dt><dd class="mono">{startup.startCommand || '-'}</dd></div>
          </dl>
          <h3 class="section-spacing">Variables</h3>
          <div class="table-wrap">
            <table class="data-table">
              <thead><tr><th>Variable</th><th>Name</th><th>Value</th><th>Default</th></tr></thead>
              <tbody>
                {startup.variables.length === 0
                  ? <tr><td colspan={4} class="muted">This image has no configured variables.</td></tr>
                  : startup.variables.map((variable) => (
                    <tr key={variable.env}>
                      <td class="mono">{variable.env}</td>
                      <td>{variable.name}</td>
                      <td class="mono">{variable.value || '-'}</td>
                      <td class="mono muted">{variable.defaultValue || '-'}</td>
                    </tr>
                  ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}

function WorldsTab({ server, worlds }: { server: ServerSummary; worlds?: ServerWorld[] | null }) {
  if (worlds === null || worlds === undefined) {
    return (
      <section class="card section-spacing">
        <div class="card-heading"><div><h2>Worlds</h2><p class="muted small">Minecraft worlds in the server volume.</p></div></div>
        <p class="flash flash-error">Worlds could not be loaded. The node daemon may be offline.</p>
      </section>
    );
  }
  return (
    <section class="card section-spacing">
      <div class="card-heading">
        <div>
          <h2>Worlds</h2>
          <p class="muted small">Folders in the server root that contain a level.dat file.</p>
        </div>
      </div>
      {worlds.length === 0 ? (
        <p class="muted">No worlds found yet. Start the server once so it creates a world.</p>
      ) : (
        <div class="table-wrap">
          <table class="table admin-table">
            <thead><tr><th>World</th><th>Actions</th></tr></thead>
            <tbody>
              {worlds.map((world) => (
                <tr key={world.name}>
                  <td><strong>{world.name}</strong></td>
                  <td><a class="button button-small" href={`/server/${encodeURIComponent(server.UUID)}/files`}>Open files</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}

const BACKUPS_SCRIPT = `(function () {
  var btn = document.getElementById('new-backup-btn');
  if (!btn) return;
  function defaultName() {
    var d = new Date();
    function pad(v) { return (v < 10 ? '0' : '') + v; }
    return 'backup-' + d.getFullYear() + pad(d.getMonth() + 1) + pad(d.getDate()) + '-' + pad(d.getHours()) + pad(d.getMinutes());
  }
  btn.addEventListener('click', async function () {
    var name;
    if (window.modal && window.modal.prompt) {
      name = await window.modal.prompt('Enter a name for the backup.', defaultName());
    } else {
      name = window.prompt('Backup name', defaultName());
    }
    if (name === null || name === undefined) return;
    name = String(name).trim();
    if (!name) return;
    var form = document.createElement('form');
    form.method = 'post';
    form.action = btn.getAttribute('data-create-action') || '';
    var input = document.createElement('input');
    input.type = 'hidden';
    input.name = 'name';
    input.value = name;
    form.appendChild(input);
    document.body.appendChild(form);
    form.submit();
  });
})();`;

function BackupsTab({ server, backups }: { server: ServerSummary; backups: ServerBackup[] }) {
  const base = `/server/${encodeURIComponent(server.UUID)}`;
  return (
    <section class="card section-spacing">
      <div class="card-heading">
        <div>
          <h2>Backups</h2>
          <p class="muted small">Backups are stored on the node by the daemon. Restoring replaces the server files.</p>
        </div>
        <button
          type="button"
          id="new-backup-btn"
          class="button button-primary"
          data-create-action={`${base}/backups/create`}
        >
          New backup
        </button>
      </div>
      <div class="table-wrap">
        <table class="table admin-table">
          <thead><tr><th>Name</th><th>Size</th><th>Created</th><th>Actions</th></tr></thead>
          <tbody>
            {backups.length === 0 ? (
              <tr><td colspan={4} class="muted">No backups yet.</td></tr>
            ) : backups.map((backup) => (
              <tr key={backup.UUID}>
                <td><strong>{backup.name}</strong><span class="cell-sub mono">{backup.filePath}</span></td>
                <td class="mono">{backup.size === null ? '-' : formatBytes(backup.size)}</td>
                <td class="mono">{new Date(backup.createdAt).toISOString().slice(0, 16).replace('T', ' ')}</td>
                <td>
                  <div class="row-actions">
                    <a class="button button-small" href={`/api/servers/${encodeURIComponent(server.UUID)}/backups/${encodeURIComponent(backup.UUID)}/download`}>Download</a>
                    <form
                      method="post"
                      action={`${base}/backups/${encodeURIComponent(backup.UUID)}/restore`}
                      class="inline-form"
                      data-confirm="Restore this backup? The current server files are replaced."
                    >
                      <button type="submit" class="button button-small">Restore</button>
                    </form>
                    <form
                      method="post"
                      action={`${base}/backups/${encodeURIComponent(backup.UUID)}/delete`}
                      class="inline-form"
                      data-confirm="Delete this backup?"
                    >
                      <button type="submit" class="button button-small button-danger">Delete</button>
                    </form>
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <script dangerouslySetInnerHTML={{ __html: BACKUPS_SCRIPT }} />
    </section>
  );
}

function SftpTab({ server, sftp }: { server: ServerSummary; sftp: SftpCredential | null }) {
  const base = `/server/${encodeURIComponent(server.UUID)}`;
  return (
    <section class="card section-spacing">
      <div class="card-heading">
        <div>
          <h2>SFTP access</h2>
          <p class="muted small">Credentials are generated by the node daemon and shown here until you replace them.</p>
        </div>
      </div>
      {sftp ? (
        <>
          <dl class="stats-grid">
            <div><dt>Host</dt><dd class="mono">{sftp.host}</dd></div>
            <div><dt>Port</dt><dd class="mono">{sftp.port}</dd></div>
            <div><dt>Username</dt><dd class="mono">{sftp.username}</dd></div>
            <div><dt>Password</dt><dd class="mono">{sftp.password}</dd></div>
            {sftp.expiresAt && (
              <div><dt>Expires</dt><dd class="mono">{new Date(sftp.expiresAt).toISOString().slice(0, 16).replace('T', ' ')}</dd></div>
            )}
          </dl>
          <div class="form-actions section-spacing">
            <form method="post" action={`${base}/sftp/create`} class="inline-form" data-confirm="Replace the current SFTP password?">
              <button type="submit" class="button button-small">Regenerate password</button>
            </form>
            <form method="post" action={`${base}/sftp/delete`} class="inline-form" data-confirm="Revoke SFTP access?">
              <button type="submit" class="button button-small button-danger">Revoke access</button>
            </form>
          </div>
        </>
      ) : (
        <form method="post" action={`${base}/sftp/create`} class="inline-form">
          <button type="submit" class="button button-primary">Generate credentials</button>
          <span class="muted small">The daemon must be online.</span>
        </form>
      )}
    </section>
  );
}

function SettingsTab({ server, canDelete }: { server: ServerSummary; canDelete: boolean }) {
  const base = `/server/${encodeURIComponent(server.UUID)}`;
  return (
    <>
      <section class="card section-spacing">
        <div class="card-heading"><div><h2>Settings</h2><p class="muted small">Rename the server or update its description.</p></div></div>
        <form method="post" action={`/server/${encodeURIComponent(server.UUID)}/settings`} class="form-card">
          <div class="form-grid">
            <label>Server name<input name="name" type="text" value={server.name} maxlength={64} required /></label>
            <label>Description<input name="description" type="text" value={server.description ?? ''} maxlength={128} /></label>
          </div>
          <div class="form-actions section-spacing">
            <button type="submit" class="button button-primary">Save settings</button>
            <a class="button" href={`/server/${encodeURIComponent(server.UUID)}/`}>Back to console</a>
          </div>
        </form>
      </section>
      <section class="card section-spacing">
        <div class="card-heading">
          <div>
            <h2>Maintenance</h2>
            <p class="muted small">Accept the Minecraft EULA for Minecraft servers, or reinstall the server from its image.</p>
          </div>
        </div>
        <div class="form-actions">
          <form method="post" action={`${base}/eula`} class="inline-form">
            <button type="submit" class="button button-small">Write eula.txt (accept Minecraft EULA)</button>
          </form>
          <form
            method="post"
            action={`${base}/reinstall`}
            class="inline-form"
            data-confirm="Reinstall this server? The container is removed and the install scripts run again."
          >
            <button type="submit" class="button button-small">Reinstall server</button>
          </form>
        </div>
      </section>
      {canDelete && (
        <section class="card section-spacing danger-zone">
          <div class="card-heading">
            <div>
              <h2>Delete server</h2>
              <p class="muted small">Removes the server, its backups and SFTP access. This cannot be undone.</p>
            </div>
            <form
              method="post"
              action={`/server/${encodeURIComponent(server.UUID)}/delete`}
              class="inline-form"
              data-confirm="Delete this server? This cannot be undone."
            >
              <button type="submit" class="button button-danger">Delete server</button>
            </form>
          </div>
        </section>
      )}
    </>
  );
}

function PanelPropertiesTab({ server, data }: { server: ServerSummary; data: PanelPropertiesData | null }) {
  const base = `/server/${encodeURIComponent(server.UUID)}`;
  if (!data) {
    return (
      <section class="card section-spacing">
        <p class="muted">This screen is not available for this image.</p>
      </section>
    );
  }
  return (
    <form method="post" action={`${base}/panel/properties`} class="card website-form stack section-spacing">
      <input type="hidden" name="screen" value={data.screen.id} />
      <div class="card-heading">
        <div>
          <h2>{data.screen.title}</h2>
          <p class="muted small website-card-sub">{data.screen.description}</p>
          <p class="muted small mono">{data.screen.path}</p>
        </div>
      </div>
      <div class="form-grid">
        {data.fields.map((field) => {
          const name = `field_${field.key}`;
          const value = field.value ?? '';
          const label = (
            <label>
              {field.label}
              {field.type === 'boolean' ? (
                <select name={name}>
                  <option value="true" selected={value === 'true' || value === '1' || value === 'on'}>On</option>
                  <option value="false" selected={!(value === 'true' || value === '1' || value === 'on')}>Off</option>
                </select>
              ) : field.type === 'select' ? (
                <select name={name}>
                  {(field.options ?? []).map((option) => {
                    const optionValue = typeof option === 'string' ? option : option.value;
                    const optionLabel = typeof option === 'string' ? option : option.label;
                    return <option value={optionValue} selected={optionValue === value}>{optionLabel}</option>;
                  })}
                </select>
              ) : field.type === 'textarea' ? (
                <textarea name={name} rows={4} spellcheck={false}>{value}</textarea>
              ) : (
                <input
                  name={name}
                  type={field.type === 'number' ? 'number' : 'text'}
                  value={value}
                  min={field.min}
                  max={field.max}
                  placeholder={field.placeholder}
                  spellcheck={false}
                />
              )}
              {field.help && <span class="muted small">{field.help}</span>}
            </label>
          );
          return (
            <div key={field.key} class={field.type === 'textarea' ? 'form-span' : undefined}>{label}</div>
          );
        })}
        {data.fields.length === 0 && <p class="muted small">This screen has no fields.</p>}
      </div>
      <div class="form-actions">
        <button type="submit" class="button button-primary">Save settings</button>
        <a class="button" href={`/server/${encodeURIComponent(server.UUID)}/files`}>Open server.properties in File manager</a>
      </div>
    </form>
  );
}

function PanelPluginsTab({ server, data }: { server: ServerSummary; data: PanelPluginsData | null }) {
  const base = `/server/${encodeURIComponent(server.UUID)}`;
  let allocations = 0;
  try {
    const parsed: unknown = JSON.parse(server.Ports || '[]');
    if (Array.isArray(parsed)) allocations = parsed.length;
  } catch {
    allocations = 0;
  }
  if (!data) {
    return (
      <section class="card section-spacing">
        <p class="muted">This screen is not available for this image.</p>
      </section>
    );
  }
  return (
    <section class="card section-spacing">
      <div class="card-heading">
        <div>
          <h2>{data.title}</h2>
          <p class="muted small website-card-sub">{data.description}</p>
          <p class="muted small">This server has {allocations} port allocation{allocations === 1 ? '' : 's'}.</p>
        </div>
      </div>
      <div class="plugin-grid section-spacing">
        {data.catalog.map((plugin) => {
          const needsExtra = (plugin.extraPorts ?? []).length > 0;
          const missingPort = needsExtra && allocations < 2;
          return (
            <article class="card plugin-card" key={plugin.id}>
              <div class="plugin-card-top">
                <strong>{plugin.name}</strong>
                {plugin.installed ? <span class="badge badge-running">Installed</span> : <span class="badge badge-neutral">Not installed</span>}
              </div>
              {plugin.description && <p class="muted small">{plugin.description}</p>}
              <div class="plugin-meta">
                {(plugin.extraPorts ?? []).map((extra) => (
                  <span class="badge badge-neutral" key={extra.env}>
                    Needs {extra.label} port ({(extra.protocol || 'tcp').toUpperCase()})
                  </span>
                ))}
                {missingPort && <span class="badge badge-pending">Add a second allocation first</span>}
              </div>
              <div class="form-actions">
                {plugin.installed && plugin.jar ? (
                  <form
                    method="post"
                    action={`${base}/plugins/${encodeURIComponent(plugin.jar)}/delete`}
                    class="inline-form"
                    data-confirm={`Remove ${plugin.name}? Its files in /plugins stay in the server. The jar is deleted.`}
                  >
                    <button type="submit" class="button button-small button-danger">Remove</button>
                  </form>
                ) : (
                  <form method="post" action={`${base}/plugins/install`} class="inline-form">
                    <input type="hidden" name="pluginId" value={plugin.id} />
                    <button type="submit" class="button button-small button-primary">Install</button>
                  </form>
                )}
              </div>
            </article>
          );
        })}
        {data.catalog.length === 0 && <p class="muted small">This image has no guided plugins yet.</p>}
      </div>
      <p class="muted small">Installed jars: {data.installed.length === 0 ? 'none' : data.installed.join(', ')}</p>
    </section>
  );
}

const PLAYERS_SCRIPT = `(function () {
  var base = document.body.getAttribute('data-server-base');
  document.querySelectorAll('[data-player-give]').forEach(function (button) {
    button.addEventListener('click', async function () {
      var player = button.getAttribute('data-player-give') || '';
      if (!player) return;
      if (!window.modal || !window.modal.prompt) return;
      var item = await window.modal.prompt('Item ID for ' + player + ' (for example diamond)', 'diamond');
      if (item === null || item === undefined) return;
      item = String(item).trim().toLowerCase();
      if (!item) return;
      var count = await window.modal.prompt('Amount for ' + player + ' (1-64)', '1');
      if (count === null || count === undefined) return;
      var form = document.createElement('form');
      form.method = 'post';
      form.action = base + '/players/action';
      var fields = { action: 'give', player: player, item: item, count: String(count).trim() || '1' };
      Object.keys(fields).forEach(function (key) {
        var input = document.createElement('input');
        input.type = 'hidden';
        input.name = key;
        input.value = fields[key];
        form.appendChild(input);
      });
      document.body.appendChild(form);
      form.submit();
    });
  });
})();`;

function playerName(entry: MinecraftPlayerEntry): string {
  if (typeof entry === 'string') return entry;
  return String(entry.name || entry.id || '');
}

function PanelPlayersTab({ server, data }: { server: ServerSummary; data: MinecraftPlayersData | null }) {
  const base = `/server/${encodeURIComponent(server.UUID)}`;
  const players = (data?.players ?? []).map(playerName).filter(Boolean);
  return (
    <section class="card section-spacing" data-server-base={base}>
      <div class="card-heading">
        <div>
          <h2>Players</h2>
          <p class="muted small website-card-sub">See who is online and give items, op, deop or kick players with one click.</p>
        </div>
        <a class="button button-small" href={`${base}/panel-players`}>Refresh</a>
      </div>
      {data?.error && <p class="flash flash-error">{data.error}</p>}
      <dl class="stats-grid section-spacing">
        <div><dt>Online</dt><dd>{data?.onlinePlayers ?? 0} / {data?.maxPlayers ?? 0}</dd></div>
        <div><dt>Status</dt><dd>{data?.online ? 'Online' : 'Offline or starting'}</dd></div>
        <div><dt>Version</dt><dd>{data?.version || '-'}</dd></div>
      </dl>
      {players.length === 0 ? (
        <p class="muted small">No players online right now. Join the server to see players here.</p>
      ) : (
        <div class="player-list section-spacing">
          {players.map((player) => (
            <div class="player-row" key={player}>
              <div class="player-avatar" aria-hidden="true">{player.slice(0, 1).toUpperCase()}</div>
              <strong class="mono">{player}</strong>
              <div class="row-actions">
                <button type="button" class="button button-small" data-player-give={player}>Give item</button>
                <form method="post" action={`${base}/players/action`} class="inline-form">
                  <input type="hidden" name="action" value="op" />
                  <input type="hidden" name="player" value={player} />
                  <button type="submit" class="button button-small">Op</button>
                </form>
                <form method="post" action={`${base}/players/action`} class="inline-form">
                  <input type="hidden" name="action" value="deop" />
                  <input type="hidden" name="player" value={player} />
                  <button type="submit" class="button button-small">Deop</button>
                </form>
                <form method="post" action={`${base}/players/action`} class="inline-form" data-confirm={`Kick ${player} from the server?`}>
                  <input type="hidden" name="action" value="kick" />
                  <input type="hidden" name="player" value={player} />
                  <button type="submit" class="button button-small button-danger">Kick</button>
                </form>
              </div>
            </div>
          ))}
        </div>
      )}
      <script dangerouslySetInnerHTML={{ __html: PLAYERS_SCRIPT }} />
    </section>
  );
}

export function ServerWorkspacePage({
  user,
  server,
  tab,
  error,
  notice,
  status,
  files,
  startup,
  backups = [],
  sftp = null,
  worlds = null,
  panel = null,
  panelData = null,
  canDelete = false,
  settings,
  path,
}: Props) {
  const uuid = server?.UUID ?? '';
  const tabs = tabsFor(panel);
  const activeScreen = panel?.config?.screens.find((screen) => `panel-${screen.id}` === tab) ?? null;
  return (
    <Layout
      title={server ? `${server.name} · ${tabs.find((entry) => entry.id === tab)?.label ?? tab}` : 'Server'}
      user={user}
      settings={settings}
      path={path}
    >
      <PageHeader
        title={server ? server.name : 'Server not found'}
        subtitle={server
          ? `${server.node.name} · ${formatBytes(server.Memory * 1024 * 1024)} memory · ${server.Cpu}% CPU`
          : 'This server does not exist or you do not have access to it.'}
        action={{ label: 'Back to dashboard', href: '/dashboard' }}
      />
      <Flash message={notice} kind="success" />
      {error && <p class="flash flash-error">{error}</p>}
      {server && (
        <>
          <script dangerouslySetInnerHTML={{ __html: globals(uuid) }} />
          <ServerTabs uuid={uuid} active={tab} tabs={tabs} />
          {tab === 'console' && <ConsoleTab server={server} status={status} addresses={panel?.addresses ?? []} />}
          {tab === 'files' && (
            <FilesTab
              files={files}
              filesApi={`/api/servers/${encodeURIComponent(uuid)}/files`}
              editBase={`/server/${encodeURIComponent(uuid)}/files/edit`}
            />
          )}
          {tab === 'worlds' && <WorldsTab server={server} worlds={worlds} />}
          {tab === 'startup' && <StartupTab server={server} startup={startup} canEdit={user.isAdmin} />}
          {activeScreen && (activeScreen.type === 'properties' || activeScreen.type === 'fields') && (
            <PanelPropertiesTab server={server} data={(panelData as PanelPropertiesData | null) ?? null} />
          )}
          {activeScreen && activeScreen.type === 'plugins' && (
            <PanelPluginsTab server={server} data={(panelData as PanelPluginsData | null) ?? null} />
          )}
          {activeScreen && activeScreen.type === 'players' && (
            <PanelPlayersTab server={server} data={(panelData as MinecraftPlayersData | null) ?? null} />
          )}
          {tab === 'backups' && <BackupsTab server={server} backups={backups} />}
          {tab === 'sftp' && <SftpTab server={server} sftp={sftp} />}
          {tab === 'settings' && <SettingsTab server={server} canDelete={canDelete} />}
        </>
      )}
      {server && <script dangerouslySetInnerHTML={{ __html: workspaceShellScript(uuid, 'server') }} />}
    </Layout>
  );
}

export function ServerFileEditorPage({
  user,
  server,
  filePath,
  content,
  error,
  settings,
  path,
}: {
  user: SessionUser;
  server: ServerSummary;
  filePath: string;
  content: string;
  error?: string | null;
  settings?: PanelSettings;
  path?: string;
}) {
  return (
    <Layout title={`Edit ${filePath.split('/').pop() || 'file'}`} user={user} settings={settings} path={path}>
      <PageHeader
        title={`Edit ${filePath.split('/').pop() || 'file'}`}
        subtitle={filePath}
        action={{ label: 'Back to files', href: `/server/${encodeURIComponent(server.UUID)}/files` }}
      />
      {error && <p class="flash flash-error">{error}</p>}
      <section class="card section-spacing editor-card">
        <input id="file-path" type="hidden" value={filePath} />
        <div id="monaco-editor" class="file-editor" style="height: 600px; border: 1px solid var(--theme-border, rgba(255,255,255,0.1)); border-radius: 8px;"></div>
        <div class="editor-actions">
          <button type="button" id="file-save" class="button button-primary">Save</button>
          <span id="editor-status" class="muted small" />
        </div>
      </section>
      <script src="https://cdnjs.cloudflare.com/ajax/libs/monaco-editor/0.45.0/min/vs/loader.min.js" />
      <script dangerouslySetInnerHTML={{ __html: globals(server.UUID) }} />
      <script dangerouslySetInnerHTML={{ __html: `window.__FILE_CONTENT__ = ${JSON.stringify(content).replace(/</g, '\\u003c')}; window.__FILE_PATH__ = ${JSON.stringify(filePath).replace(/</g, '\\u003c')};` }} />
      <script dangerouslySetInnerHTML={{ __html: EDITOR_SCRIPT }} />
    </Layout>
  );
}
