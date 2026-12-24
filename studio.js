'use strict';

// Every demonstration uses fictional artwork created on this page.
const Studio = (() => {
  const $ = id => document.getElementById(id);
  const theme = $('theme');
  const isDark = () => getComputedStyle(document.documentElement).colorScheme === 'dark'
    || (!document.documentElement.dataset.theme && matchMedia('(prefers-color-scheme: dark)').matches);
  function labelTheme() {
    theme.title = 'Switch to ' + (isDark() ? 'light' : 'dark') + ' mode';
    theme.setAttribute('aria-label', theme.title);
    theme.classList.toggle('night', isDark());
    for (const meta of document.querySelectorAll('meta[name=theme-color]')) {
      const dark = document.documentElement.dataset.theme ? isDark() : meta.media.includes('dark');
      meta.content = dark ? '#11141b' : '#fafaf8';
    }
  }
  labelTheme();
  matchMedia('(prefers-color-scheme: dark)').addEventListener('change', labelTheme);
  theme.onclick = () => {
    document.documentElement.dataset.theme = isDark() ? 'light' : 'dark';
    try { sessionStorage.setItem('rp-theme', document.documentElement.dataset.theme); } catch { /* Tab only. */ }
    labelTheme();
  };
  if (!$('after')) return {};

  const kind = document.body.dataset.tool;
  const stamp = kind === 'stamp';
  const size = kind === 'size';
  const configure = $('configure');
  // The homepage shows the comparison without an editor.
  if (configure) configure.onclick = () => {
    const expanded = document.body.classList.toggle('configured');
    configure.setAttribute('aria-expanded', expanded);
    if (expanded) document.querySelector('.editor').scrollIntoView({ block: 'nearest' });
  };
  if (size && /Mac|iPhone|iPad/.test(navigator.platform)) $('paste-hint').querySelector('kbd').textContent = '⌘';

  function signature() {
    const paper = document.createElement('canvas');
    paper.width = 1500; paper.height = 1000;
    const c = paper.getContext('2d');
    const shade = c.createLinearGradient(0, 0, 860, 1100);
    shade.addColorStop(0, '#e2dace');
    shade.addColorStop(.48, '#f8f3e9');
    shade.addColorStop(1, '#e7e1d6');
    c.fillStyle = shade;
    c.fillRect(0, 0, paper.width, paper.height);
    // A repeatable paper grain makes comparison possible without a network image.
    let seed = 312;
    const random = () => (seed = (1664525 * seed + 1013904223) >>> 0) / 4294967296;
    const pixels = c.getImageData(0, 0, paper.width, paper.height);
    for (let i = 0; i < pixels.data.length; i += 4) {
      const d = 21 * (random() + random() - 1);
      for (let j = 0; j < 3; j++) pixels.data[i + j] += d;
    }
    c.putImageData(pixels, 0, 0);
    c.scale(2.5, 2.5);
    c.translate(300, 200);
    c.rotate(-.105);
    c.translate(-300, -200);
    c.strokeStyle = '#847b7029';
    c.lineWidth = 1;
    for (let y = -29; y < 510; y += 66) {
      c.beginPath(); c.moveTo(-60,y); c.lineTo(660,y); c.stroke();
    }
    // The curves are drawn with variable pressure, from hairline to downstroke.
    const ink = '#122047';
    function pen(path, nib = 1) {
      const line = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      line.setAttribute('d', path);
      const length = line.getTotalLength();
      c.strokeStyle = ink;
      c.lineCap = 'round';
      let last = line.getPointAtLength(0);
      for (let s = 1; s < length + 1; s += 1.35) {
        const p = line.getPointAtLength(s);
        c.lineWidth = nib * (1.2 + Math.max(0, p.y - last.y) * 1.85 + .32 * Math.sin(s / 5) + random() * .45);
        c.beginPath(); c.moveTo(last.x, last.y); c.lineTo(p.x, p.y); c.stroke();
        last = p;
      }
    }
    pen('M49 232 C74 224 153 93 173 100 C184 106 117 251 125 263 C132 271 153 238 162 226',1.23);
    pen('M66 218 C48 216 80 196 120 189 C149 184 173 185 195 188',.86);
    pen('M132 238 C157 212 229 117 220 115 C209 112 151 219 160 231 C167 241 203 201 194 196 C187 192 171 225 183 229 C197 234 221 196 225 193');
    pen('M204 192 C205 207 208 235 231 220 Q253 206 267 190');
    pen('M228 251 C247 227 307 110 319 117 C325 120 278 221 282 225 C285 228 353 118 362 126 C368 132 317 222 322 241 C327 258 351 225 366 208',1.16);
    pen('M380 197 C374 180 349 220 364 226 C377 230 389 192 379 195 C371 200 393 215 408 190 C405 201 392 228 396 219 C406 197 413 190 420 196 Q429 202 438 195');
    pen('M425 200 C431 213 477 103 469 122 C455 146 411 232 428 224 C441 220 453 207 464 204',.97);
    pen('M484 194 C477 183 452 215 461 219 C469 223 488 192 487 193 C475 218 480 223 496 203 L505 190 L493 219 C503 204 516 186 519 191 C522 195 505 219 526 213 Q549 205 565 187');
    pen('M79 278 C176 248 389 244 529 253 C412 244 210 255 131 268',.67);
    return paper;
  }

  const sample = stamp ? $('sample-art') : signature();
  const after = $('after');
  const before = $('before');
  function drawExample() {
    const w = after.width, h = after.height;
    const ctx = after.getContext('2d', { willReadFrequently: true });
    ctx.drawImage(sample, 0, 0, w, h);
    if (before) before.getContext('2d').drawImage(after, 0, 0);
    const image = ctx.getImageData(0, 0, w, h);
    const opts = stamp ? { extract: StampTool.extract, ink: 'colour', boost: 20, strength: 25, paper: [255,252,244] }
      : { strength: PaperImage.DEFAULT_STRENGTH, paper: [239,234,224] };
    PaperImage.removePaper(image.data, image.data, opts);
    ctx.putImageData(image, 0, 0);
  }
  if (stamp) {
    after.width = before.width = 800; after.height = before.height = 600;
  }
  drawExample();
  if (size) {
    const presets = document.querySelectorAll('[data-demo]');
    function syncPreset() {
      const w = $('width').valueAsNumber, h = $('height').valueAsNumber;
      for (const btn of presets) btn.setAttribute('aria-pressed', btn.dataset.demo === w + 'x' + h);
      if (!(w > 0 && h > 0)) return;
      const ratio = w / h;
      const frame = document.querySelector('.paper-frame');
      frame.style.aspectRatio = w + '/' + h;
      frame.style.width = Math.min(78, 41 * ratio) + '%';
      document.querySelector('.sizing span').textContent = w + ' × ' + h + ' px';
      // Fit the whole ink area within the selected shape, including narrow presets.
      after.style.width = Math.min(100, 2.4 / ratio * 100) + '%';
      after.style.height = Math.min(100, ratio / 2.4 * 100) + '%';
    }
    for (const b of presets) b.onclick = () => document.querySelector('[data-size="' + b.dataset.demo + '"]').click();
    $('resizer').addEventListener('input', syncPreset);
    $('resizer').addEventListener('click', syncPreset);
    syncPreset();
  } else {
    const slider = $('reveal');
    slider.oninput = () => {
      slider.parentNode.style.setProperty('--split', slider.value + '%');
      document.querySelector('.tag.original').hidden = slider.value < 24;
      document.querySelector('.tag.result').hidden = slider.value > 76;
      slider.setAttribute('aria-valuetext', slider.value + '% original, ' + (100 - slider.value) + '% transparent');
    };
    slider.oninput();
  }

  // Illustrations always use the sample. User files remain inside the editor.
  function miniature(target, source) {
    const canvas = document.createElement('canvas');
    canvas.width = 442; canvas.height = Math.round(442 * source.height / source.width);
    canvas.setAttribute('aria-hidden', 'true');
    canvas.getContext('2d').drawImage(source, 0, 0, canvas.width, canvas.height);
    target.append(canvas);
  }
  if (configure) {
    miniature($('guide-title'), after);
    miniature(document.querySelector('.art-0'), sample);
    miniature(document.querySelector('.art-1'), after);
    miniature(document.querySelector('.art-2'), after);
  }
  const strip = document.querySelector('.ink-strip');
  for (let i = 0; i < 10; i++) miniature(strip, after);
  return { sample };
})();
