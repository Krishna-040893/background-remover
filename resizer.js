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
async function encodeSignature(canvas, { jpg, minBytes, maxBytes }, current) {
  const mime = jpg ? 'image/jpeg' : 'image/png';
  const encode = (quality) => new Promise(resolve => canvas.toBlob(resolve, mime, quality));
  // Use the extra JPEG quality before considering padding for a minimum.
  const qualityCeiling = minBytes ? 1 : 0.98;
  const first = await encode(qualityCeiling);
  if (!first || first.type !== mime) throw new Error('This browser could not create the selected format.');
  // For an exact target, leave room for the four-byte JPEG comment header
  // if the encoder misses the requested size by just a few bytes.
  const fits = size => size <= maxBytes && (size >= minBytes || size + 4 <= maxBytes);
  if (!jpg || fits(first.size) || !current()) return first;
  let low = 0.01, high = qualityCeiling;
  let best = await encode(low);
  if (!best || best.size > maxBytes) return best;
  for (let i = 0; i < 7 && current(); i++) {
    const quality = (low + high) / 2;
    const blob = await encode(quality);
    if (blob && fits(blob.size)) {
      best = blob;
      low = quality;
    } else {
      high = quality;
    }
  }
  return best;
}

// Insert padding only in images we encoded ourselves. Keep the end marker
// last so that decoders never need to tolerate bytes after the image.
function paddingBlock(jpg, size) {
  const bytes = new Uint8Array(size);
  const view = new DataView(bytes.buffer);
  if (jpg) {
    // JPEG COM length includes the two length bytes but not the marker.
    view.setUint16(0, 0xfffe);
    view.setUint16(2, size - 2);
    bytes.fill(32, 4);
  } else {
    // Private ancillary PNG chunk. CRC-32 covers the type and payload.
    view.setUint32(0, size - 12);
    bytes.set([0x72, 0x70, 0x41, 0x44], 4); // rpAD
    let crc = 0xffffffff;
    for (let i = 4; i < size - 4; i++) {
      crc ^= bytes[i];
      for (let j = 0; j < 8; j++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
    }
    view.setUint32(size - 4, ~crc);
  }
  return new Blob([bytes]);
}

function meetMinimum(blob, { jpg, minBytes, maxBytes }) {
  if (!minBytes || blob.size > maxBytes) return blob;
  // Where the range permits it, also clear a minimum measured in 1,024-byte units.
  const preferred = Math.ceil(minBytes * 1024 / 1000);
  const target = preferred <= maxBytes ? preferred : minBytes;
  if (blob.size >= target) return blob;
  const overhead = jpg ? 4 : 12;
  let remaining = Math.max(overhead, target - blob.size);
  if (blob.size + remaining > maxBytes) {
    if (blob.size >= minBytes) return blob;
    throw new Error('The range is too narrow for file padding. Widen it or try another format.');
  }
  const end = blob.size - (jpg ? 2 : 12); // Before JPEG EOI or PNG IEND.
  const parts = [blob.slice(0, end)];
  // Reuse small blocks and stay below the JPEG segment length limit.
  const blockSize = 60000;
  if (remaining >= blockSize + overhead) {
    const block = paddingBlock(jpg, blockSize);
    while (remaining >= blockSize + overhead) {
      parts.push(block);
      remaining -= blockSize;
    }
  }
  parts.push(paddingBlock(jpg, remaining), blob.slice(end));
  return new Blob(parts, { type: blob.type });
}

const inKB = bytes => String(bytes / 1000);

function createResizer(root, stamp = false) {
  const standalone = root.hasAttribute('data-standalone');
  const sizes = stamp ? [[200, 200], [400, 400], [600, 600]] : [[140, 60], [200, 80], [300, 100]];
  const [defaultWidth, defaultHeight] = stamp ? sizes[1] : sizes[0];
  // This abstract pen stroke doubles as the interactive sample.
  const stroke = 'M15 80 C52 17 83 9 60 55 C41 90 19 105 34 71 C45 48 73 41 92 40 M69 90 Q101 23 113 33 C127 47 78 83 88 83 C102 84 121 43 119 55 L111 77 Q131 53 130 67 Q126 81 151 60 C169 46 172 18 160 24 C143 31 133 88 151 79 L169 62 Q155 91 182 65 Q180 79 196 65 Q203 60 215 61 M64 95 Q154 78 222 82';
  root.innerHTML = `
    <section class="workspace" aria-label="${stamp ? 'Stamp' : 'Signature'}">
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
        <label><input type="checkbox" id="clean" checked> ${stamp ? 'Apply stamp settings' : 'Remove paper'}</label>
      </div>
    </section>
    <section class="size-panel" aria-label="Output settings">
      <div class="panel-head"><h2>Output settings</h2><button class="link" id="reset">Reset</button></div>
      <div class="dimensions">
        <label>Width (px)<input type="number" id="width" value="${defaultWidth}" min="1" max="4096" required></label>
        <span aria-hidden="true">×</span>
        <label>Height (px)<input type="number" id="height" value="${defaultHeight}" min="1" max="4096" required></label>
      </div>
      <div class="choices" aria-label="Size presets" role="group">
        ${sizes.map(([w, h]) => `<button data-size="${w}x${h}">${w} × ${h}</button>`).join('')}
      </div>
      <fieldset>
        <legend>File format</legend>
        <div class="formats">
          <label><input type="radio" name="format" id="jpg" checked> JPG</label>
          <label><input type="radio" name="format" id="png"> PNG</label>
        </div>
        <p id="format-tip"></p>
      </fieldset>
      <div class="dimensions">
        <label>Minimum (KB)<input type="number" id="minimum" min="0" max="99999" placeholder="None" aria-describedby="size-help"></label>
        <span aria-hidden="true">–</span>
        <label>Maximum (KB)<input type="number" id="limit" min="1" max="99999" value="20" placeholder="None" aria-describedby="size-help"></label>
      </div>
      <div class="choices limits" role="group" aria-label="File size presets in KB">
        <button data-kb="10" aria-label="Up to 10 KB">≤10</button>
        <button data-kb="20" aria-label="Up to 20 KB">≤20</button>
        <button data-kb="50" aria-label="Up to 50 KB">≤50</button>
        <button data-min="10" data-kb="20" aria-label="10 to 20 KB">10–20</button>
        <button data-min="20" data-kb="50" aria-label="20 to 50 KB">20–50</button>
      </div>
      <p class="small" id="size-help">Leave either limit blank to skip it. 1 KB = 1,000 bytes.</p>
      <p id="resize-status" role="status"></p>
      <p class="small" id="padding-note" hidden></p>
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
    get('padding-note').hidden = true;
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
    const minimum = get('minimum'), limit = get('limit');
    const minBytes = Number(minimum.value) * 1000;
    const maxBytes = limit.value ? Number(limit.value) * 1000 : Infinity;
    const jpg = get('jpg').checked;
    const trim = get('trim').checked, clean = get('clean').checked;
    const format = jpg ? 'JPG' : 'PNG';
    save.textContent = 'Download ' + format;
    get('format-tip').textContent = options?.bg ? 'Uses the solid colour from the background remover.'
      : jpg ? 'White background. Quality adjusts to fit your limit.'
      : 'Keeps transparency. PNG is lossless and may exceed the limit.';
    for (const b of root.querySelectorAll('[data-size], [data-kb]')) {
      const selected = b.dataset.size ? b.dataset.size === `${width}x${height}`
        : Number(b.dataset.min || 0) * 1000 === minBytes && Number(b.dataset.kb) * 1000 === maxBytes;
      b.setAttribute('aria-pressed', String(selected));
    }
    if (!get('width').validity.valid || !get('height').validity.valid || width * height > 4194304) {
      return showError('Use whole pixels from 1 to 4,096 per side and at most 4,194,304 pixels in total.');
    }
    if (!minimum.validity.valid || !limit.validity.valid) {
      return showError('Use whole KB values up to 99,999. The maximum must be at least 1 KB.');
    }
    if (minBytes > maxBytes) return showError('The minimum cannot exceed the maximum.');
    if (!source) return;
    const spec = { width, height, trim, clean, jpg, minBytes, maxBytes };
    const currentVersion = version;
    const current = () => currentVersion === version;
    status.textContent = 'Preparing…';
    timer = setTimeout(async () => {
      let canvas;
      try {
        canvas = drawSignature(source, options, spec);
        const encoded = await encodeSignature(canvas, spec, current);
        if (!current()) return;
        if (!encoded) throw new Error('Could not encode this image. Try smaller dimensions.');
        const blob = meetMinimum(encoded, spec);
        const kb = inKB(blob.size);
        get('result-details').textContent = `${width} × ${height} px · ${format} · ${kb} KB`;
        resultUrl = URL.createObjectURL(blob);
        if (get('original').getAttribute('aria-pressed') !== 'true') showPreview(false);
        if (blob.size > spec.maxBytes) {
          return showError(`${kb} KB exceeds the limit. ${jpg ? 'Raise the limit or reduce the dimensions.' : 'Try JPG, raise the limit or reduce the dimensions.'}`);
        }
        if (blob.size < minBytes) return showError('Could not reach the minimum size.');
        if (blob.size > encoded.size) {
          const note = get('padding-note');
          note.textContent = `Added ${inKB(blob.size - encoded.size)} KB of padding without changing the image pixels.`;
          note.hidden = false;
        }
        const base = source.name.replace(/\.[^.]+$/, '') || 'signature';
        result = { url: resultUrl, name: `${base}-${width}x${height}.${format.toLowerCase()}` };
        save.disabled = false;
        let message = 'Ready to save';
        if (minBytes === maxBytes) message = 'Exact size';
        else if (minBytes && limit.value) message = `Within ${minimum.value}–${limit.value} KB`;
        else if (minBytes) message = 'Minimum met';
        else if (limit.value) message = `Within the ${limit.value} KB limit`;
        status.textContent = `${kb} KB · ${message}`;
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
    proof.alt = (original ? 'Original ' : 'Resized ') + (stamp ? 'stamp' : 'signature');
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
    get('minimum').value = b.dataset.min || '';
    get('limit').value = b.dataset.kb;
    update();
  });
  function reset() {
    get('width').value = defaultWidth;
    get('height').value = defaultHeight;
    get('minimum').value = '';
    get('limit').value = stamp ? '' : 20;
    get(stamp ? 'png' : 'jpg').checked = get('trim').checked = get('clean').checked = true;
    update();
  }
  get('reset').onclick = reset;
  save.onclick = () => {
    if (!result) return;
    const link = document.createElement('a');
    link.href = result.url;
    link.download = result.name;
    document.body.append(link);
    link.click();
    link.remove();
  };
  if (stamp) reset();
  else update();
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
