'use strict';

// Background Remover: makes light paper transparent in document images.
// Runs entirely in the browser, with no dependencies and no upload.

(() => {
  const { DEFAULT_STRENGTH, WHITE, rejectReason, readImage, removePaper } = PaperImage;
  const MAX_OUTPUT_PIXELS = 16_777_216;     // iOS Safari canvas area limit
  const MAX_OUTPUT_SIDE = 16_384;           // conservative canvas side limit
  const MAX_ITEMS = 30;                     // keeps memory bounded on phones
  const $ = (id) => document.getElementById(id);
  const els = {
    pick: $('pick'), file: $('file'), notice: $('notice'),
    strength: $('strength'), strengthVal: $('strength-val'), strengthReset: $('strength-reset'),
    paper: $('paper'), bgmode: $('bgmode'), bgcolor: $('bgcolor'), checks: $('checks'),
    clear: $('clear'), status: $('status'), grid: $('grid'),
  };

  const settings = { strength: DEFAULT_STRENGTH, bg: null, paperMode: 'auto' };
  const stamps = document.getElementById('stamp-editor') ? StampTool : null;
  const dialog = $('resize-dialog');
  const resizer = createResizer($('resizer'), !!stamps);
  function openResizer(item, opts) {
    dialog.showModal();
    resizer.open(item, opts);
  }
  $('close-resizer').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', resizer.clear);
  const items = [];
  const queue = [];
  let running = false;
  let pastedCount = 0;

  const yieldToBrowser = () => new Promise((r) => setTimeout(r, 0));

  function optsFor(item, snapshot = settings) {
    return {
      paper: snapshot.paperMode === 'white' ? WHITE : item.analysis.paper,
      strength: snapshot.strength,
      bg: snapshot.bg,
      keep: !!item.analysis.cutout,
      ...(stamps ? stamps.options(item, snapshot) : {}),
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
        <button type="button" class="btn-quiet act-resize" disabled>Resize</button>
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
    const resize = q('.act-resize');
    resize.setAttribute('aria-label', `Resize ${name}`);
    resize.addEventListener('click', () => openResizer(item, optsFor(item)));
    item.downloadBtn.addEventListener('click', () => requestDownload(item));

    els.grid.prepend(li);
    return item;
  }

  function addNote(item, text) {
    item.notes.push(text);
    showNotes(item);
  }
  function showNotes(item) {
    item.note.textContent = [...item.notes, item.cleanupNote].filter(Boolean).join(' ');
    item.note.hidden = !item.note.textContent;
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

  function updateClear() {
    els.clear.hidden = items.length < 2;
    document.body.classList.toggle('editing', items.length > 0);
  }

  function updateStatus(processingIndex) {
    const ready = items.filter((i) => i.ready && !i.empty).length;
    const faint = items.filter(i => i.ready && i.faint).length;
    const empty = items.filter((i) => i.ready && i.empty).length;
    const failed = items.filter((i) => i.failed).length;
    if (processingIndex) {
      els.status.textContent = `Processing image ${processingIndex} of ${items.length}…`;
      return;
    }
    const parts = [];
    if (ready > faint) parts.push(`${ready-faint} image${ready-faint === 1 ? '' : 's'} ready`);
    if (faint) parts.push(`${faint} with very faint ink`);
    if (empty) parts.push(items.length === 1 ? 'No matching ink' : `${empty} with no matching ink`);
    if (failed) parts.push(`${failed} couldn't be opened`);
    const message = parts.length ? parts.join(', ') + '.' : '';
    if (els.status.textContent !== message) els.status.textContent = message;
  }

  function fail(item, msg) {
    item.failed = true;
    item.busy.hidden = true;
    item.err.textContent = msg;
    if (item.url) { URL.revokeObjectURL(item.url); item.url = null; }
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
      const source = await readImage(item.url);
      if (item.removed) return;
      if (source.error) return fail(item, source.error);
      const { w, h, preview } = source;
      Object.assign(item, source);
      if (stamps) stamps.prepare(item);
      const { width: pw, height: ph } = preview;
      const [ow, oh] = fitOutput(w, h, MAX_OUTPUT_PIXELS);
      if (ow < w || oh < h) addNote(item, `Large image: download limited to ${ow}×${oh}.`);

      if (item.analysis.cutout) addNote(item, 'This image already has a transparent background, so it is kept as it is.');
      else if (!item.analysis.light) addNote(item, "The background doesn't look like light paper, so the result may be poor.");

      item.orig.src = item.url;
      item.canvas.width = pw; item.canvas.height = ph;
      item.out = new ImageData(pw, ph);
      item.ctx = item.canvas.getContext('2d');
      render(item);
      item.ready = true;
      item.busy.hidden = true;
      item.compareBtn.disabled = false;
      item.downloadBtn.disabled = !!item.empty;
      item.card.querySelector('.act-resize').disabled = !!item.empty;
    } catch (e) {
      console.error(e);
      fail(item, 'Something went wrong while processing this image.');
    }
  }

  // A one-pixel stroke can disappear when the preview is scaled before cleanup.
  // Only on an empty reduced preview, clean strips at the actual export size first.
  function recoverFineInk(item, opts) {
    const [w,h] = fitOutput(item.w, item.h, MAX_OUTPUT_PIXELS);
    const {width,height} = item.out;
    if (w <= width && h <= height) return 0;
    const strip = document.createElement('canvas');
    strip.width = w;
    strip.height = Math.min(h, Math.max(1, Math.floor(1000000 / w)));
    let kept = 0, faint = true;
    try {
      const ctx = strip.getContext('2d', {willReadFrequently:true});
      for (let y=0; y<h; y+=strip.height) {
        const rows = Math.min(h-y,strip.height);
        ctx.clearRect(0,0,w,rows);
        ctx.drawImage(item.img,0,-y,w,h);
        const data = ctx.getImageData(0,0,w,rows);
        const stats = {};
        const count = removePaper(data.data,data.data,opts,stats);
        if (!count) continue;
        kept += count;
        faint = faint && stats.faint;
        ctx.putImageData(data,0,0);
        item.ctx.imageSmoothingQuality = 'high';
        item.ctx.drawImage(strip,0,0,w,rows,0,y*height/h,width,rows*height/h);
      }
      item.faint = !!kept && faint;
      return kept;
    } catch {
      item.ctx.putImageData(item.out,0,0);
      return 0;
    } finally {
      strip.width = strip.height = 0;
    }
  }

  function render(item) {
    if (!item.preview || item.removed) return 0;
    const opts = optsFor(item);
    let kept = removePaper(item.preview.data, item.out.data, opts, item);
    if (stamps) stamps.render(item, opts, kept);
    else {
      item.err.textContent = '';
      item.ctx.putImageData(item.out, 0, 0);
      const fineInk = !kept && recoverFineInk(item, opts);
      if (fineInk) kept = fineInk;
      item.empty = !kept;
      item.downloadBtn.disabled = item.empty || !!item.exporting;
      item.card.querySelector('.act-resize').disabled = item.empty;
      item.cleanupNote = item.empty
        ? (opts.keep ? 'This image is fully transparent.' : 'No ink remains. Lower the cleanup strength or try Pure white paper.')
        : item.faint ? (opts.keep ? 'The original ink is very faint. Check it before saving.'
          : 'The ink is very faint. Lower the cleanup strength before saving for a darker result.')
        : fineInk ? 'Fine strokes were found at export size. Check the downloaded image at full size.'
        : !opts.keep && kept < item.out.width * item.out.height * 0.0005
          ? 'Almost everything was removed. Try a lower cleanup strength or Pure white paper.' : '';
      showNotes(item);
    }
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
      if (!running && gen === renderGen) updateStatus();
    })();
  }

  // ---------- download ----------

  // Full-size exports run one at a time and use the settings from the moment
  // the button was pressed.
  let exportChain = Promise.resolve();

  function requestDownload(item) {
    if (!item.ready || item.removed) return;
    const snapshot = { ...settings, generation: renderGen };
    const btn = item.downloadBtn;
    item.exporting = true;
    btn.disabled = true;
    btn.textContent = 'Preparing…';
    item.err.textContent = '';
    exportChain = exportChain.then(() => exportItem(item, snapshot)).finally(() => {
      btn.textContent = 'Download PNG';
      item.exporting = false;
      btn.disabled = item.removed || !!item.empty;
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
      const stats = {};
      const kept = removePaper(data.data, data.data, opts, stats);
      if (!kept) return stamps ? 'No stamp ink found. Try All ink or reduce paper cleanup.'
        : 'No ink remains in this export. Lower the cleanup strength or choose another image.';
      if (!stamps && stats.faint && !item.faint) return 'The full-size ink is very faint. Lower the cleanup strength before saving.';
      if (stamps) stamps.paint(ctx, data, opts.trim);
      else ctx.putImageData(data, 0, 0);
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
    if (typeof blob === 'string') {
      if (snapshot.generation === renderGen) item.err.textContent = blob;
      return;
    }
    if (!blob) {
      item.err.textContent = "Couldn't create the PNG. The image may be too large for this device's memory.";
      return;
    }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    const base = item.name.replace(/\.[^.]+$/, '') || 'image';
    a.download = stamps ? `${base}-stamp.png` : opts.bg ? `${base}-clean.png` : `${base}-transparent.png`;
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
  if (!stamps) {
    els.strength.addEventListener('input', () => setStrength(+els.strength.value));
    els.strengthReset.addEventListener('click', () => setStrength(DEFAULT_STRENGTH));
    els.paper.addEventListener('change', () => { settings.paperMode = els.paper.value; renderAll(); });
  }

  function updateBg() {
    const solid = els.bgmode.value === 'color';
    els.bgcolor.hidden = !solid;
    settings.bg = solid ? hexToRgb(els.bgcolor.value) : null;
    renderAll();
  }
  els.bgmode?.addEventListener('change', updateBg);
  els.bgcolor?.addEventListener('input', updateBg);

  els.checks.addEventListener('change', () => { els.grid.dataset.checks = els.checks.value; });

  // Firefox restores form values after a reload; make the state match them.
  function syncFromForm() {
    if (stamps) stamps.sync(settings);
    settings.strength = +els.strength.value;
    els.strengthVal.textContent = els.strength.value;
    settings.paperMode = els.paper.value;
    els.grid.dataset.checks = els.checks.value;
    if (els.bgmode) updateBg();
    else renderAll();
  }
  if (stamps) stamps.bind(syncFromForm, addFiles);
  syncFromForm();
  window.addEventListener('pageshow', syncFromForm);

  els.clear.addEventListener('click', () => {
    for (const it of items.slice()) removeItem(it, false);
    showSkipped([]);
    els.pick.focus();
  });

  if (/Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent)) {
    $('paste-hint').querySelector('kbd').textContent = '⌘';
  }

  if (!stamps) $('try-signature').onclick = () => {
    Studio.sample.toBlob(blob => {
      if (blob) addFiles([new File([blob], 'sample-signature.png', { type: 'image/png' })]);
    });
  };
  els.pick.addEventListener('click', () => els.file.click());
  els.file.addEventListener('change', () => { addFiles(els.file.files); els.file.value = ''; });

  // Drops anywhere on the page add files; never let the browser navigate away.
  let dragDepth = 0;
  const hasFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
  window.addEventListener('dragenter', (e) => {
    if (dialog.open || !hasFiles(e)) return;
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
    if (dialog.open || !hasFiles(e)) return;
    if (--dragDepth <= 0) { dragDepth = 0; document.body.classList.remove('dragging'); }
  });
  window.addEventListener('drop', (e) => {
    e.preventDefault();
    dragDepth = 0;
    document.body.classList.remove('dragging');
    if (!dialog.open && e.dataTransfer?.files?.length) addFiles(e.dataTransfer.files);
  });

  window.addEventListener('paste', (e) => {
    if (dialog.open) return;
    const files = e.clipboardData?.files;
    if (files && files.length) { e.preventDefault(); addFiles(files, true); }
  });
})();
