'use strict';

// Crop on the lightweight preview, then use original image coordinates for export.
function inkBounds(source, opts) {
  const { width, height, data } = source.preview;
  const pixels = new Uint8ClampedArray(data.length);
  PaperImage.removePaper(data, pixels, { ...opts, bg: null });
  let left = width, top = height, right = -1, bottom = -1;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      if (pixels[(y * width + x) * 4 + 3] < 12) continue;
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }
  }
  if (right < 0) return null;
  // Leave a little room for faint edges missed by the reduced preview.
  const sx = source.w / width, sy = source.h / height;
  const x = Math.max(0, left - 2), y = Math.max(0, top - 2);
  return [x * sx, y * sy, (Math.min(width, right + 3) - x) * sx,
    (Math.min(height, bottom + 3) - y) * sy];
}

function drawSignature(source, options, { width, height, trim, clean, jpg }) {
  const region = trim ? source.bounds : null;
  const [x, y, w, h] = region || [0, 0, source.w, source.h];
  const scale = Math.min(width / w, height / h) * (region ? 0.94 : 1);
  const dw = Math.max(1, Math.round(w * scale)), dh = Math.max(1, Math.round(h * scale));
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (jpg || options.bg) {
    ctx.fillStyle = options.bg ? `rgb(${options.bg.join(',')})` : '#fff';
    ctx.fillRect(0, 0, width, height);
  }
  ctx.imageSmoothingQuality = 'high';
  const dx = Math.floor((width - dw) / 2), dy = Math.floor((height - dh) / 2);
  if (!clean || options.keep) {
    ctx.drawImage(source.img, x, y, w, h, dx, dy, dw, dh);
  } else {
    // Clean before the final downsample so thin strokes survive small exports.
    const work = document.createElement('canvas');
    const factor = Math.min(1, scale * 4, 4096 / Math.max(w, h), Math.sqrt(4e6 / (w * h)));
    work.width = Math.max(1, Math.floor(w * factor));
    work.height = Math.max(1, Math.floor(h * factor));
    const wc = work.getContext('2d', { willReadFrequently: true });
    wc.imageSmoothingQuality = 'high';
    wc.drawImage(source.img, x, y, w, h, 0, 0, work.width, work.height);
    const data = wc.getImageData(0, 0, work.width, work.height);
    const visible = PaperImage.removePaper(data.data, data.data, { ...options, bg: null });
    if (!visible && !data.data.some((v, i) => i % 4 === 3 && v)) {
      throw new Error('No ink detected. Turn off paper removal or try a clearer image.');
    }
    wc.putImageData(data, 0, 0);
    ctx.drawImage(work, dx, dy, dw, dh);
    work.width = work.height = 0;
  }
  return canvas;
}

// Keep the requested pixel dimensions even if a file cannot meet the cap.
async function encodeSignature(canvas, { jpg, maxBytes }, current) {
  const mime = jpg ? 'image/jpeg' : 'image/png';
  const encode = (quality) => new Promise(resolve => canvas.toBlob(resolve, mime, quality));
  const first = await encode(0.98);
  if (!first || first.type !== mime) throw new Error('This browser could not create the selected format.');
  if (first.size <= maxBytes || !jpg || !current()) return first;
  let low = 0.01, high = 0.98;
  let best = await encode(low);
  if (!best || best.size > maxBytes) return best;
  for (let i = 0; i < 7 && current(); i++) {
    const quality = (low + high) / 2;
    const blob = await encode(quality);
    if (blob && blob.size <= maxBytes) {
      best = blob;
      low = quality;
    } else {
      high = quality;
    }
  }
  return best;
}

function createResizer(root) {
  const standalone = root.hasAttribute('data-standalone');
  // This abstract pen stroke doubles as the interactive sample.
  const stroke = 'M15 80 C52 17 83 9 60 55 C41 90 19 105 34 71 C45 48 73 41 92 40 M69 90 Q101 23 113 33 C127 47 78 83 88 83 C102 84 121 43 119 55 L111 77 Q131 53 130 67 Q126 81 151 60 C169 46 172 18 160 24 C143 31 133 88 151 79 L169 62 Q155 91 182 65 Q180 79 196 65 Q203 60 215 61 M64 95 Q154 78 222 82';
  root.innerHTML = `
    <section class="workspace" aria-label="Signature">
      <div id="empty" class="empty" ${standalone ? '' : 'hidden'}>
        <svg viewBox="0 0 240 120" width="172" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round">
          <path d="M4 25V6H23 M217 6H236V25 M4 95V114H23 M217 114H236V95"/>
          <path stroke="var(--ink)" d="${stroke}"/>
        </svg>
        <h2>Drop a signature here</h2>
        <p>PNG, JPG or WebP · Paste with ${/Mac|iPhone|iPad/.test(navigator.platform) ? '⌘V' : 'Ctrl+V'}</p>
        <button class="btn" id="choose">Choose image</button>
        <button class="link" id="sample">Try a sample</button>
      </div>
      <input id="signature-file" type="file" accept="image/png,image/jpeg,image/webp" hidden>
      <div id="loaded" hidden>
        <div class="file-line">
          <span id="source-name"></span>
          <button id="replace" class="link" ${standalone ? '' : 'hidden'}>Replace</button>
          <button id="remove" class="link" ${standalone ? '' : 'hidden'}>Remove</button>
        </div>
        <div class="proof">
          <img id="proof-image" alt="Resized signature" hidden>
          <span id="pending">Preparing preview…</span>
        </div>
        <div class="result-line">
          <span id="result-details"></span>
          <button class="link" id="actual" aria-pressed="false">Actual size</button>
          <button class="btn-quiet" id="original" aria-pressed="false">Show original</button>
        </div>
      </div>
      <p role="alert" id="file-error"></p>
      <div class="adjustments">
        <label><input type="checkbox" id="trim" checked> Auto-crop to ink</label>
        <label><input type="checkbox" id="clean" checked> Remove paper</label>
      </div>
    </section>
    <section class="size-panel" aria-label="Output settings">
      <div class="panel-head"><h2>Output settings</h2><button class="link" id="reset">Reset</button></div>
      <div class="dimensions">
        <label>Width (px)<input type="number" id="width" value="140" min="1" max="4096" required></label>
        <span aria-hidden="true">×</span>
        <label>Height (px)<input type="number" id="height" value="60" min="1" max="4096" required></label>
      </div>
      <div class="choices" aria-label="Size presets" role="group">
        <button data-size="140x60">140 × 60</button>
        <button data-size="200x80">200 × 80</button>
        <button data-size="300x100">300 × 100</button>
      </div>
      <fieldset>
        <legend>File format</legend>
        <div class="formats">
          <label><input type="radio" name="format" id="jpg" checked> JPG</label>
          <label><input type="radio" name="format" id="png"> PNG</label>
        </div>
        <p id="format-tip"></p>
      </fieldset>
      <label for="limit">Maximum file size (KB)</label>
      <div class="choices limits" role="group" aria-label="File size limit">
        <button data-kb="10">10</button><button data-kb="20">20</button><button data-kb="50">50</button>
        <input type="number" id="limit" min="1" max="99999" value="20" placeholder="No limit" title="Custom limit in KB. Leave blank for no limit.">
      </div>
      <p class="small">Leave blank for no limit. 1 KB = 1,000 bytes.</p>
      <p id="resize-status" role="status"></p>
      <button class="btn" id="save" disabled>Download JPG</button>
    </section>`;

  const get = id => root.querySelector('#' + id);
  const proof = get('proof-image');
  const status = get('resize-status');
  const save = get('save');
  let source, options, result, resultUrl, timer, version = 0, readId = 0;

  function invalidate() {
    version++;
    clearTimeout(timer);
    result = null;
    save.disabled = true;
    get('original').setAttribute('aria-pressed', 'false');
    get('result-details').textContent = '';
    proof.hidden = true;
    proof.removeAttribute('src');
    get('pending').hidden = false;
    get('pending').textContent = 'Preparing preview…';
    if (resultUrl) URL.revokeObjectURL(resultUrl);
    resultUrl = null;
    status.textContent = '';
    status.classList.remove('warning');
  }

  function showError(text) {
    status.classList.add('warning');
    status.textContent = text;
    get('pending').textContent = 'Check output settings';
  }

  function update() {
    invalidate();
    const width = get('width').valueAsNumber, height = get('height').valueAsNumber;
    const limit = get('limit');
    const jpg = get('jpg').checked;
    const trim = get('trim').checked, clean = get('clean').checked;
    const format = jpg ? 'JPG' : 'PNG';
    save.textContent = 'Download ' + format;
    get('format-tip').textContent = options?.bg ? 'Uses the solid colour from the background remover.'
      : jpg ? 'White background. Quality adjusts to fit your limit.'
      : 'Keeps transparency. PNG is lossless and may exceed the limit.';
    for (const b of root.querySelectorAll('[data-size], [data-kb]')) {
      const selected = b.dataset.size ? b.dataset.size === `${width}x${height}` : b.dataset.kb === limit.value;
      b.setAttribute('aria-pressed', String(selected));
    }
    if (!get('width').validity.valid || !get('height').validity.valid || width * height > 4194304) {
      return showError('Use whole pixels from 1 to 4,096 per side and at most 4,194,304 pixels in total.');
    }
    if (!limit.validity.valid) return showError('Use a whole number from 1 to 99,999 KB or clear the limit.');
    if (!source) return;
    const spec = { width, height, trim, clean, jpg, maxBytes: limit.value ? Number(limit.value) * 1000 : Infinity };
    const currentVersion = version;
    const current = () => currentVersion === version;
    status.textContent = 'Preparing…';
    timer = setTimeout(async () => {
      let canvas;
      try {
        canvas = drawSignature(source, options, spec);
        const blob = await encodeSignature(canvas, spec, current);
        if (!current()) return;
        if (!blob) throw new Error('Could not encode this image. Try smaller dimensions.');
        const kb = (blob.size / 1000).toFixed(3).replace(/\.?0+$/, '');
        get('result-details').textContent = `${width} × ${height} px · ${format} · ${kb} KB`;
        resultUrl = URL.createObjectURL(blob);
        if (get('original').getAttribute('aria-pressed') !== 'true') showPreview(false);
        if (blob.size > spec.maxBytes) {
          return showError(`${kb} KB exceeds the limit. ${jpg ? 'Raise the limit or reduce the dimensions.' : 'Try JPG, raise the limit or reduce the dimensions.'}`);
        }
        const base = source.name.replace(/\.[^.]+$/, '') || 'signature';
        result = { url: resultUrl, name: `${base}-${width}x${height}.${format.toLowerCase()}` };
        save.disabled = false;
        status.textContent = `${kb} KB · ${limit.value ? 'Within the ' + limit.value + ' KB limit' : 'Ready to save'}`;
      } catch (e) {
        if (current()) showError(e.message || 'Unable to resize this image.');
      } finally {
        if (canvas) canvas.width = canvas.height = 0;
      }
    }, 140);
  }

  function showPreview(original) {
    get('original').setAttribute('aria-pressed', String(original));
    const url = original ? source.url : resultUrl;
    proof.hidden = !url;
    get('pending').hidden = !!url;
    if (url) proof.src = url;
    proof.alt = original ? 'Original signature' : 'Resized signature';
  }

  function clear() {
    readId++;
    invalidate();
    if (standalone && source) URL.revokeObjectURL(source.url);
    source = options = null;
    get('loaded').hidden = true;
    get('empty').hidden = !standalone;
    get('file-error').textContent = '';
    get('clean').disabled = false;
    get('actual').setAttribute('aria-pressed', 'false');
    proof.classList.remove('actual');
  }

  function open(item, opts) {
    clear();
    options = opts;
    source = { ...item, bounds: inkBounds(item, opts) };
    get('empty').hidden = true;
    get('loaded').hidden = false;
    get('source-name').textContent = `${item.name} · ${item.w} × ${item.h} px`;
    get('clean').disabled = opts.keep;
    if (opts.keep) get('file-error').textContent = 'Existing transparency preserved.';
    update();
  }

  get('original').onclick = () => showPreview(get('original').getAttribute('aria-pressed') !== 'true');
  get('actual').onclick = () => {
    const actual = proof.classList.toggle('actual');
    get('actual').setAttribute('aria-pressed', String(actual));
  };
  root.querySelectorAll('.size-panel input, .adjustments input').forEach(input => input.addEventListener('input', update));
  root.querySelectorAll('[data-size]').forEach(b => b.onclick = () => {
    [get('width').value, get('height').value] = b.dataset.size.split('x');
    update();
  });
  root.querySelectorAll('[data-kb]').forEach(b => b.onclick = () => {
    get('limit').value = b.dataset.kb;
    update();
  });
  get('reset').onclick = () => {
    get('width').value = 140;
    get('height').value = 60;
    get('limit').value = 20;
    get('jpg').checked = get('trim').checked = get('clean').checked = true;
    update();
  };
  save.onclick = () => {
    if (!result) return;
    const link = document.createElement('a');
    link.href = result.url;
    link.download = result.name;
    document.body.append(link);
    link.click();
    link.remove();
  };
  update();
  if (!standalone) return { open, clear };

  async function load(files) {
    if (!files?.length) return;
    const file = files[0];
    const error = get('file-error');
    const reason = files.length > 1 ? 'Please choose one signature at a time.' : PaperImage.rejectReason(file);
    if (reason) { readId++; error.textContent = reason; return; }
    clear();
    const loadingId = readId;
    error.textContent = 'Reading image…';
    const url = URL.createObjectURL(file);
    const item = await PaperImage.readImage(url);
    if (loadingId !== readId || item.error) {
      URL.revokeObjectURL(url);
      if (loadingId === readId) error.textContent = item.error;
      return;
    }
    open({ ...item, url, name: file.name || 'signature' }, {
      paper: item.analysis.paper, strength: PaperImage.DEFAULT_STRENGTH,
      bg: null, keep: !!item.analysis.cutout,
    });
  }

  const file = get('signature-file');
  get('replace').onclick = get('choose').onclick = () => file.click();
  get('remove').onclick = () => { clear(); update(); get('choose').focus(); };
  file.onchange = () => { load(file.files); file.value = ''; };
  get('sample').onclick = () => {
    const id = ++readId;
    const c = document.createElement('canvas');
    c.width = 960;
    c.height = 480;
    const ctx = c.getContext('2d');
    ctx.scale(4, 4);
    ctx.fillStyle = '#fffdf6';
    ctx.fillRect(0, 0, 240, 120);
    ctx.strokeStyle = '#143480';
    ctx.lineWidth = 2.7;
    ctx.lineCap = 'round';
    ctx.stroke(new Path2D(stroke));
    c.toBlob(blob => {
      if (id === readId && blob) load([new File([blob], 'sample.png', { type: 'image/png' })]);
    });
  };
  window.addEventListener('paste', e => {
    if (e.clipboardData?.files.length) {
      e.preventDefault();
      load(e.clipboardData.files);
    }
  });
  const endDrag = () => document.body.classList.remove('dragging');
  window.addEventListener('dragover', e => {
    e.preventDefault();
    if (e.dataTransfer.types.includes('Files')) document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', e => { if (!e.relatedTarget) endDrag(); });
  window.addEventListener('blur', endDrag);
  window.addEventListener('drop', e => {
    e.preventDefault();
    endDrag();
    load(e.dataTransfer.files);
  });
  window.addEventListener('pageshow', update);
}

const standaloneResizer = document.querySelector('#resizer[data-standalone]');
if (standaloneResizer) createResizer(standaloneResizer);

// Folder URLs resolve to an index automatically only on a web server.
if (location.protocol === 'file:') {
  for (const link of document.querySelectorAll('a[href$="/"]')) {
    if (link.protocol === 'file:') link.href += 'index.html';
  }
}
