'use strict';

// Stamp filters use paper-relative channel differences. Neutral text and
// shadows have low chroma, even when they are darker than the stamp.
const StampTool = (() => {
  const $ = id => document.getElementById(id);
  const hues = { blue: [218, 39], red: [0, 34], purple: [288, 36], green: [130, 49] };

  function prepare(item) {
    const { data, width, height } = item.preview;
    const paper = item.analysis.paper;
    // On a tight crop the border can consist almost entirely of ink.
    if (Math.max(...paper) - Math.min(...paper) > 42 || !item.analysis.light) {
      item.analysis.paper = PaperImage.WHITE;
    }
    const line = document.createElement('span');
    line.className = 'note';
    item.note.after(line);
    item.inkNote = line;
    item.autoInk = {};
    for (const mode of ['auto', 'white']) {
      const [r, g, b] = mode === 'auto' ? item.analysis.paper : PaperImage.WHITE;
      let coloured = 0;
      for (let i = 0; i < data.length; i += 4) {
        if (!data[i + 3]) continue;
        const R = Math.min(1, data[i] / r);
        const G = Math.min(1, data[i + 1] / g);
        const B = Math.min(1, data[i + 2] / b);
        if (Math.max(R, G, B) - Math.min(R, G, B) > 0.09) coloured++;
      }
      item.autoInk[mode] = coloured >= width * height * 0.001 ? 'colour' : 'all';
    }
  }

  function options(item, settings) {
    return {
      extract, trim: settings.trim, boost: settings.boost,
      ink: settings.ink === 'auto' ? item.autoInk[settings.paperMode] : settings.ink,
    };
  }

  function extract(src, dst, { paper, strength, ink, boost, bg }) {
    const kr = 255 / paper[0], kg = 255 / paper[1], kb = 255 / paper[2];
    const band = hues[ink];
    const colourOnly = ink !== 'all' && ink !== 'black';
    const floor = 2 + strength * (colourOnly ? 0.4 : 1.1);
    const gain = 1 + boost / 25;
    let kept = 0;
    for (let i = 0; i < src.length; i += 4) {
      const r = Math.min(255, src[i] * kr), g = Math.min(255, src[i + 1] * kg);
      const b = Math.min(255, src[i + 2] * kb);
      const hi = Math.max(r, g, b), lo = Math.min(r, g, b);
      const chroma = hi - lo, depth = 255 - lo;
      let alpha = 0;
      if (depth > floor && src[i + 3]) {
        let weight = 1;
        if (colourOnly) {
          weight = Math.min(1, Math.max(0, (chroma - floor) / 12));
          if (weight && band) {
            const sector = hi === r ? (g - b) / chroma
              : hi === g ? 2 + (b - r) / chroma : 4 + (r - g) / chroma;
            const delta = Math.abs((sector * 60 + 540 - band[0]) % 360 - 180);
            weight *= Math.min(1, Math.max(0, (band[1] + 5 - delta) / 10));
          }
        } else if (ink === 'black') {
          weight = Math.min(1, Math.max(0, (25 - chroma) / 12));
        }
        alpha = weight * Math.min(1, gain * (depth - floor) / (255 - floor)) * src[i + 3] / 255;
        if (alpha < 0.025) alpha = 0;
      }
      if (alpha) kept++;
      // Remove the paper's contribution before increasing ink opacity.
      const scale = alpha ? 255 / depth : 0;
      const R = (r - lo) * scale, G = (g - lo) * scale, B = (b - lo) * scale;
      dst[i] = bg ? R * alpha + bg[0] * (1 - alpha) : R;
      dst[i + 1] = bg ? G * alpha + bg[1] * (1 - alpha) : G;
      dst[i + 2] = bg ? B * alpha + bg[2] * (1 - alpha) : B;
      dst[i + 3] = bg ? 255 : 255 * alpha;
    }
    return kept;
  }

  // Crop after filtering so discarded print does not enlarge the output.
  function paint(ctx, image, trim) {
    const { data, width, height } = image;
    let left = 0, top = 0, right = width, bottom = height;
    if (trim) {
      let x0 = width, y0 = height, x1 = -1, y1 = -1;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          if (!data[(y * width + x) * 4 + 3]) continue;
          x0 = Math.min(x0, x); y0 = Math.min(y0, y);
          x1 = Math.max(x1, x); y1 = Math.max(y1, y);
        }
      }
      if (x1 >= 0) {
        const gap = Math.ceil(Math.max(x1 - x0 + 1, y1 - y0 + 1) * 0.025);
        left = Math.max(0, x0 - gap); top = Math.max(0, y0 - gap);
        right = Math.min(width, x1 + 1 + gap); bottom = Math.min(height, y1 + 1 + gap);
      }
    }
    if (ctx.canvas.width !== right - left) ctx.canvas.width = right - left;
    if (ctx.canvas.height !== bottom - top) ctx.canvas.height = bottom - top;
    ctx.putImageData(image, -left, -top);
  }

  function render(item, opts, kept) {
    paint(item.ctx, item.out, opts.trim);
    item.empty = !kept;
    item.downloadBtn.disabled = item.empty || !!item.exporting;
    item.card.querySelector('.act-resize').disabled = item.empty;
    item.err.textContent = item.empty ? 'No ink detected. Try All ink or lower Paper cleanup.' : '';
    item.inkNote.textContent = opts.keep || item.empty ? '' :
      ({ all: 'All ink', colour: 'Coloured ink', black: 'Black ink', red: 'Red ink',
        blue: 'Blue ink', green: 'Green ink', purple: 'Purple ink' })[opts.ink] +
      (opts.trim ? ' · Trimmed' : ' · Full frame');
  }

  function sync(settings) {
    settings.ink = document.querySelector('input[name="ink"]:checked').value;
    settings.trim = $('trim-stamp').checked;
    settings.boost = +$('boost').value;
    $('boost-val').textContent = settings.boost;
  }

  function bind(refresh, addFiles) {
    const form = $('stamp-settings');
    form.addEventListener('input', refresh);
    $('stamp-reset').onclick = () => {
      form.reset();
      refresh();
    };
    drawSample($('sample-art'));
    $('try-stamp').onclick = () => {
      $('sample-art').toBlob(blob => {
        if (blob) addFiles([new File([blob], 'sample-seal.png', { type: 'image/png' })]);
      });
    };
  }

  // Fictional two-colour sample drawn locally, without fetching assets.
  function drawSample(canvas) {
    const c = canvas.getContext('2d');
    c.fillStyle = '#fffcf4';
    c.fillRect(0, 0, 800, 600);
    c.fillStyle = '#4e4b49';
    c.font = 'bold 20px monospace';
    c.fillText('REF.  042', 50, 103);
    c.fillText('COPY', 685, 530);
    for (const y of [132, 182, 232, 390, 440, 490]) c.fillRect(50, y, 700, 3);
    c.translate(400, 300);
    c.rotate(-0.17);
    c.fillStyle = c.strokeStyle = '#234795';
    c.textAlign = 'center';
    c.textBaseline = 'middle';
    for (const [radius, weight] of [[248, 11], [230, 4], [172, 5]]) {
      c.beginPath(); c.arc(0, 0, radius, 0, 2 * Math.PI);
      c.lineWidth = weight; c.stroke();
    }
    function arcText(text, step, lower) {
      c.font = 'bold 34px Arial';
      [...text].forEach((letter, i) => {
        c.save();
        c.rotate((i - (text.length - 1) / 2) * step);
        c.fillText(letter, 0, lower ? 200 : -200);
        c.restore();
      });
    }
    arcText('REMOVEPAPER', 0.185, false);
    arcText('INK STUDIO', -0.19, true);
    c.font = 'bold 72px Arial';
    c.fillText('SAMPLE', 0, 3);
    for (const y of [-53, 53]) c.fillRect(-152, y - 3, 304, 6);
    c.font = '48px Arial';
    for (const x of [-201, 201]) c.fillText('★', x, 0);
    c.font = 'bold 34px Arial';
    c.fillText('•  •  •', 0, -100);
    c.fillText('2026', 0, 102);
  }

  return { prepare, options, extract, paint, render, sync, bind };
})();
