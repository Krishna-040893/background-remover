'use strict';

// Background Remover: makes light paper transparent in document images.
// Runs entirely in the browser, with no dependencies and no upload.

(() => {
  const MAX_FILE_BYTES = 80 * 1024 * 1024;  // refuse before decoding
  const MAX_INPUT_PIXELS = 100_000_000;     // refuse after reading dimensions
  const MAX_OUTPUT_PIXELS = 16_777_216;     // iOS Safari canvas area limit
  const MAX_OUTPUT_SIDE = 16_384;           // conservative canvas side limit
  const MAX_ITEMS = 30;                     // keeps memory bounded on phones
  const PREVIEW_MAX_SIDE = 1000;            // previews are processed at this size
  const DEFAULT_STRENGTH = 35;
  const MAX_MARGIN = 90;                    // strength 100 = paper minus 90 levels
  const MIN_ALPHA = 0.04;                   // below this opacity a pixel counts as paper
  const IMAGE_EXT = /\.(png|jpe?g|jfif|webp|gif|bmp|avif|heic|heif|tiff?)$/i;
  const WHITE = [255, 255, 255];

  const $ = (id) => document.getElementById(id);
  const els = {
    pick: $('pick'), file: $('file'), notice: $('notice'),
    strength: $('strength'), strengthVal: $('strength-val'), strengthReset: $('strength-reset'),
    paper: $('paper'), bgmode: $('bgmode'), bgcolor: $('bgcolor'), checks: $('checks'),
    clear: $('clear'), status: $('status'), grid: $('grid'),
  };

  const settings = { strength: DEFAULT_STRENGTH, bg: null, paperMode: 'auto' };
  const items = [];
  const queue = [];
  let running = false;
  let pastedCount = 0;

  const lumOf = (d, i) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
  const yieldToBrowser = () => new Promise((r) => setTimeout(r, 0));

  // ---------- paper detection ----------

  // Per-channel median of a list of pixel offsets.
  function medianColour(d, offsets) {
    const hr = new Uint32Array(256), hg = new Uint32Array(256), hb = new Uint32Array(256);
    for (const i of offsets) { hr[d[i]]++; hg[d[i + 1]]++; hb[d[i + 2]]++; }
    const half = offsets.length / 2;
    const med = (h) => { let a = 0; for (let v = 0; v < 256; v++) { a += h[v]; if (a >= half) return v; } return 255; };
    return [med(hr), med(hg), med(hb)];
  }

  // Works out the paper colour of a preview image.
  // 1. The image border is nearly always paper, so use it when it is light.
  // 2. Otherwise (for example a phone photo of paper on a dark table) use the
  //    lightest 60 % of pixels, splitting histogram ties exactly.
  // A mostly transparent border means the image is already a cut-out.
  function analysePaper(img) {
    const { data: d, width: w, height: h } = img;
    const band = Math.max(2, Math.round(Math.min(w, h) * 0.03));
    const border = [];
    let borderClear = 0, borderTotal = 0;
    const step = Math.max(1, Math.floor((2 * band * (w + h)) / 40_000));
    let k = 0;
    for (let y = 0; y < h; y++) {
      const inBandY = y < band || y >= h - band;
      for (let x = 0; x < w; x++) {
        if (!inBandY && x >= band && x < w - band) { x = w - band - 1; continue; }
        if (k++ % step) continue;
        const i = (y * w + x) * 4;
        borderTotal++;
        if (d[i + 3] < 250) { borderClear++; continue; }
        border.push(i);
      }
    }
    if (borderTotal && borderClear / borderTotal > 0.1) return { cutout: true, paper: WHITE, light: true };

    if (border.length) {
      const b = medianColour(d, border);
      if (((b[0] * 77 + b[1] * 150 + b[2] * 29) >> 8) >= 150) return { paper: b, light: true, source: 'border' };
    }

    // Fallback: lightest 60 % of opaque pixels.
    const n = w * h;
    const s = Math.max(1, Math.floor(n / 250_000));
    const hist = new Uint32Array(256);
    let count = 0;
    for (let p = 0; p < n; p += s) {
      const i = p * 4;
      if (d[i + 3] < 250) continue;
      hist[lumOf(d, i)]++; count++;
    }
    if (!count) return { cutout: true, paper: WHITE, light: true };
    const target = Math.ceil(count * 0.6);
    let acc = 0, cut = 0;
    for (let l = 255; l >= 0; l--) { if (acc + hist[l] >= target) { cut = l; break; } acc += hist[l]; }
    let atCut = target - acc;            // how many pixels exactly at `cut` to include
    const picked = [];
    for (let p = 0; p < n; p += s) {
      const i = p * 4;
      if (d[i + 3] < 250) continue;
      const l = lumOf(d, i);
      if (l > cut || (l === cut && atCut-- > 0)) picked.push(i);
    }
    const paper = medianColour(d, picked);
    const light = ((paper[0] * 77 + paper[1] * 150 + paper[2] * 29) >> 8) >= 150;
    return { paper: paper.map((v) => Math.max(v, 96)), light, source: 'brightest' };
  }

  // ---------- colour to alpha ----------

  // Removes the paper colour. Each channel is first white-balanced so the
  // paper maps to pure white (cream paper does not turn yellow). Opacity
  // comes from the distance to white, and the ink colour is un-mixed from the
  // white so edges stay smooth. `src` and `dst` may be the same array.
  // `opts.keep` copies pixels unchanged (existing cut-outs).
  // Returns how many pixels stayed clearly visible.
  function removePaper(src, dst, opts) {
    const { paper, strength, bg, keep } = opts;
    const margin = (strength / 100) * MAX_MARGIN;
    const wp = paper.map((v) => Math.max(32, v - margin));
    const kr = 255 / wp[0], kg = 255 / wp[1], kb = 255 / wp[2];
    const br = bg ? bg[0] : 0, bgG = bg ? bg[1] : 0, bb = bg ? bg[2] : 0;
    let kept = 0;
    for (let i = 0; i < src.length; i += 4) {
      let R, G, B, A;
      if (keep) {
        R = src[i]; G = src[i + 1]; B = src[i + 2]; A = src[i + 3] / 255;
      } else {
        const sa = src[i + 3] / 255;
        R = 255; G = 255; B = 255; A = 0;
        if (sa > 0) {
          const r = Math.min(255, src[i] * kr);
          const g = Math.min(255, src[i + 1] * kg);
          const b = Math.min(255, src[i + 2] * kb);
          const a = (255 - Math.min(r, g, b)) / 255;
          if (a >= MIN_ALPHA) {
            R = 255 - (255 - r) / a;
            G = 255 - (255 - g) / a;
            B = 255 - (255 - b) / a;
            A = a * sa;
          }
        }
      }
      if (A > 0.1) kept++;
      if (bg) {
        dst[i] = R * A + br * (1 - A);
        dst[i + 1] = G * A + bgG * (1 - A);
        dst[i + 2] = B * A + bb * (1 - A);
        dst[i + 3] = 255;
      } else {
        dst[i] = R; dst[i + 1] = G; dst[i + 2] = B; dst[i + 3] = A * 255;
      }
    }
    return kept;
  }

  function optsFor(item, snapshot = settings) {
    return {
      paper: snapshot.paperMode === 'white' ? WHITE : item.analysis.paper,
      strength: snapshot.strength,
      bg: snapshot.bg,
      keep: !!item.analysis.cutout,
    };
  }

  // Largest size within the canvas limits, never rounding above them.
  function fitOutput(w, h, maxPixels) {
    const s = Math.min(1, Math.sqrt(maxPixels / (w * h)), MAX_OUTPUT_SIDE / Math.max(w, h));
    let ow = Math.max(1, Math.floor(w * s)), oh = Math.max(1, Math.floor(h * s));
    while (ow * oh > maxPixels) { if (ow >= oh) ow--; else oh--; }
    return [ow, oh];
  }

  // ---------- input ----------

  function rejectReason(file) {
    const t = file.type || '';
    if (t === 'image/svg+xml' || /\.svg$/i.test(file.name)) return 'SVG files are not supported. Convert to PNG first.';
    if (t === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'PDFs are not supported. Export or screenshot the page as PNG or JPG first.';
    if (!(t.startsWith('image/') || (!t && IMAGE_EXT.test(file.name)))) return 'Not an image file.';
    if (file.size > MAX_FILE_BYTES) return 'File is larger than 80 MB.';
    return null;
  }

  function addFiles(fileList, fromPaste = false) {
    const skipped = [];
    let added = 0;
    for (const file of fileList) {
      if (!file) continue;
      const reason = rejectReason(file);
      if (reason) { skipped.push([file.name || 'Unnamed file', reason]); continue; }
      if (items.length >= MAX_ITEMS) {
        skipped.push([file.name || 'Unnamed file', `Limit of ${MAX_ITEMS} images at once. Remove some first.`]);
        continue;
      }
      let name = file.name;
      if (!name || (fromPaste && /^image\.(png|jpe?g|gif|webp)$/i.test(name))) name = `pasted-image-${++pastedCount}.png`;
      const item = createItem(file, name);
      items.push(item);
      queue.push(item);
      added++;
    }
    showSkipped(skipped);
    if (added) { updateClear(); runQueue(); }
  }

  function showSkipped(skipped) {
    els.notice.textContent = '';
    if (!skipped.length) return;
    const box = document.createElement('div');
    box.className = 'notice-box';
    const p = document.createElement('p');
    p.className = 'notice-title';
    p.textContent = skipped.length === 1 ? '1 file was skipped:' : `${skipped.length} files were skipped:`;
    const ul = document.createElement('ul');
    for (const [name, reason] of skipped) {
      const li = document.createElement('li');
      li.textContent = `${name}: ${reason}`;
      ul.append(li);
    }
    box.append(p, ul);
    els.notice.append(box);
  }

  // ---------- items and cards ----------

  function createItem(file, name) {
    const li = document.createElement('li');
    li.className = 'card';
    li.innerHTML = `
      <div class="stage">
        <canvas role="img"></canvas>
        <img class="orig" alt="" hidden>
        <div class="busy">Waiting…</div>
      </div>
      <div class="meta"><span class="name"></span><span class="note" hidden></span></div>
      <div class="actions">
        <button type="button" class="btn-quiet act-compare" aria-pressed="false" disabled>Show original</button>
        <button type="button" class="btn-quiet act-remove">Remove</button>
        <button type="button" class="btn act-download" disabled>Download PNG</button>
      </div>
      <p class="err" role="alert"></p>`;
    const q = (s) => li.querySelector(s);
    const item = {
      file, name, url: null, img: null, preview: null, analysis: null,
      w: 0, h: 0, notes: [], removed: false, ready: false, failed: false,
      card: li, canvas: q('canvas'), orig: q('img.orig'), busy: q('.busy'),
      note: q('.note'), err: q('.err'),
      compareBtn: q('.act-compare'), removeBtn: q('.act-remove'), downloadBtn: q('.act-download'),
    };
    q('.name').textContent = name;
    q('.name').title = name;
    item.canvas.setAttribute('aria-label', `Result for ${name}`);
    item.orig.alt = `Original ${name}`;
    item.compareBtn.setAttribute('aria-label', `Show original for ${name}`);
    item.removeBtn.setAttribute('aria-label', `Remove ${name}`);
    item.downloadBtn.setAttribute('aria-label', `Download PNG for ${name}`);

    item.compareBtn.addEventListener('click', () => {
      const on = item.compareBtn.getAttribute('aria-pressed') !== 'true';
      item.compareBtn.setAttribute('aria-pressed', String(on));
      item.orig.hidden = !on;
      item.canvas.hidden = on;
    });
    item.removeBtn.addEventListener('click', () => removeItem(item, true));
    item.downloadBtn.addEventListener('click', () => requestDownload(item));

    els.grid.prepend(li);
    return item;
  }

  function addNote(item, text) {
    item.notes.push(text);
    item.note.textContent = item.notes.join(' ');
    item.note.hidden = false;
  }

  function removeItem(item, focusNext) {
    item.removed = true;
    if (item.url) URL.revokeObjectURL(item.url);
    item.canvas.width = item.canvas.height = 0;
    item.img = item.preview = item.out = item.ctx = null;
    item.orig.removeAttribute('src');
    const idx = items.indexOf(item);
    if (idx >= 0) items.splice(idx, 1);
    const qi = queue.indexOf(item);
    if (qi >= 0) queue.splice(qi, 1);
    const next = item.card.nextElementSibling || item.card.previousElementSibling;
    item.card.remove();
    if (focusNext) (next ? next.querySelector('button:not([disabled])') : els.pick)?.focus();
    updateClear();
    updateStatus();
  }

  function updateClear() { els.clear.hidden = items.length < 2; }

  function updateStatus(processingIndex) {
    const ready = items.filter((i) => i.ready).length;
    const failed = items.filter((i) => i.failed).length;
    if (processingIndex) {
      els.status.textContent = `Processing image ${processingIndex} of ${items.length}…`;
      return;
    }
    const parts = [];
    if (ready) parts.push(`${ready} image${ready === 1 ? '' : 's'} ready`);
    if (failed) parts.push(`${failed} couldn't be opened`);
    els.status.textContent = parts.length ? parts.join(', ') + '.' : '';
  }

  function fail(item, msg) {
    item.failed = true;
    item.busy.hidden = true;
    item.err.textContent = msg;
    if (item.url) { URL.revokeObjectURL(item.url); item.url = null; }
  }

  // Loads just enough to know the size; the full decode happens later,
  // only for images within the limits.
  function loadImage(url) {
    return new Promise((resolve, reject) => {
      const img = new Image();
      img.decoding = 'async';
      img.onload = () => resolve(img);
      img.onerror = () => reject(new Error('load failed'));
      img.src = url;
    });
  }

  // Process one image at a time to keep memory use predictable.
  async function runQueue() {
    if (running) return;
    running = true;
    try {
      while (queue.length) {
        const item = queue.shift();
        if (item.removed) continue;
        updateStatus(items.filter((i) => i.ready || i.failed).length + 1);
        item.busy.textContent = 'Processing…';
        await prepare(item);
        await yieldToBrowser();
      }
    } finally {
      running = false;
      updateStatus();
    }
  }

  async function prepare(item) {
    try {
      item.url = URL.createObjectURL(item.file);
      let img;
      try {
        img = await loadImage(item.url);
      } catch {
        return fail(item, "Couldn't open this image. It may be damaged, or in a format this browser can't read (for example HEIC outside Safari).");
      }
      if (item.removed) return;
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) return fail(item, "Couldn't read this image's size.");
      if (w * h > MAX_INPUT_PIXELS) return fail(item, `This image is too large (${w}×${h}). Please use one under 100 megapixels.`);
      try {
        await img.decode();
      } catch {
        return fail(item, "Couldn't open this image. It may be too large for this device's memory, or damaged.");
      }
      if (item.removed) return;
      item.w = w; item.h = h;

      const [ow, oh] = fitOutput(w, h, MAX_OUTPUT_PIXELS);
      if (ow < w) addNote(item, `Large image: the download will be ${ow}×${oh}.`);

      const pScale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(w, h));
      const pw = Math.max(1, Math.round(w * pScale)), ph = Math.max(1, Math.round(h * pScale));
      const c = document.createElement('canvas');
      c.width = pw; c.height = ph;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, pw, ph);
      item.preview = ctx.getImageData(0, 0, pw, ph);
      c.width = c.height = 0;

      item.analysis = analysePaper(item.preview);
      if (item.analysis.cutout) addNote(item, 'This image already has a transparent background, so it is kept as it is.');
      else if (!item.analysis.light) addNote(item, "The background doesn't look like light paper, so the result may be poor.");

      item.img = img;
      item.orig.src = item.url;
      item.canvas.width = pw; item.canvas.height = ph;
      item.out = new ImageData(pw, ph);
      item.ctx = item.canvas.getContext('2d');
      const kept = render(item);
      if (!item.analysis.cutout && kept < pw * ph * 0.0005) {
        addNote(item, 'Almost everything was removed. Try a lower cleanup strength, or set Paper colour to Pure white.');
      }
      item.ready = true;
      item.busy.hidden = true;
      item.compareBtn.disabled = false;
      item.downloadBtn.disabled = false;
    } catch (e) {
      console.error(e);
      fail(item, 'Something went wrong while processing this image.');
    }
  }

  function render(item) {
    if (!item.preview || item.removed) return 0;
    const kept = removePaper(item.preview.data, item.out.data, optsFor(item));
    item.ctx.putImageData(item.out, 0, 0);
    return kept;
  }

  // Redraw previews one card at a time so the page stays responsive. A newer
  // request cancels an older one between cards.
  let renderGen = 0;
  function renderAll() {
    const gen = ++renderGen;
    (async () => {
      await new Promise((r) => requestAnimationFrame(r));
      for (const it of items.slice()) {
        if (gen !== renderGen) return;
        if (it.ready) { render(it); await yieldToBrowser(); }
      }
    })();
  }

  // ---------- download ----------

  // Full-size exports run one at a time and use the settings from the moment
  // the button was pressed.
  let exportChain = Promise.resolve();

  function requestDownload(item) {
    if (!item.ready || item.removed) return;
    const snapshot = { ...settings };
    const btn = item.downloadBtn;
    btn.disabled = true;
    btn.textContent = 'Preparing…';
    item.err.textContent = '';
    exportChain = exportChain.then(() => exportItem(item, snapshot)).finally(() => {
      btn.textContent = 'Download PNG';
      btn.disabled = item.removed;
    });
  }

  async function encode(item, ow, oh, opts) {
    const c = document.createElement('canvas');
    try {
      c.width = ow; c.height = oh;
      const ctx = c.getContext('2d', { willReadFrequently: true });
      if (!ctx) return null;
      ctx.drawImage(item.img, 0, 0, ow, oh);
      const data = ctx.getImageData(0, 0, ow, oh);
      removePaper(data.data, data.data, opts);
      ctx.putImageData(data, 0, 0);
      return await new Promise((r) => c.toBlob(r, 'image/png'));
    } catch (e) {
      console.error(e);
      return null;
    } finally {
      c.width = c.height = 0;
    }
  }

  async function exportItem(item, snapshot) {
    await yieldToBrowser();
    if (item.removed || !item.img) return;
    const opts = optsFor(item, snapshot);
    let [ow, oh] = fitOutput(item.w, item.h, MAX_OUTPUT_PIXELS);
    let blob = await encode(item, ow, oh, opts);
    if (!blob && !item.removed) {
      // The device ran out of canvas memory: try once at a quarter of the area.
      [ow, oh] = fitOutput(item.w, item.h, Math.floor((ow * oh) / 4));
      blob = await encode(item, ow, oh, opts);
      if (blob) addNote(item, `This device could only export ${ow}×${oh}.`);
    }
    if (item.removed) return;
    if (!blob) {
      item.err.textContent = "Couldn't create the PNG. The image may be too large for this device's memory.";
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const base = item.name.replace(/\.[^.]+$/, '') || 'image';
    a.download = opts.bg ? `${base}-clean.png` : `${base}-transparent.png`;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60_000);
  }

  // ---------- controls ----------

  function hexToRgb(hex) {
    const n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }

  function setStrength(v) {
    settings.strength = v;
    els.strength.value = String(v);
    els.strengthVal.textContent = String(v);
    renderAll();
  }
  els.strength.addEventListener('input', () => setStrength(+els.strength.value));
  els.strengthReset.addEventListener('click', () => setStrength(DEFAULT_STRENGTH));

  els.paper.addEventListener('change', () => { settings.paperMode = els.paper.value; renderAll(); });

  function updateBg() {
    const solid = els.bgmode.value === 'color';
    els.bgcolor.hidden = !solid;
    settings.bg = solid ? hexToRgb(els.bgcolor.value) : null;
    renderAll();
  }
  els.bgmode.addEventListener('change', updateBg);
  els.bgcolor.addEventListener('input', updateBg);

  els.checks.addEventListener('change', () => { els.grid.dataset.checks = els.checks.value; });

  // Firefox restores form values after a reload; make the state match them.
  function syncFromForm() {
    settings.strength = +els.strength.value;
    els.strengthVal.textContent = els.strength.value;
    settings.paperMode = els.paper.value;
    els.grid.dataset.checks = els.checks.value;
    updateBg();
  }
  syncFromForm();
  window.addEventListener('pageshow', syncFromForm);

  els.clear.addEventListener('click', () => {
    for (const it of items.slice()) removeItem(it, false);
    showSkipped([]);
    els.pick.focus();
  });

  if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
    const t = document.getElementById('drop-title');
    t.textContent = t.textContent.replace('Ctrl+V', '⌘V');
  }

  els.pick.addEventListener('click', () => els.file.click());
  els.file.addEventListener('change', () => { addFiles(els.file.files); els.file.value = ''; });

  // Drops anywhere on the page add files; never let the browser navigate away.
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (!hasFiles(e)) return;
    e.preventDefault();
    if (++dragDepth === 1) document.body.classList.add('dragging');
  });
  window.addEventListener('dragover', (e) => {
    e.preventDefault();
    if (e.dataTransfer) e.dataTransfer.dropEffect = hasFiles(e) ? 'copy' : 'none';
  });
  const endDrag = () => { dragDepth = 0; document.body.classList.remove('dragging'); };
  window.addEventListener('blur', endDrag);
  window.addEventListener('dragend', endDrag);
  window.addEventListener('dragleave', (e) => {
    if (!hasFiles(e)) return;
    if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); }
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    if (e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  window.addEventListener('paste', (e) => {
    const files = e.clipboardData?.files;
    if (files && files.length) { e.preventDefault(); addFiles(files, true); }
  });
})();
