import { config } from '../config';

/**
 * Developer tools tab. Currently contains a thumbnail generator: it captures
 * the selected panel page as a screenshot, applies a diagonal blur gradient
 * and a tilted perspective card, then adds an uploaded icon and a title.
 */
const THUMBNAIL_SCRIPT = `(function () {
  var API = window.__AIRLINK_API_BASE__ || '';
  var pageSelect = document.getElementById('thumb-page');
  var customPath = document.getElementById('thumb-custom-path');
  var iconInput = document.getElementById('thumb-icon');
  var titleInput = document.getElementById('thumb-title');
  var sizeInput = document.getElementById('thumb-font-size');
  var sizeLabel = document.getElementById('thumb-font-size-value');
  var generateBtn = document.getElementById('thumb-generate');
  var downloadBtn = document.getElementById('thumb-download');
  var statusEl = document.getElementById('thumb-status');
  var canvas = document.getElementById('thumb-canvas');
  var iconPreview = document.getElementById('thumb-icon-preview');
  if (!canvas || !generateBtn) return;

  var W = 1600;
  var H = 1000;
  var screenshot = null;
  var icon = null;
  var iconUrl = null;
  var shotUrl = null;
  canvas.width = W;
  canvas.height = H;

  function setStatus(text) {
    if (statusEl) statusEl.textContent = text || '';
  }
  function makeCanvas(w, h) {
    var c = document.createElement('canvas');
    c.width = w;
    c.height = h;
    return c;
  }
  function lerp(a, b, t) { return a + (b - a) * t; }
  function roundedRect(ctx, x, y, w, h, r) {
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + w - r, y);
    ctx.quadraticCurveTo(x + w, y, x + w, y + r);
    ctx.lineTo(x + w, y + h - r);
    ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    ctx.lineTo(x + r, y + h);
    ctx.quadraticCurveTo(x, y + h, x, y + h - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  // Draw the screenshot inside a perspective trapezoid (closer on the left).
  function perspectiveLayer(img) {
    var layer = makeCanvas(W, H);
    var ctx = layer.getContext('2d');
    var tl = { x: 92, y: 150 };
    var tr = { x: W - 72, y: 206 };
    var br = { x: W - 72, y: 842 };
    var bl = { x: 92, y: 906 };
    var strips = 360;
    for (var i = 0; i < strips; i += 1) {
      var u0 = i / strips;
      var u1 = (i + 1) / strips;
      var sx = u0 * img.width;
      var sw = Math.max(1, (u1 - u0) * img.width);
      var dx = lerp(tl.x, tr.x, u0);
      var dx1 = lerp(tl.x, tr.x, u1);
      var topY = lerp(tl.y, tr.y, u0);
      var bottomY = lerp(bl.y, br.y, u0);
      ctx.drawImage(img, sx, 0, sw, img.height, dx, topY, (dx1 - dx) + 0.8, bottomY - topY);
    }
    return { canvas: layer, quad: [tl, tr, br, bl] };
  }

  // Blur strongest at the top-left and weakest at the bottom-right.
  function gradientBlur(base) {
    var out = makeCanvas(W, H);
    var octx = out.getContext('2d');
    octx.drawImage(base, 0, 0);
    var levels = 7;
    var band = 0.07;
    for (var k = 1; k <= levels; k += 1) {
      var radius = k * 3.4;
      var tmp = makeCanvas(W, H);
      var tctx = tmp.getContext('2d');
      tctx.filter = 'blur(' + radius.toFixed(1) + 'px)';
      tctx.drawImage(base, 0, 0);
      tctx.filter = 'none';
      tctx.globalCompositeOperation = 'destination-in';
      var edge = k / levels;
      var grad = tctx.createLinearGradient(W, H, 0, 0);
      grad.addColorStop(0, 'rgba(0,0,0,0)');
      grad.addColorStop(Math.max(0, edge - band), 'rgba(0,0,0,0)');
      grad.addColorStop(Math.min(1, edge + band), 'rgba(0,0,0,1)');
      grad.addColorStop(1, 'rgba(0,0,0,1)');
      tctx.fillStyle = grad;
      tctx.fillRect(0, 0, W, H);
      octx.drawImage(tmp, 0, 0);
    }
    return out;
  }

  function compose() {
    var ctx = canvas.getContext('2d');
    ctx.clearRect(0, 0, W, H);
    // Background: dark gradient with a soft glow.
    var bg = ctx.createLinearGradient(0, 0, W, H);
    bg.addColorStop(0, '#0c111b');
    bg.addColorStop(0.55, '#141c2b');
    bg.addColorStop(1, '#0a0e16');
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    var glow = ctx.createRadialGradient(W * 0.78, H * 0.2, 20, W * 0.78, H * 0.2, 620);
    glow.addColorStop(0, 'rgba(72, 120, 255, 0.22)');
    glow.addColorStop(1, 'rgba(72, 120, 255, 0)');
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, W, H);

    if (screenshot) {
      var layer = perspectiveLayer(screenshot);
      var blurred = gradientBlur(layer.canvas);
      var quad = layer.quad;
      ctx.save();
      ctx.shadowColor = 'rgba(0, 0, 0, 0.6)';
      ctx.shadowBlur = 55;
      ctx.shadowOffsetY = 26;
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      ctx.lineTo(quad[1].x, quad[1].y);
      ctx.lineTo(quad[2].x, quad[2].y);
      ctx.lineTo(quad[3].x, quad[3].y);
      ctx.closePath();
      ctx.fillStyle = '#10151f';
      ctx.fill();
      ctx.restore();
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(quad[0].x, quad[0].y);
      ctx.lineTo(quad[1].x, quad[1].y);
      ctx.lineTo(quad[2].x, quad[2].y);
      ctx.lineTo(quad[3].x, quad[3].y);
      ctx.closePath();
      ctx.clip();
      ctx.drawImage(blurred, 0, 0);
      ctx.restore();
    } else {
      ctx.fillStyle = 'rgba(255,255,255,0.35)';
      ctx.font = '500 40px Inter, Segoe UI, Arial, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Pick a page and generate a thumbnail', W / 2, H / 2);
      ctx.textAlign = 'left';
    }

    // Icon in the top-left corner, title to the right of the icon.
    var padX = 56;
    var iconSize = 76;
    var rowY = 48;
    var textX = padX;
    ctx.save();
    ctx.shadowColor = 'rgba(0, 0, 0, 0.55)';
    ctx.shadowBlur = 18;
    ctx.shadowOffsetY = 4;
    if (icon) {
      ctx.save();
      roundedRect(ctx, padX, rowY, iconSize, iconSize, 18);
      ctx.clip();
      ctx.fillStyle = '#0f1624';
      ctx.fillRect(padX, rowY, iconSize, iconSize);
      ctx.drawImage(icon, padX, rowY, iconSize, iconSize);
      ctx.restore();
      textX = padX + iconSize + 22;
    }
    var title = (titleInput && titleInput.value ? titleInput.value : 'Airlink').trim();
    var fontSize = parseInt((sizeInput && sizeInput.value) || '44', 10);
    if (!fontSize || fontSize < 10) fontSize = 44;
    if (fontSize > 160) fontSize = 160;
    ctx.font = '700 ' + fontSize + 'px Inter, Segoe UI, Arial, sans-serif';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(title, textX, rowY + iconSize / 2, W - textX - padX);
    ctx.restore();

    if (downloadBtn) downloadBtn.disabled = false;
  }

  function currentPath() {
    var custom = customPath ? customPath.value.trim() : '';
    if (custom) return custom.charAt(0) === '/' ? custom : '/' + custom;
    return pageSelect ? pageSelect.value : '/dashboard';
  }

  function generate() {
    var path = currentPath();
    generateBtn.disabled = true;
    downloadBtn && (downloadBtn.disabled = true);
    setStatus('Taking screenshot of ' + path + ' ...');
    fetch(API + '/api/developer/screenshot?path=' + encodeURIComponent(path) + '&t=' + Date.now(), {
      credentials: 'include',
      cache: 'no-store',
    }).then(function (response) {
      if (!response.ok) {
        return response.json().catch(function () { return null; }).then(function (data) {
          throw new Error(data && data.error ? data.error : 'Screenshot failed (' + response.status + ').');
        });
      }
      return response.blob();
    }).then(function (blob) {
      return new Promise(function (resolve, reject) {
        var url = URL.createObjectURL(blob);
        var img = new Image();
        img.onload = function () {
          if (shotUrl) URL.revokeObjectURL(shotUrl);
          shotUrl = url;
          resolve(img);
        };
        img.onerror = function () { reject(new Error('Could not read the screenshot image.')); };
        img.src = url;
      });
    }).then(function (img) {
      screenshot = img;
      compose();
      setStatus('Thumbnail ready. Adjust title or size, then download.');
    }).catch(function (error) {
      setStatus(error && error.message ? error.message : 'Screenshot failed.');
    }).then(function () {
      generateBtn.disabled = false;
    });
  }

  if (iconInput) {
    iconInput.addEventListener('change', function () {
      var file = iconInput.files && iconInput.files[0];
      if (!file) { icon = null; compose(); return; }
      var reader = new FileReader();
      reader.onload = function () {
        var url = String(reader.result || '');
        var img = new Image();
        img.onload = function () {
          if (iconUrl) URL.revokeObjectURL(iconUrl);
          iconUrl = url;
          icon = img;
          if (iconPreview) {
            iconPreview.src = url;
            iconPreview.style.display = 'block';
          }
          compose();
        };
        img.src = url;
      };
      reader.readAsDataURL(file);
    });
  }
  if (titleInput) titleInput.addEventListener('input', compose);
  if (sizeInput) {
    var syncSize = function () {
      if (sizeLabel) sizeLabel.textContent = sizeInput.value + ' px';
      compose();
    };
    sizeInput.addEventListener('input', syncSize);
    syncSize();
  }
  generateBtn.addEventListener('click', generate);
  if (downloadBtn) downloadBtn.addEventListener('click', function () {
    if (!screenshot) return;
    var link = document.createElement('a');
    link.download = 'airlink-thumbnail.png';
    link.href = canvas.toDataURL('image/png');
    link.click();
  });
  compose();
})();`;

export function AdminDeveloperSection() {
  return (
    <>
      <section class="card section-spacing">
        <h2>Thumbnail generator</h2>
        <p class="muted section-spacing">
          Pick a panel page, add an icon and a title, then generate a thumbnail. The screenshot gets a
          blur that is strongest in the top-left corner and weakest in the bottom-right, plus a tilted
          perspective card. The icon sits in the top-left corner and the title is written to its right.
        </p>
        <div class="form-grid">
          <label>
            Page
            <select id="thumb-page">
              <option value="/dashboard">Dashboard</option>
              <option value="/servers">Servers</option>
              <option value="/websites">Websites</option>
              <option value="/account">Account</option>
              <option value="/docs">API docs</option>
              <option value="/admin">Admin overview</option>
              <option value="/admin/servers">Admin · Servers</option>
              <option value="/admin/nodes">Admin · Nodes</option>
              <option value="/admin/qemu">Admin · Virtualization</option>
              <option value="/admin/images">Admin · Images</option>
              <option value="/admin/settings">Admin · Settings</option>
              <option value="/admin/analytics">Admin · Analytics</option>
            </select>
          </label>
          <label>
            Custom path (optional)
            <input id="thumb-custom-path" type="text" placeholder="/admin/nodes?..." spellcheck={false} />
            <span class="muted small">Overrides the selected page. Must start with /.</span>
          </label>
          <label>
            Title
            <input id="thumb-title" type="text" value="Airlink" maxlength={80} />
          </label>
          <label>
            Icon
            <input id="thumb-icon" type="file" accept="image/png,image/jpeg,image/svg+xml,image/webp" />
            <span class="muted small">PNG, JPG, SVG or WebP. Shown in the top-left corner.</span>
          </label>
          <label>
            Title text size: <span id="thumb-font-size-value">44 px</span>
            <input id="thumb-font-size" type="range" min="18" max="120" step="1" value="44" />
          </label>
        </div>
        <div class="form-actions section-spacing row-actions">
          <button type="button" id="thumb-generate" class="button button-primary">Generate thumbnail</button>
          <button type="button" id="thumb-download" class="button" disabled>Download PNG</button>
          <img id="thumb-icon-preview" alt="" style="width:40px;height:40px;object-fit:contain;display:none" />
        </div>
        <p id="thumb-status" class="muted small"></p>
      </section>
      <section class="card section-spacing">
        <h2>Preview</h2>
        <p class="muted small section-spacing">The exported PNG is 1600 × 1000 pixels.</p>
        <canvas
          id="thumb-canvas"
          width={1600}
          height={1000}
          style="width:100%;height:auto;border-radius:12px;border:1px solid rgba(255,255,255,0.08);display:block"
        />
      </section>
      <script dangerouslySetInnerHTML={{ __html: `window.__AIRLINK_API_BASE__=${JSON.stringify(config.apiBaseUrl)};` }} />
      <script dangerouslySetInnerHTML={{ __html: THUMBNAIL_SCRIPT }} />
    </>
  );
}
