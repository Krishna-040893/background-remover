'use strict';

// Shared local file checks, decoding and paper removal.
const PaperImage = (() => {
  const MAX_FILE_BYTES = 80 * 1024 * 1024;  // refuse before decoding
  const MAX_INPUT_PIXELS = 100_000_000;     // refuse after reading dimensions
  const PREVIEW_MAX_SIDE = 1000;            // previews are processed at this size
  const DEFAULT_STRENGTH = 35;
  const MAX_MARGIN = 90;                    // strength 100 = paper minus 90 levels
  const MIN_ALPHA = 0.04;                   // below this opacity a pixel counts as paper
  const IMAGE_EXT = /\.(png|jpe?g|jfif|webp|gif|bmp|avif|heic|heif|tiff?)$/i;
  const WHITE = [255, 255, 255];

  const lumOf = (d, i) => (d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8;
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
  // Count nontransparent pixels separately from high-contrast ink.
  function removePaper(src, dst, opts, stats) {
    const { paper, strength, bg, keep } = opts;
    if (opts.extract && !keep) return opts.extract(src, dst, opts);
    const margin = (strength / 100) * MAX_MARGIN;
    const wp = paper.map((v) => Math.max(32, v - margin));
    const kr = 255 / wp[0], kg = 255 / wp[1], kb = 255 / wp[2];
    const br = bg ? bg[0] : 0, bgG = bg ? bg[1] : 0, bb = bg ? bg[2] : 0;
    let kept = 0, strongest = 0;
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
      // Count actual ink before compositing. Even faint strokes can survive export.
      if (Math.round(A * 255)) kept++;
      if (A > strongest) strongest = A;
      if (bg) {
        dst[i] = R * A + br * (1 - A);
        dst[i + 1] = G * A + bgG * (1 - A);
        dst[i + 2] = B * A + bb * (1 - A);
        dst[i + 3] = 255;
      } else {
        dst[i] = R; dst[i + 1] = G; dst[i + 2] = B; dst[i + 3] = A * 255;
      }
    }
    if (stats) stats.faint = kept > 0 && strongest < 0.10;
    return kept;
  }

  function rejectReason(file) {
    const t = file.type || '';
    if (t === 'image/svg+xml' || /\.svg$/i.test(file.name)) return 'SVG files are not supported. Convert to PNG first.';
    if (t === 'application/pdf' || /\.pdf$/i.test(file.name)) return 'This tool edits images. Save the page with PDF to images first, then choose that file.';
    if (!(t.startsWith('image/') || (!t && IMAGE_EXT.test(file.name)))) return 'Not an image file.';
    if (file.size > MAX_FILE_BYTES) return 'File is larger than 80 MB.';
    return null;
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

  async function readImage(url) {
    let img;
    try {
      img = await loadImage(url);
    } catch {
      return { error: "Couldn't open this image. It may be damaged or in an unsupported format. Try a PNG, JPG or WebP copy." };
    }
    const w = img.naturalWidth, h = img.naturalHeight;
    if (!w || !h) return { error: "Couldn't read this image's size." };
    if (w * h > MAX_INPUT_PIXELS) return { error: `This image is too large (${w}×${h}). Please use one under 100 megapixels.` };
    const c = document.createElement('canvas');
    try {
      await img.decode();
      const scale = Math.min(1, PREVIEW_MAX_SIDE / Math.max(w, h));
      c.width = Math.max(1, Math.round(w * scale));
      c.height = Math.max(1, Math.round(h * scale));
      const ctx = c.getContext('2d', { willReadFrequently: true });
      ctx.drawImage(img, 0, 0, c.width, c.height);
      const preview = ctx.getImageData(0, 0, c.width, c.height);
      return { img, w, h, preview, analysis: analysePaper(preview) };
    } catch {
      return { error: "Couldn't decode this image. Try a smaller file or another format." };
    } finally {
      c.width = c.height = 0;
    }
  }

  return { DEFAULT_STRENGTH, WHITE, rejectReason, readImage, removePaper };
})();
