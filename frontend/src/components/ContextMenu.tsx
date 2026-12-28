import type { Child } from 'hono/jsx';

/**
 * Shared right-click context menu. Layout mounts it once so every page can call
 * window.contextMenu.open(x, y, { title, items }). Only one menu can be open at
 * a time; opening a new one closes the old one.
 *
 * Item shape:
 *   { label: string, onSelect: () => void, danger?: boolean, disabled?: boolean }
 *   { type: 'label', label: string }
 *   { type: 'separator' }
 */
export const CONTEXT_MENU_SCRIPT = `(function () {
  if (window.contextMenu) return;
  var active = null;

  function close() {
    if (active && active.parentNode) active.parentNode.removeChild(active);
    active = null;
  }

  function buildItem(menu, item) {
    if (!item) return;
    if (item.type === 'label') {
      var label = document.createElement('div');
      label.className = 'context-menu-label';
      label.textContent = item.label || '';
      menu.appendChild(label);
      return;
    }
    if (item.type === 'separator') {
      var line = document.createElement('div');
      line.className = 'context-menu-separator';
      menu.appendChild(line);
      return;
    }
    var button = document.createElement('button');
    button.type = 'button';
    button.className = 'context-menu-action' + (item.danger ? ' is-danger' : '');
    button.setAttribute('role', 'menuitem');
    button.disabled = !!item.disabled;
    button.textContent = item.label || '';
    button.addEventListener('click', function () {
      close();
      if (typeof item.onSelect === 'function') item.onSelect();
    });
    menu.appendChild(button);
  }

  function open(x, y, options) {
    close();
    options = options || {};
    var menu = document.createElement('div');
    menu.className = 'context-menu';
    menu.setAttribute('role', 'menu');
    if (options.title) {
      var title = document.createElement('div');
      title.className = 'context-menu-title';
      title.textContent = options.title;
      menu.appendChild(title);
    }
    (options.items || []).forEach(function (item) { buildItem(menu, item); });
    if (!menu.childNodes.length) return null;
    document.body.appendChild(menu);
    var width = menu.offsetWidth;
    var height = menu.offsetHeight;
    var left = Math.min(x, window.innerWidth - width - 8);
    var top = Math.min(y, window.innerHeight - height - 8);
    menu.style.left = Math.max(8, left) + 'px';
    menu.style.top = Math.max(8, top) + 'px';
    active = menu;
    return menu;
  }

  document.addEventListener('pointerdown', function (e) {
    if (active && !active.contains(e.target)) close();
  }, true);
  document.addEventListener('keydown', function (e) {
    if (e.key === 'Escape') close();
  });
  window.addEventListener('scroll', close, true);
  window.addEventListener('resize', close);
  window.addEventListener('blur', close);

  window.contextMenu = { open: open, close: close };
})();`;

export function ContextMenu(): Child {
  return <script dangerouslySetInnerHTML={{ __html: CONTEXT_MENU_SCRIPT }} />;
}
