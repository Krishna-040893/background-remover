'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const panel = $('organiser');
  const mode = document.body.dataset.tool;
  const tool = window.PdfTool;
  const pictures = mode === 'images-to-pdf';
  const hints = {
    'merge-pdf': 'Add PDFs to combine them. Drag or use the arrows to change the order.',
    'reorder-pdf': 'Drag a page to its new position or use the arrows below it.',
    'delete-pdf-pages': 'Choose unwanted pages, then select Remove before downloading.',
    'extract-pdf-pages': 'Select the pages to keep. They will be saved in the order shown.',
    'split-pdf': 'Split every page or enter the last page of each section below.',
    'rotate-pdf': 'Turn a single page below or select several pages and rotate them together.'
  };
  const preferred = mode === 'split-pdf' ? 'split' : mode === 'extract-pdf-pages' ? 'selected' : 'all';
  if (!tool && !hints[mode]) {
    // Never export an unmodified copy when a preparation module failed to load.
    $('feedback').textContent = 'The PDF editor could not load. Reopen the page and try again.';
    $('feedback').classList.add('problem');
    $('choose').disabled = $('sample').disabled = true;
    return;
  }
  const icon = path => '<svg aria-hidden="true" width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="' + path + '"/></svg>';
  const turn = icon('M21 10a9 9 0 1 0-2 8M21 4v6h-6');
  panel.innerHTML = `
    <div class="pdf-heading">
      <div><h2 id="total" tabindex="-1"></h2><p>${tool?.hint || hints[mode]}</p></div>
      <a href="#output">Go to download ↓</a>
      <button type="button" class="btn-quiet" id="undo">${icon('M10 5 4 11l6 6M4 11h10a6 6 0 0 1 6 6v2')} Undo</button>
    </div>
    ${tool?.controls || ''}
    <div class="selection">
      <label for="ranges">Pages</label>
      <input id="ranges" placeholder="e.g. 1, 3-5" autocomplete="off" maxlength="850">
      <button class="btn-quiet" id="select-all">Select all</button>
      <span id="count" aria-live="polite"></span>
      <button class="btn-quiet" id="rotate">${turn} Rotate</button>
      <button class="btn-quiet" id="remove">${icon('M4 6h16M9 6V3h6v3M6 6l1 15h10l1-15M10 10v7m4-7v7')} Remove</button>
    </div>
    <p id="range-error" role="alert" hidden></p>
    <ol id="pages" aria-label="PDF pages"></ol>
    <a class="back-selection" href="#total">Back to page controls ↑</a>
    <div class="export">
      <label for="output">Save</label>
      <select id="output">
        <option value="all">All pages in one PDF</option>
        <option value="selected">Selected pages only</option>
        <option value="split">Split into PDFs (ZIP)</option>
      </select>
      <label id="cuts-label" hidden>Split after <input id="cuts" placeholder="Every page" autocomplete="off" maxlength="800"></label>
      <button class="btn primary" id="download">${icon('M12 3v13m-5-5 5 5 5-5M4 15v5h16v-5')}<span></span></button>
      <p id="result" role="status"></p>
    </div>
    <p class="use-note">Check the downloaded copy before sharing. Keep your originals. Removing pages does not redact hidden data.</p>`;
  const output = $('output');
  if (mode === 'delete-pdf-pages') output.querySelector('[value=selected]').remove();
  if (tool) {
    output.querySelector('[value=split]').remove();
    if (tool.wholeDocument) {
      output.querySelector('[value=selected]').remove();
      output.hidden = true;
      panel.querySelector('label[for=output]').hidden = true;
      panel.querySelector('.pdf-heading a').href = '#download';
    }
    if (tool.selective) output.add(new Option('Apply to selection, save all', 'apply'));
    if (tool.convert) output.options[0].textContent = 'All remaining pages';
  }
  const selected = new Set();
  const history = [];
  let pages = [], sources = [], busy = false, dragPage, cutsRevision = 0;
  let cutsNeedReview = false;
  const pdf = window.PDFLib;
  const many = (n, noun) => n + ' ' + noun + (n === 1 ? '' : 's');

  function message(text = '', error = false) {
    $('feedback').textContent = text;
    if (text === 'This PDF is protected.') {
      const link = document.createElement('a');
      link.href = location.protocol === 'file:' ? '../unlock-pdf/index.html' : '../unlock-pdf/';
      link.target = '_blank';
      link.rel = 'noopener noreferrer';
      link.textContent = 'Unlock PDF';
      $('feedback').append(' If it needs a password to open, use ', link, ' and choose the unlocked copy. If it opens without one, its restrictions prevent editing here. Ask the sender for an unrestricted copy.');
    }
    $('feedback').classList.toggle('problem', error);
  }
  function lock(value) {
    busy = value;
    panel.inert = value;
    panel.setAttribute('aria-busy', String(value));
    for (const id of ['choose', 'reset', 'sample']) $(id).disabled = value;
  }

  // Sample files are generated in memory and go through the usual import path.
  async function samples() {
    if (tool?.sample) return tool.sample();
    const files = [];
    const blue = pdf.rgb(.15, .31, .86);
    for (const names of [['Quarterly report', 'Expenses'], ['Invoice']]) {
      const doc = await pdf.PDFDocument.create();
      for (const name of names) {
        const p = doc.addPage([440, 570]);
        p.drawText('SAMPLE   /   ' + (files.length + 1), { x: 40, y: 507, size: 13, color: blue });
        p.drawText(name, { x: 40, y: 432, size: 34 });
        for (let i = 0; i < 6; i++) {
          p.drawRectangle({x: 40, y: 100 + i * 25, width: 320 - i % 3 * 66, height: 9, color: pdf.rgb(.83, .86, .93)});
          p.drawRectangle({x: 40 + i * 60, y: 280, width: 39, height: 32 + (i * 35 + name.length * 7) % 100, color: blue});
        }
      }
      files.push(new File([await doc.save()], names[0] + '.pdf', {type: 'application/pdf'}));
    }
    return files;
  }

  // The renderer receives its own bytes, never a document URL.
  let renderer, previewWorker;
  function loadScript(src) {
    return new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = src;
      script.onload = resolve;
      script.onerror = reject;
      document.head.append(script);
    });
  }
  async function loadRenderer() {
    if (!renderer) {
      const worker = '../assets/pdf/pdf.worker.min.js';
      await loadScript('../assets/pdf/pdf.min.js');
      // Local file URLs cannot start a module worker. Use PDF.js's in-page fallback.
      if (location.protocol === 'file:') await loadScript(worker);
      renderer = window.pdfjsLib;
      renderer.GlobalWorkerOptions.workerSrc = new URL(worker, document.baseURI).href;
    }
    // A batch of many single-page scans should still need just one worker.
    previewWorker ??= new renderer.PDFWorker();
  }
  let loading;
  async function previewDocument(file) {
    loading ??= loadRenderer();
    await loading;
    const task = renderer.getDocument({
      worker: previewWorker,
      data: new Uint8Array(await file.arrayBuffer()), useWasm: false, useWorkerFetch: false,
      isEvalSupported: false, stopAtErrors: true, maxImageSize: mode === 'pdf-to-images' ? -1 : 24000000, useSystemFonts: true
    });
    try {
      return await task.promise;
    } catch (error) {
      await task.destroy();
      throw error;
    }
  }
  async function getPreview(item) {
    const source = item.source;
    source.preview ??= previewDocument(source.file);
    return (await source.preview).getPage(item.index + 1);
  }
  const queue = new Set();
  let painting = false;
  async function paint() {
    if (painting) return;
    painting = true;
    while (queue.size) {
      const [card] = queue;
      queue.delete(card);
      if (!card.isConnected) continue;
      const {source, index} = card.item;
      let page;
      try {
        source.preview ??= previewDocument(source.file);
        const preview = await source.preview;
        if (!card.isConnected) continue;
        page = await preview.getPage(index + 1);
        const size = page.getViewport({scale: 1});
        const viewport = page.getViewport({scale: 340 / Math.max(size.width, size.height)});
        const canvas = document.createElement('canvas');
        canvas.width = Math.ceil(viewport.width);
        canvas.height = Math.ceil(viewport.height);
        await page.render({canvasContext: canvas.getContext('2d'), viewport}).promise;
        card.querySelector('.sheet').replaceChildren(canvas);
      } catch {
        card.querySelector('.sheet').textContent = 'Preview unavailable';
      } finally {
        page?.cleanup();
      }
    }
    painting = false;
  }
  const observer = new IntersectionObserver(entries => {
    for (const {target, isIntersecting} of entries) {
      if (isIntersecting) {
        observer.unobserve(target);
        queue.add(target);
      }
    }
    paint();
  }, {rootMargin: '300px'});

  // Undo keeps page references only. Release each preview when its source leaves the session.
  function release(source) {
    source.preview?.then(doc => doc.destroy()).catch(() => {});
    for (const item of source.items) {
      observer.unobserve(item.card);
      queue.delete(item.card);
    }
  }
  function remember(titles) {
    history.push({files: sources.length, order: pages.slice(), angles: pages.map(p => p.angle),
      cuts: $('cuts').value, cutsRevision, cutsNeedReview, selection: [...selected], titles});
    if (history.length > 40) history.shift();
    $('undo').disabled = false;
  }
  function restore() {
    const last = history.pop();
    sources.splice(last.files).forEach(release);
    pages = last.order;
    pages.forEach((p, i) => p.angle = last.angles[i]);
    for (const {input, before, after} of last.titles || []) {
      if (input.value === after) input.value = before;
    }
    clearSelection();
    if (last.cutsRevision === cutsRevision) {
      $('cuts').value = last.cuts;
      cutsNeedReview = last.cutsNeedReview;
    }
    last.selection.forEach(p => selected.add(p));
    showPages();
  }
  function reset() {
    dragPage = null;
    sources.forEach(release);
    pages = [];
    sources = [];
    history.length = 0;
    $('cuts').value = '';
    cutsRevision = 0;
    cutsNeedReview = false;
    tool?.reset();
    clearSelection();
    showPages();
    $('choose').focus();
  }
  function clearSelection() {
    selected.clear();
    $('ranges').value = '';
    $('range-error').hidden = true;
    $('ranges').setAttribute('aria-invalid', 'false');
  }

  async function add(files) {
    if (busy || files?.length === 0) return;
    const sample = !files;
    lock(true);
    message(pictures ? 'Opening images…' : 'Opening PDFs…');
    try {
      if (!pdf) throw Error('PDF tools could not load. Refresh this page and try again.');
      if (sample) files = await samples();
      if (tool?.single && files.length !== 1) throw Error('Choose one fillable PDF at a time.');
      const replaceSample = sources.length && (tool?.single || (sources[0].sample && !sample));
      const previous = replaceSample ? [] : sources;
      let total = previous.reduce((sum, s) => sum + s.size, 0);
      let count = previous.reduce((sum, s) => sum + s.items.length, 0);
      const pending = [];
      for (let file of files) {
        total += file.size;
        if (total > 50000000) throw Error('Choose a smaller batch. The session limit is 50 MB, including pages kept for Undo.');
        const originalSize = file.size;
        if (pictures) {
          file = await tool.picturePDF(file);
          total += Math.max(0, file.size - originalSize);
          if (total > 50000000) throw Error('The processed pictures exceed 50 MB. Try a smaller batch.');
        }
        const bytes = new Uint8Array(await file.arrayBuffer());
        let doc;
        try {
          if (!new TextDecoder().decode(bytes.subarray(0, 1024)).includes('%PDF-')) throw Error();
          doc = await pdf.PDFDocument.load(bytes, {updateMetadata: false});
        } catch (e) {
          // The bundled pdf-lib may report a plain Error for an encrypted document.
          if (e instanceof pdf.EncryptedPDFError || e.message?.includes('PDFDocument.load` is encrypted')) {
            throw Error('This PDF is protected.');
          }
          throw Error('Could not read ' + file.name + '. Choose a valid PDF.');
        }
        if (mode === 'pdf-to-images') checkedPageCount(doc);
        else if (hidesLayers(doc)) {
          throw Error(file.name + ' has hidden layers that this tool could reveal. Print it to a new PDF first, then choose that copy.');
        }
        doc.getPages().forEach(limitCrop);
        const form = doc.catalog.lookup(pdf.PDFName.of('AcroForm'));
        if (tool?.single) {
          tool.checkForm(doc, form);
        } else if (mode === 'flatten-pdf') {
          if (doc.getPageCount() + count > 200) throw Error('Choose up to 200 pages.');
          file = await tool.flatten(doc, form, file.name);
        } else if (doc.catalog.has(pdf.PDFName.of('Perms')) || form?.lookup(pdf.PDFName.of('Fields'))?.size() || form?.has(pdf.PDFName.of('XFA'))) {
          throw Error('Interactive forms and signed PDFs are unsupported. Choose a plain PDF.');
        }
        if (!doc.getPageCount()) throw Error('Choose a PDF with at least one page.');
        count += doc.getPageCount();
        if (count > 200) throw Error('Choose a smaller batch. The session limit is 200 pages, including pages kept for Undo.');
        const source = {file, doc, sample, number: previous.length + pending.length + 1, size: Math.max(file.size, originalSize)};
        source.items = doc.getPages().map((page, index) => {
          const item = {source, index, angle: 0, original: page.getRotation().angle};
          item.card = pageCard(item);
          return item;
        });
        pending.push(source);
      }
      if (replaceSample) reset();
      if (pages.length) remember();
      else {
        output.value = preferred;
        tool?.opened(pending[0].doc, sample);
      }
      sources.push(...pending);
      pages.push(...pending.flatMap(s => s.items));
      clearSelection();
      showPages();
      if (sample) message('Sample files. Choosing your own files will replace these examples.');
      else if (mode === 'merge-pdf' && sources.length === 1) message('Choose Add PDFs to include the next document.');
    } catch (err) {
      // Do not show internal errors from the PDF library.
      const internal = !err.message || err.constructor !== Error || err.message.startsWith('Expected instance of');
      message(internal ? 'Could not open this PDF. Check it in a PDF reader or request a fresh copy.' : err.message, true);
    } finally {
      lock(false);
    }
  }
  // Copied pages lose the document's layer settings, so content that a reader
  // hides would appear in the export. Detect every way a layer can be hidden.
  function hidesLayers(doc) {
    const key = pdf.PDFName.of;
    const dict = v => v instanceof pdf.PDFDict ? v : null;
    const list = v => v instanceof pdf.PDFArray ? v.asArray() : [];
    const layers = dict(doc.catalog.lookup(key('OCProperties')));
    if (!layers) return false;
    const config = dict(layers.lookup(key('D')));
    if (list(config?.lookup(key('OFF'))).length) return true;
    const groups = list(layers.lookup(key('OCGs')));
    const on = new Set(list(config?.lookup(key('ON'))).map(String));
    if (config?.lookup(key('BaseState')) === key('OFF') && groups.some(ref => !on.has(String(ref)))) return true;
    // Automatic states can hide a layer on screen or in print.
    if (list(config?.lookup(key('AS'))).length && groups.some(ref => {
      const usage = dict(dict(doc.context.lookup(ref))?.lookup(key('Usage')));
      return ['View','Print','Export'].some(k => dict(usage?.lookup(key(k)))?.lookup(key(k + 'State')) === key('OFF'));
    })) return true;
    // Membership rules can hide content while its layer is on.
    function inverted(value) {
      if (value instanceof pdf.PDFArray) return value.asArray().some(inverted);
      const node = value instanceof pdf.PDFStream ? value.dict : dict(value);
      if (!node) return false;
      if (node.lookup(key('Type')) === key('OCMD') &&
          (node.has(key('VE')) || [key('AllOff'),key('AnyOff')].includes(node.lookup(key('P'))))) return true;
      return node.values().some(inverted);
    }
    return doc.context.enumerateIndirectObjects().some(([,value]) => inverted(value));
  }
  // Only the part of a crop box on the page is visible. Labels must use it.
  function limitCrop(page) {
    const media = page.getMediaBox(), crop = page.getCropBox();
    const x = Math.max(media.x, crop.x), y = Math.max(media.y, crop.y);
    const width = Math.min(media.x + media.width, crop.x + crop.width) - x;
    const height = Math.min(media.y + media.height, crop.y + crop.height) - y;
    if (x === crop.x && y === crop.y && width === crop.width && height === crop.height) return;
    if (width > 0 && height > 0) page.setCropBox(x, y, width, height);
    else if (media.width > 0 && media.height > 0) page.setCropBox(media.x, media.y, media.width, media.height);
  }
  function pageCard(item) {
    const li = document.createElement('li');
    li.item = item;
    li.innerHTML = `
      <button class="pick-page" aria-pressed="false">
        <span class="position"></span><span class="sheet">Loading preview…</span>
        <span class="source"></span>
      </button>
      <div class="page-actions">
        <button data-action="left">${icon('M20 12H4m7-7-7 7 7 7')}</button>
        <button data-action="turn">${turn}</button>
        <button data-action="right">${icon('M4 12h16m-7-7 7 7-7 7')}</button>
      </div>`;
    const caption = li.querySelector('.source');
    caption.textContent = (item.index + 1) + ' · ' + item.source.file.name;
    caption.title = item.source.file.name;
    const handle = li.querySelector('.pick-page');
    handle.draggable = true;
    handle.onclick = () => {
      if (selected.has(item)) selected.delete(item);
      else selected.add(item);
      syncSelection();
    };
    li.querySelector('[data-action=left]').onclick = () => move(item, pages.indexOf(item) - 1, 'left');
    li.querySelector('[data-action=right]').onclick = () => move(item, pages.indexOf(item) + 1, 'right');
    li.querySelector('[data-action=turn]').onclick = () => rotate([item]);
    handle.ondragstart = e => {
      dragPage = item;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', 'PDF page');
    };
    li.ondragover = e => {
      if (!dragPage) return;
      e.preventDefault();
      li.classList.add('target');
    };
    li.ondragleave = e => { if (!li.contains(e.relatedTarget)) li.classList.remove('target'); };
    li.ondrop = e => {
      if (!dragPage) return;
      e.preventDefault();
      li.classList.remove('target');
      move(dragPage, pages.indexOf(item));
      dragPage = null;
    };
    handle.ondragend = () => { dragPage = null; };
    return li;
  }
  function move(item, to, action) {
    const from = pages.indexOf(item);
    if (from === to || from < 0 || to < 0 || to >= pages.length) return;
    remember();
    pages.splice(from, 1);
    pages.splice(to, 0, item);
    showPages();
    const button = item.card.querySelector('[data-action="' + action + '"]:enabled');
    (button || item.card.querySelector('.pick-page')).focus();
    message('Moved page ' + (from + 1) + ' to position ' + (to + 1) + '.');
  }
  function rotate(items) {
    remember();
    for (const item of items) {
      item.angle = (item.angle + 90) % 360;
      angle(item);
    }
    $('undo').disabled = false;
    message('Rotated ' + many(items.length, 'page') + ' clockwise.');
    updateExport();
  }
  function angle(item) {
    item.card.querySelector('.sheet').style.transform = 'rotate(' + item.angle + 'deg)';
  }
  function showPages() {
    message();
    const editing = pages.length > 0;
    document.body.classList.toggle('editing', editing);
    panel.classList.toggle('long', pages.length > 6);
    panel.hidden = $('reset').hidden = !editing;
    $('choose').querySelector('span').textContent = editing && !sources[0].sample
      ? (tool?.single ? 'Replace form' : pictures ? 'Add images' : 'Add PDFs')
      : (pictures ? 'Choose images' : mode === 'merge-pdf' ? 'Choose PDFs' : 'Choose PDF');
    $('undo').disabled = !history.length;
    $('total').textContent = many(pages.length, 'page') + ' from ' + many(new Set(pages.map(p => p.source)).size, 'file');
    const grid = $('pages');
    observer.disconnect();
    grid.replaceChildren();
    tool?.structure?.(pages);
    if (tool?.single) { updateExport(); return; }
    pages.forEach((item, i) => {
      const li = item.card;
      li.querySelector('.position').textContent = i + 1;
      angle(item);
      for (const [key, label] of [['left', 'Move page ' + (i + 1) + ' earlier'], ['right', 'Move page ' + (i + 1) + ' later'], ['turn', 'Rotate page ' + (i + 1) + ' clockwise']]) {
        const button = li.querySelector('[data-action=' + key + ']');
        button.setAttribute('aria-label', label);
        button.title = label;
        button.disabled = key === 'left' && !i || key === 'right' && i === pages.length - 1;
      }
      grid.append(li);
      if (!li.querySelector('canvas')) observer.observe(li);
    });
    syncSelection();
  }

  function syncSelection(typing = false) {
    const numbers = [];
    pages.forEach((item, i) => {
      const on = selected.has(item);
      if (on) numbers.push(i + 1);
      item.card.querySelector('.pick-page').setAttribute('aria-pressed', String(on));
    });
    const n = numbers.length;
    if (!typing) {
      $('ranges').value = numbers.join(', ');
      $('range-error').hidden = true;
      $('ranges').setAttribute('aria-invalid', 'false');
    }
    $('count').textContent = n + ' selected';
    $('select-all').textContent = n === pages.length ? 'Deselect all' : 'Select all';
    $('rotate').disabled = !n;
    $('remove').disabled = !n || n === pages.length;
    if (n === pages.length && n && mode === 'delete-pdf-pages') $('count').textContent += ' · Keep at least one page';
    updateExport();
  }
  $('ranges').oninput = () => {
    const value = $('ranges').value.trim();
    selected.clear();
    let valid = true;
    for (const part of value ? value.split(',') : []) {
      const match = part.trim().match(/^(\d+)(?:\s*-\s*(\d+))?$/);
      const start = Number(match?.[1]), end = Number(match?.[2] ?? start);
      if (!(start >= 1 && end >= start && end <= pages.length)) {
        valid = false;
        selected.clear();
        break;
      }
      for (let i = start; i <= end; i++) selected.add(pages[i - 1]);
    }
    $('ranges').setAttribute('aria-invalid', String(!valid));
    $('range-error').hidden = valid;
    $('range-error').textContent = 'Enter page numbers from 1 to ' + pages.length + ', separated by commas or hyphens.';
    syncSelection(true);
  };
  $('select-all').onclick = () => {
    if (selected.size === pages.length) selected.clear();
    else pages.forEach(p => selected.add(p));
    syncSelection();
  };
  $('remove').onclick = () => {
    if (!selected.size || selected.size === pages.length) return;
    remember();
    const count = selected.size;
    // Keep each surviving page in its section, even when earlier pages go away.
    // Leave an invalid set of cuts visible so it cannot turn into one file per page.
    const cuts = $('cuts').value.trim();
    if (cuts && !cutsNeedReview) {
      const ends = splitEnds(cuts);
      if (ends) {
        const retained = ends.map(end => pages.slice(0,end).filter(p => !selected.has(p)).length);
        const boundaries = [...new Set(retained.filter(n => n > 0 && n < pages.length-count))];
        if (boundaries.length) $('cuts').value = boundaries.join(', ');
        else cutsNeedReview = true;
      }
    }
    pages = pages.filter(p => !selected.has(p));
    clearSelection();
    showPages();
    message('Removed ' + many(count, 'page') + '. Undo to restore.');
  };
  $('rotate').onclick = () => rotate([...selected]);
  $('undo').onclick = restore;
  $('reset').onclick = reset;

  function splitEnds(text) {
    const ends = text.split(',').map(v => /^\d+$/.test(v.trim()) ? Number(v) : NaN);
    return ends.every((v,i) => v > (i ? ends[i-1] : 0) && v < pages.length) ? ends : null;
  }
  function groups() {
    if (!$('range-error').hidden) throw Error('Correct the page selection first.');
    if (mode === 'delete-pdf-pages' && selected.size) {
      throw Error('Click Remove to delete the selected pages, or deselect them to keep them.');
    }
    if (output.value === 'selected') {
      if (!selected.size) throw Error('Select at least one page to extract.');
      return [pages.filter(p => selected.has(p))];
    }
    if (output.value === 'apply' && !selected.size) throw Error('Select at least one page to edit.');
    if (output.value !== 'split') return [pages];
    if (pages.length < 2) throw Error('Add at least two pages to split.');
    if (cutsNeedReview) throw Error('Only one section remains. Enter new split points or clear the field to split every page.');
    const text = $('cuts').value.trim();
    if (!text) return pages.map(p => [p]);
    const ends = splitEnds(text);
    if (!ends) throw Error('Enter increasing page numbers below ' + pages.length + ', separated by commas.');
    const parts = [];
    let last = 0;
    for (const end of ends) {
      parts.push(pages.slice(last, end));
      last = end;
    }
    parts.push(pages.slice(last));
    return parts;
  }
  function updateExport() {
    const split = output.value === 'split';
    $('cuts-label').hidden = !split;
    $('download').querySelector('span').textContent = tool ? tool.downloadLabel(pages.length)
      : split ? 'Download ZIP' : 'Download PDF';
    $('download').disabled = true;
    try {
      const parts = groups();
      if (tool) {
        if (!parts[0].length) return;
        $('download').querySelector('span').textContent = tool.downloadLabel(parts[0].length);
        tool.validate(parts[0]);
      }
      $('result').textContent = tool?.summary ? tool.summary(parts[0]) : split
        ? many(parts.length, 'PDF') + ' in a ZIP. Leave blank for one file per page, or enter split points such as 2, 5.'
        : many(parts[0].length, 'page') + (output.value === 'apply' ? ' · Apply to ' + selected.size + ' selected, keep the rest unchanged.'
            : output.value === 'all' ? ' · Includes all remaining pages.' : ' · Only your selection, in the order shown.');
      $('download').disabled = false;
    } catch (err) {
      $('result').textContent = err.message;
    }
  }
  output.onchange = updateExport;
  $('cuts').oninput = () => { cutsRevision++; cutsNeedReview = false; updateExport(); };


  // A single inherited resource dictionary can describe drawings for an entire
  // document. Reachability alone cannot tell us which pages actually use them.
  function restrictResources(doc, pages) {
    const key = pdf.PDFName.of;
    const ctx = doc.context;
    const categories = ['XObject','Font','ExtGState','Pattern','Shading','ColorSpace','Properties'].map(key);
    const scopes = new Map();
    const pending = [];
    const retainedAnnotations = new Set();
    const resources = key('Resources');
    const unsafe = () => Error('Cannot safely separate this PDF’s shared page resources. Use the original PDF editor.');
    let remaining = 64000000;

    function scopeFor(dict, fallback) {
      const own = dict.lookup(resources);
      if (!own) return fallback;
      if (!(own instanceof pdf.PDFDict)) throw unsafe();
      if (!scopes.has(own)) {
        const names = new Map();
        for (const type of categories) {
          const table = own.lookup(type);
          if (!table) continue;
          if (!(table instanceof pdf.PDFDict)) throw unsafe();
          for (const [name,ref] of table.entries()) {
            const id = name.decodeText();
            if (!names.has(id)) names.set(id,[]);
            names.get(id).push({type,name,ref});
          }
        }
        const scope = {names, used:new Set(), streams:new Set()};
        scopes.set(own,scope);
        // Default colour spaces can be used without an explicit name in the stream.
        for (const id of ['DefaultGray','DefaultRGB','DefaultCMYK']) use(scope,id,'ColorSpace');
      }
      return scopes.get(own);
    }
    function use(scope,id,category) {
      for (const entry of scope?.names.get(id) || []) {
        if (scope.used.has(entry) || entry.type!==key(category)) continue;
        scope.used.add(entry);
        pending.push({...entry,scope});
      }
    }
    function decode(stream) {
      if (!(stream instanceof pdf.PDFStream)) throw unsafe();
      let bytes;
      if (stream instanceof pdf.PDFRawStream) {
        const params = stream.dict.lookup(key('DecodeParms'));
        const filters = params instanceof pdf.PDFArray ? params.asArray().map(v=>ctx.lookup(v)) : [params];
        if (filters.some(p=>p instanceof pdf.PDFDict && p.lookup(key('Predictor'))?.asNumber()>1)) throw unsafe();
        bytes = pdf.decodePDFRawStream(stream).getBytes();
      } else {
        bytes = stream.getUnencodedContents();
      }
      remaining -= bytes.length;
      if (remaining<0) throw unsafe();
      return bytes;
    }
    function scan(stream,scope) {
      if (!scope || !stream || scope.streams.has(stream)) return;
      scope.streams.add(stream);
      // Keep operands across streams, but separate adjacent tokens as readers
      // do. Otherwise a trailing Do and a leading Q become an unknown DoQ.
      let bytes;
      if (stream instanceof pdf.PDFArray) {
        const parts = stream.asArray().map(ref=>decode(ctx.lookup(ref)));
        bytes = new Uint8Array(parts.reduce((n,p)=>n+p.length,0)+Math.max(0,parts.length-1));
        let offset = 0;
        for (const [index,part] of parts.entries()) {
          if (index) bytes[offset++] = 32;
          bytes.set(part,offset);
          offset += part.length;
        }
      } else bytes = decode(stream);
      readOperators(bytes,(id,type)=>use(scope,id,type));
    }

    // Only executable operators consume resource names. Skip composite operands
    // atomically so printed text and marked-content dictionaries stay inert.
    function readOperators(bytes,reference) {
      let i = 0;
      const space = c => c===0 || c===9 || c===10 || c===12 || c===13 || c===32;
      const end = c => space(c) || [40,41,47,60,62,91,93,123,125,37].includes(c);
      function token(depth=0) {
        if (depth>128) throw unsafe();
        while (i<bytes.length) {
          if (space(bytes[i])) i++;
          else if (bytes[i]===37) {
            while (i<bytes.length && bytes[i]!==10 && bytes[i]!==13) i++;
          } else break;
        }
        if (i===bytes.length) return null;
        const c = bytes[i++];
        if (c===40) {
          let level = 1;
          while (level && i<bytes.length) {
            const b = bytes[i++];
            if (b===92) i++;
            else if (b===40) level++;
            else if (b===41) level--;
          }
          if (level) throw unsafe();
          return '';
        }
        if (c===60 && bytes[i]!==60) {
          i = bytes.indexOf(62,i)+1;
          if (!i) throw unsafe();
          return '';
        }
        if (c===91 || c===60) {
          if (c===60) i++;
          const close = c===91 ? ']' : '>>';
          for (;;) {
            const t = token(depth+1);
            if (t===close) break;
            if (t===null || t===']' || t==='>>') throw unsafe();
          }
          return '';
        }
        if (c===93) return ']';
        if (c===62 && bytes[i]===62) { i++; return '>>'; }
        if (c!==47 && end(c)) throw unsafe();
        const start = i-1;
        while (i<bytes.length && !end(bytes[i])) i++;
        if (i-start>4096) throw unsafe();
        const word = String.fromCharCode(...bytes.subarray(start,i));
        return c===47 ? word.replace(/#([0-9a-f]{2})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16))) : word;
      }
      function inlineImage() {
        const props = new Map();
        for (;;) {
          const k = token();
          if (k==='ID') break;
          if (!k?.startsWith('/')) throw unsafe();
          props.set(k,token());
        }
        // Binary pixels can contain "EI" and arbitrary operator-like bytes.
        // Only skip images whose exact byte length is known.
        if (props.has('/F') || props.has('/Filter') || !space(bytes[i])) throw unsafe();
        const mask = (props.get('/IM') ?? props.get('/ImageMask'))==='true';
        const cs = props.get('/CS') ?? props.get('/ColorSpace');
        const n = mask ? 1 : new Map([['/G',1],['/DeviceGray',1],['/RGB',3],['/DeviceRGB',3],['/CMYK',4],['/DeviceCMYK',4]]).get(cs);
        const w = Number(props.get('/W') ?? props.get('/Width'));
        const h = Number(props.get('/H') ?? props.get('/Height'));
        const bits = mask ? 1 : Number(props.get('/BPC') ?? props.get('/BitsPerComponent'));
        if (!n || ![1,2,4,8,16].includes(bits) || ![w,h].every(v=>Number.isSafeInteger(v) && v>0)) throw unsafe();
        i += bytes[i]===13 && bytes[i+1]===10 ? 2 : 1;
        i += Math.ceil(w*n*bits/8)*h;
        if (!space(bytes[i]) || token()!=='EI') throw unsafe();
      }
      const operators = new Map([['Do','XObject'],['Tf','Font'],['gs','ExtGState'],
        ['sh','Shading'],['CS','ColorSpace'],['cs','ColorSpace'],['SCN','Pattern'],
        ['scn','Pattern'],['BDC','Properties'],['DP','Properties']]);
      let last, previous;
      for (;;) {
        const t = token();
        if (t===null) break;
        if (t==='' || t.startsWith('/') || /^[+\-.\d]/.test(t) || ['true','false','null'].includes(t)) {
          previous = last;
          last = t;
          continue;
        }
        if (t==='BI') inlineImage();
        if (t===']' || t==='>>' || t==='ID' || t==='EI') throw unsafe();
        const type = operators.get(t);
        if (type) {
          const operand = t==='Tf' ? previous : last;
          if (operand?.startsWith('/')) reference(operand.slice(1),type);
          else if (!['SCN','scn','BDC','DP'].includes(t)) throw unsafe();
        }
        previous = last = undefined;
      }
    }
    function colorSpace(color,scope) {
      if (color instanceof pdf.PDFName) use(scope,color.decodeText(),'ColorSpace');
    }
    function drawing(stream,scope) {
      if (!(stream instanceof pdf.PDFStream)) return;
      const local = scopeFor(stream.dict,scope);
      const groupColor = stream.dict.lookup(key('Group'))?.lookup(key('CS'));
      if (groupColor instanceof pdf.PDFName) {
        // A transparency group may name a colour space from the enclosing
        // page even when the drawing supplies its own resource dictionary.
        const entries = local?.names.get(groupColor.decodeText());
        colorSpace(groupColor,entries?.some(e=>e.type===key('ColorSpace')) ? local : scope);
      }
      scan(stream,local);
    }
    function font(dict,scope) {
      if (!(dict instanceof pdf.PDFDict) || dict.lookup(key('Subtype'))!==key('Type3')) return;
      const glyphScope = scopeFor(dict,scope);
      for (const glyph of dict.lookup(key('CharProcs')).values()) scan(ctx.lookup(glyph),glyphScope);
    }
    function graphicsState(dict,scope) {
      if (!(dict instanceof pdf.PDFDict)) return;
      const mask = dict.lookup(key('SMask'));
      if (mask instanceof pdf.PDFDict) drawing(mask.lookup(key('G')),scope);
      const fonts = dict.lookup(key('Font'));
      if (fonts instanceof pdf.PDFArray) font(fonts.lookup(0),scope);
    }
    for (const page of pages) {
      const scope = scopeFor(page.node);
      colorSpace(page.node.lookup(key('Group'))?.lookup(key('CS')),scope);
      scan(page.node.Contents(),scope);
      for (const ref of page.node.Annots()?.asArray() || []) {
        const annotation = ctx.lookup(ref);
        retainedAnnotations.add(annotation);
        const ap = annotation.lookup(key('AP'));
        if (!(ap instanceof pdf.PDFDict)) continue;
        for (const appearance of ap.values()) {
          const value = ctx.lookup(appearance);
          if (value instanceof pdf.PDFDict) {
            for (const state of value.values()) drawing(ctx.lookup(state),scope);
          } else drawing(value,scope);
        }
      }
    }
    // Detach replies and popups from notes on excluded pages. Keep the reply itself.
    for (const annotation of retainedAnnotations) {
      // Hide and other actions can refer directly to an omitted annotation.
      // Keep plain links with checked destinations, without follow-on actions.
      annotation.delete(key('AA'));
      const action = annotation.lookup(key('A'));
      if (action instanceof pdf.PDFDict && [key('URI'),key('GoTo')].includes(action.lookup(key('S')))) {
        action.delete(key('Next'));
      } else annotation.delete(key('A'));
      for (const relation of ['IRT','Popup','Parent']) {
        const target = annotation.lookup(key(relation));
        if (target && !retainedAnnotations.has(target)) {
          annotation.delete(key(relation));
          if (relation==='IRT') annotation.delete(key('RT'));
        }
      }
    }
    while (pending.length) {
      const {ref,type,scope} = pending.pop();
      const obj = ctx.lookup(ref);
      const dict = obj instanceof pdf.PDFStream ? obj.dict : obj;
      if (!(dict instanceof pdf.PDFDict)) continue;
      colorSpace(dict.lookup(key('ColorSpace')),scope);
      if (type===key('Pattern')) {
        drawing(obj,scope);
        const shading = dict.lookup(key('Shading'));
        const data = shading instanceof pdf.PDFStream ? shading.dict : shading;
        if (data instanceof pdf.PDFDict) colorSpace(data.lookup(key('ColorSpace')),scope);
        graphicsState(dict.lookup(key('ExtGState')),scope);
      } else if (type===key('XObject') && dict.lookup(key('Subtype'))===key('Form')) {
        drawing(obj,scope);
      } else if (type===key('ExtGState')) {
        graphicsState(dict,scope);
      } else if (type===key('Font')) font(dict,scope);
    }
    // Resource tables can themselves be shared across independent scopes.
    // Replace them only on the copied dictionaries after tracing all retained uses.
    for (const [dict,{used}] of scopes) {
      const tables = new Map();
      for (const {type,name,ref} of used) {
        if (!tables.has(type)) tables.set(type,ctx.obj({}));
        tables.get(type).set(name,ref);
      }
      for (const type of categories) {
        if (tables.has(type)) dict.set(type,tables.get(type));
        else dict.delete(type);
      }
    }
  }

  // Reserve page references before following any links. Standard copyPages
  // recursively copies the target of a link, even if that page was excluded.
  async function copyPages(doc, source, indices) {
    await source.flush();
    const key = pdf.PDFName.of;
    const originals = source.getPages();
    const wanted = new Map(indices.map(i => [originals[i].ref, doc.context.nextRef()]));
    const copier = pdf.PDFObjectCopier.for(source.context, doc.context);
    // This map is internal to the pinned pdf-lib 1.17.1. Fail closed if it changes.
    if (!(copier.traversedObjects instanceof Map)) throw Error('Cannot safely copy these PDF pages.');
    for (const page of originals) copier.traversedObjects.set(page.ref, wanted.get(page.ref) || pdf.PDFNull);
    const copied = indices.map(i => {
      const original = originals[i];
      const node = original.node.clone();
      if (indices.length < originals.length) {
        node.delete(key('AA'));
        node.delete(key('B'));
        node.delete(key('PresSteps'));
      }
      const annotations = node.Annots();
      if (annotations) {
        const keep = source.context.obj([]);
        for (const entry of annotations.asArray()) {
          const annotation = source.context.lookup(entry);
          if (!(annotation instanceof pdf.PDFDict)) continue;
          const action = annotation.lookup(key('A'));
          const goTo = action instanceof pdf.PDFDict && action.lookup(key('S')) === key('GoTo');
          if (goTo || annotation.has(key('Dest'))) {
            // A new page tree does not inherit the source's named destinations.
            const dest = goTo ? action.lookup(key('D')) : annotation.lookup(key('Dest'));
            if (!(dest instanceof pdf.PDFArray) || !wanted.has(dest.get(0))) continue;
          }
          keep.push(entry);
        }
        node.set(key('Annots'),keep);
      }
      const ref = wanted.get(original.ref);
      const copy = copier.copy(node);
      doc.context.assign(ref,copy);
      return pdf.PDFPage.of(copy,ref,doc);
    });
    if (indices.length < originals.length) {
      try { restrictResources(doc,copied); }
      catch { throw Error('Cannot safely separate this PDF’s shared page resources. Use the original PDF editor.'); }
    }
    return copied;
  }
  // pdf-lib serialises even unreachable objects, including old field drawings.
  // Only run this on a disposable export, after generating new font resources.
  async function saveCopy(doc) {
    await doc.flush();
    const ctx = doc.context;
    const seen = new Set();
    const stack = Object.values(ctx.trailerInfo);
    const pages = new Set(doc.getPages().map(page=>page.node));
    while (stack.length) {
      const obj = stack.pop();
      if (!obj || seen.has(obj)) continue;
      seen.add(obj);
      if (obj instanceof pdf.PDFRef) stack.push(ctx.lookup(obj));
      else if (obj instanceof pdf.PDFStream) stack.push(obj.dict);
      else if (obj instanceof pdf.PDFArray) {
        for (const item of obj.asArray()) stack.push(item);
      } else if (obj instanceof pdf.PDFDict) {
        if (obj.get(pdf.PDFName.of('Type')) === pdf.PDFName.of('Page') && !pages.has(obj)) {
          throw Error('The PDF contains a reference to a page outside the output. Choose a plain PDF.');
        }
        for (const [,value] of obj.entries()) stack.push(value);
      }
    }
    for (const [ref] of ctx.enumerateIndirectObjects()) if (!seen.has(ref)) ctx.delete(ref);
    return doc.save({updateFieldAppearances:false});
  }

  // Validate and mark the same pages, even when the export keeps untouched pages.
  function targets(items) {
    return output.value === 'apply' ? items.filter(item => selected.has(item)) : items;
  }
  async function build(items, previewIndex = null) {
    if (tool?.single) return saveCopy(await tool.fill(items[0].source.file,copyPages));
    const included = previewIndex === null ? items : [items[previewIndex]];
    const doc = await pdf.PDFDocument.create();
    const copies = new Map();
    for (const source of new Set(included.map(p => p.source))) {
      const subset = included.filter(p => p.source === source);
      const batch = await copyPages(doc,source.doc, subset.map(p => p.index));
      subset.forEach((p, i) => copies.set(p, batch[i]));
    }
    for (const item of included) {
      const page = copies.get(item);
      page.setRotation(pdf.degrees((item.original + item.angle) % 360));
      doc.addPage(page);
    }
    if (tool) {
      const marked = targets(items);
      await tool.prepare(doc, included.map(item => marked.indexOf(item)), marked.length, included);
    }
    return saveCopy(doc);
  }
  async function pdfDownload(parts) {
    const split = parts.length > 1;
    const files = {};
    let size = 0, data;
    for (const [i, items] of parts.entries()) {
      $('result').textContent = 'Preparing PDF ' + (i + 1) + ' of ' + parts.length + '…';
      if (i % 5 === 0) await new Promise(resolve => setTimeout(resolve, 0));
      data = await build(items);
      size += data.length;
      if (size > 100000000) throw RangeError();
      if (split) files['part-' + String(i + 1).padStart(3, '0') + '.pdf'] = data;
    }
    const blob = split ? new Blob([fflate.zipSync(files, {level: 0})], {type: 'application/zip'})
      : new Blob([data], {type: 'application/pdf'});
    const name = split ? 'split-pages.zip' : tool ? mode + '.pdf' : output.value === 'selected' ? 'selected-pages.pdf' : 'organised.pdf';
    return {blob, name};
  }
  tool?.init({getPreview, previewDocument, build, lock, updateExport, remember, targets, items: () => groups()[0]});
  $('download').onclick = async () => {
    if (busy) return;
    lock(true);
    try {
      const parts = groups();
      tool?.validate(parts[0]);
      const {blob, name} = tool?.convert ? await tool.convert(parts[0]) : await pdfDownload(parts);
      const link = document.createElement('a');
      link.href = URL.createObjectURL(blob);
      link.download = name;
      document.body.append(link);
      link.click();
      link.remove();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
      $('result').textContent = 'Download prepared. Open the file to check your pages.';
    } catch (err) {
      $('result').textContent = err instanceof RangeError ? 'Output too large. Try smaller batches.' :
        (tool || err.message?.startsWith('Cannot safely')) && err.message ? err.message : 'Could not save this document. Try a smaller batch of plain PDFs.';
    } finally {
      lock(false);
    }
  };
  $('choose').onclick = () => $('files').click();
  $('files').onchange = () => {
    const files = Array.from($('files').files);
    $('files').value = '';
    add(files);
  };
  $('sample').onclick = () => add();
  window.addEventListener('dragover', e => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!busy) document.body.classList.add('dragging');
  });
  window.addEventListener('dragleave', e => {
    if (!e.relatedTarget) document.body.classList.remove('dragging');
  });
  window.addEventListener('drop', e => {
    e.preventDefault();
    document.body.classList.remove('dragging');
    if (e.dataTransfer.files.length) add(Array.from(e.dataTransfer.files));
  });
})();
