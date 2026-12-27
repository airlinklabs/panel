import type { Child } from 'hono/jsx';

/**
 * Modal UI library for v2. Replaces ugly browser alerts/confirms/prompts.
 *
 * Usage:
 *   <Modal /> in Layout (once per page).
 *   Then call window.modal.alert('message'),
 *   window.modal.confirm('message') (returns Promise<boolean>),
 *   or window.modal.prompt('message', 'default') (returns Promise<string|null>).
 */
export function Modal(): Child {
  return (
    <>
      <div id="modal-overlay" class="fixed inset-0 z-50 hidden items-center justify-center bg-black/50 backdrop-blur-sm transition-opacity duration-200" aria-hidden="true"></div>
      <div id="modal-panel" class="fixed inset-0 z-50 hidden flex items-center justify-center pointer-events-none" role="dialog" aria-modal="true" aria-labelledby="modal-title">
        <div class="bg-white dark:bg-neutral-900 border border-neutral-200 dark:border-neutral-700/60 rounded-2xl shadow-2xl w-full max-w-sm mx-4 transform scale-95 transition-transform duration-200 pointer-events-auto">
          <div class="px-5 pt-5 pb-4">
            <p id="modal-title" class="text-sm font-semibold text-neutral-800 dark:text-white leading-snug"></p>
            <p id="modal-body" class="text-xs text-neutral-500 dark:text-neutral-400 mt-1.5 leading-relaxed"></p>
          </div>
          <div id="modal-prompt-container" class="px-5 pb-4 hidden">
            <input id="modal-prompt-input" type="text" class="w-full px-3 py-2 rounded border border-neutral-300 dark:border-neutral-600 focus:outline-none focus:ring-2 focus:ring-primary focus:border-primary dark:bg-neutral-800 dark:text-white text-sm" />
          </div>
          <div class="flex gap-2 px-5 pb-5 justify-end">
            <button id="modal-cancel" class="px-4 py-2 text-xs font-medium rounded-xl bg-neutral-100 dark:bg-neutral-800 text-neutral-700 dark:text-neutral-300 hover:bg-neutral-200 dark:hover:bg-neutral-700 transition">Cancel</button>
            <button id="modal-confirm" class="px-4 py-2 text-xs font-medium rounded-xl text-white transition">Confirm</button>
          </div>
        </div>
      </div>
      <script dangerouslySetInnerHTML={{ __html: MODAL_SCRIPT }} />
    </>
  );
}

const MODAL_SCRIPT = `(function(){
  if (window.modal) return;
  var overlay = document.getElementById('modal-overlay');
  var panel = document.getElementById('modal-panel');
  var titleEl = document.getElementById('modal-title');
  var bodyEl = document.getElementById('modal-body');
  var cancelBtn = document.getElementById('modal-cancel');
  var confirmBtn = document.getElementById('modal-confirm');
  var promptContainer = document.getElementById('modal-prompt-container');
  var promptInput = document.getElementById('modal-prompt-input');

  var currentResolve = null;
  var currentMode = 'confirm';

  function show(options) {
    options = options || {};
    titleEl.textContent = options.title || '';
    bodyEl.textContent = options.body || '';

    if (options.prompt) {
      currentMode = 'prompt';
      promptContainer.classList.remove('hidden');
      promptInput.value = options.defaultValue || '';
      promptInput.focus();
    } else {
      currentMode = options.alert ? 'alert' : 'confirm';
      promptContainer.classList.add('hidden');
    }

    cancelBtn.style.display = options.alert ? 'none' : '';
    confirmBtn.textContent = options.confirmLabel || (options.alert ? 'OK' : 'Confirm');
    cancelBtn.textContent = options.cancelLabel || 'Cancel';

    if (options.danger) {
      confirmBtn.className = 'px-4 py-2 text-xs font-medium rounded-xl text-white transition bg-red-600 hover:bg-red-500';
    } else {
      confirmBtn.className = 'px-4 py-2 text-xs font-medium rounded-xl text-white transition bg-neutral-900 dark:bg-neutral-700 hover:bg-neutral-800 dark:hover:bg-neutral-600';
    }

    overlay.classList.remove('hidden');
    overlay.classList.add('flex');
    panel.classList.remove('hidden');
    panel.classList.add('flex');
    setTimeout(function(){ panel.querySelector('div').classList.remove('scale-95'); panel.querySelector('div').classList.add('scale-100'); }, 10);

    return new Promise(function(resolve) {
      currentResolve = resolve;
    });
  }

  function close(result) {
    overlay.classList.add('hidden');
    overlay.classList.remove('flex');
    panel.classList.add('hidden');
    panel.classList.remove('flex');
    panel.querySelector('div').classList.remove('scale-100');
    panel.querySelector('div').classList.add('scale-95');
    if (currentResolve) {
      currentResolve(result);
      currentResolve = null;
    }
  }

  overlay.addEventListener('click', function() { close(null); });
  cancelBtn.addEventListener('click', function() { close(null); });
  confirmBtn.addEventListener('click', function() {
    if (currentMode === 'prompt') {
      close(promptInput.value);
    } else {
      close(true);
    }
  });

  document.addEventListener('keydown', function(e) {
    if (e.key === 'Escape') close(null);
  });

  window.modal = {
    alert: function(message) {
      return show({ body: message, alert: true });
    },
    confirm: function(message) {
      return show({ body: message }).then(function(result) { return result === true; });
    },
    prompt: function(message, defaultValue) {
      return show({ body: message, prompt: true, defaultValue: defaultValue || '' });
    }
  };

  // Intercept form submissions with data-confirm attributes
  document.addEventListener('submit', function(e) {
    var form = e.target;
    if (!form || !form.getAttribute) return;
    var message = form.getAttribute('data-confirm');
    if (!message) return;
    e.preventDefault();
    window.modal.confirm(message).then(function(ok) {
      if (ok) form.submit();
    });
  }, true);
})();`;