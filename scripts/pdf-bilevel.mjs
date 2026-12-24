// PDF.js's bundled fax decoder allocates for the requested height, even
// when a fax ends early. Check the codes, never the colour of decoded pixels.
// ITU-T T.4: terminating codes 0..63, then make-up codes 64,128,...,2560.
const longRuns = `
  00000001000 00000001100 00000001101 000000010010 000000010011 000000010100 000000010101
  000000010110 000000010111 000000011100 000000011101 000000011110 000000011111`;
function runTable(codes) {
  // A 13-bit lookahead covers every run. Store the number of bits consumed
  // in the low nibble so a valid zero-pixel run differs from an invalid code.
  const table = new Uint16Array(8192);
  (codes + longRuns).trim().split(/\s+/).forEach((code, index) => {
    const width = 1 << (13 - code.length);
    const start = parseInt(code, 2) * width;
    const pixels = index < 64 ? index : (index - 63) * 64;
    table.fill((pixels << 4) | code.length, start, start + width);
  });
  return table;
}
const white = runTable(`
  00110101 000111 0111 1000 1011 1100 1110 1111
  10011 10100 00111 01000 001000 000011 110100 110101
  101010 101011 0100111 0001100 0001000 0010111 0000011 0000100
  0101000 0101011 0010011 0100100 0011000 00000010 00000011 00011010
  00011011 00010010 00010011 00010100 00010101 00010110 00010111 00101000
  00101001 00101010 00101011 00101100 00101101 00000100 00000101 00001010
  00001011 01010010 01010011 01010100 01010101 00100100 00100101 01011000
  01011001 01011010 01011011 01001010 01001011 00110010 00110011 00110100
  11011 10010 010111 0110111 00110110 00110111 01100100 01100101
  01101000 01100111 011001100 011001101 011010010 011010011 011010100 011010101
  011010110 011010111 011011000 011011001 011011010 011011011 010011000 010011001
  010011010 011000 010011011`);
const black = runTable(`
  0000110111 010 11 10 011 0011 0010 00011
  000101 000100 0000100 0000101 0000111 00000100 00000111 000011000
  0000010111 0000011000 0000001000 00001100111 00001101000 00001101100 00000110111 00000101000
  00000010111 00000011000 000011001010 000011001011 000011001100 000011001101 000001101000 000001101001
  000001101010 000001101011 000011010010 000011010011 000011010100 000011010101 000011010110 000011010111
  000001101100 000001101101 000011011010 000011011011 000001010100 000001010101 000001010110 000001010111
  000001100100 000001100101 000001010010 000001010011 000000100100 000000110111 000000111000 000000100111
  000000101000 000001011000 000001011001 000000101011 000000101100 000001011010 000001100110 000001100111
  0000001111 000011001000 000011001001 000001011011 000000110011 000000110100 000000110101 0000001101100
  0000001101101 0000001001010 0000001001011 0000001001100 0000001001101 0000001110010 0000001110011 0000001110100
  0000001110101 0000001110110 0000001110111 0000001010010 0000001010011 0000001010100 0000001010101 0000001011010
  0000001011011 0000001100100 0000001100101`);

function check(condition) {
  if (!condition) throw Error('Incomplete or unsupported bilevel image');
}

function dimensions(width, height) {
  check(Number.isSafeInteger(width) && width > 0 && Number.isSafeInteger(height) && height > 0);
  check(Math.ceil(width / 8) * height <= 0x7fffffff);
}

// ITU-T T.4 Group 3 (1D or mixed) and T.6 Group 4 (2D). Only the changes
// in the reference row and the current row need to be retained.
function faxRows(data, columns, height, k, eol = false, align = false) {
  let bit = 0, markers = 0, reference = [], line = [];
  const end = data.length * 8;
  function peek() {
    const i = Math.floor(bit / 8);
    const word = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    return (word >>> (11 - (bit & 7))) & 8191;
  }
  function consume(length) {
    bit += length;
    check(bit <= end);
  }
  function run(table) {
    let sum = 0, code;
    do {
      code = table[peek()];
      check(code !== 0);
      consume(code & 15);
      sum += code >>> 4;
      check(sum <= columns);
    } while ((code >>> 4) >= 64);
    return sum;
  }
  for (let row = 0; row < height; row++) {
    let oneDimensional = k === 0;
    // Some Group 3 encoders put the fill before the EOL so the data
    // *after* it starts on a byte boundary. Don't skip part of that EOL.
    if (align && !((eol || markers) && k >= 0 && peek() < 4)) bit = Math.ceil(bit / 8) * 8;
    if (k >= 0) {
      // EOL is eleven or more zeroes followed by one. It can occur even
      // when not required. A second EOL cannot satisfy a row of pixels.
      if (peek() < 4) {
        consume(11);
        while (peek() === 0) consume(13);
        while (!(peek() & 4096)) consume(1);
        consume(1);
        markers++;
      } else check(!eol);
      if (k > 0) {
        oneDimensional = !!(peek() & 4096);
        consume(1);
      }
    }
    let x = 0, offset = 0;
    while (x < columns) {
      const first = x === 0 && line.length === 0;
      const isBlack = line.length & 1;
      const start = x;
      if (oneDimensional) {
        x += run(isBlack ? black : white);
        line.push(x);
      } else {
        const mode = peek() >>> 6;
        if (mode >= 16 && mode < 32) { // 001, horizontal pair
          consume(3);
          x += run(isBlack ? black : white);
          line.push(x);
          x += run(isBlack ? white : black);
          line.push(x);
        } else {
          // The first reference transition to the opposite colour right
          // of a0 is b1. Initially a0 is just to the left of the row.
          if (!first) while (reference[offset] <= x) offset++;
          const b1 = offset + ((offset ^ isBlack) & 1);
          if (mode >= 8 && mode < 16) { // 0001, pass b1 and b2
            consume(4);
            x = reference[b1 + 1] ?? columns;
          } else {
            let delta;
            if (mode >= 64) { consume(1); delta = 0; }
            else if (mode >= 32) { consume(3); delta = mode >= 48 ? 1 : -1; }
            else if (mode >= 4) { consume(6); delta = mode >= 6 ? 2 : -2; }
            else { check(mode >= 2); consume(7); delta = mode === 3 ? 3 : -3; }
            x = (reference[b1] ?? columns) + delta;
            line.push(x);
          }
        }
      }
      check(x <= columns && (x > start || (first && x === 0 && line.length === 1)));
    }
    const old = reference;
    reference = line;
    line = old;
    line.length = 0;
  }
  return markers === height;
}

// ITU-T T.88 §§7.2 and 7.4. Embedded JBIG2 uses sequential segments.
// A region can cover only a small part of a page, so check the PDF against
// page information and the fax coding against each region's own dimensions.
function segments(bytes, width, height, globals) {
  const input = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const unknown = 0xffffffff;
  let pos = 0, pageHeight = 0, stripeHeight = 0;
  function take(size) {
    const start = pos;
    pos += size;
    check(pos <= bytes.length);
    return start;
  }
  function u32() { return input.getUint32(take(4)); }
  while (pos < bytes.length) {
    const number = u32();
    const flags = bytes[take(1)], type = flags & 63;
    let count = bytes[pos] >>> 5;
    if (count === 7) {
      count = u32() & 0x1fffffff;
      take(Math.ceil((count + 1) / 8));
    } else {
      check(count <= 4);
      take(1);
    }
    take(count * (number <= 256 ? 1 : number <= 65536 ? 2 : 4));
    const page = flags & 64 ? u32() : bytes[take(1)];
    const length = u32(), start = pos;
    let rows;
    if (length === unknown) {
      // Only an immediate generic region can carry its row count at the end.
      check(type === 38);
      take(18);
      const marker = bytes[start + 17] & 1 ? 0 : 0xffac;
      while (pos + 6 <= bytes.length && input.getUint16(pos) !== marker) pos++;
      take(2);
      rows = u32();
    } else take(length);
    const body = bytes.subarray(start, pos);
    if (type === 48) {
      check(!globals && page && !pageHeight && length === 19);
      const pageWidth = input.getUint32(start);
      pageHeight = input.getUint32(start + 4);
      check(pageWidth >= width && pageHeight >= height);
      if (pageHeight === unknown) check(body[17] & 128);
      else dimensions(pageWidth, pageHeight);
    } else if (type === 50) {
      check(length === 4);
      stripeHeight = input.getUint32(start) + 1;
    } else if (type === 49 || type === 51) {
      check(length === 0);
    } else if (type === 36 || type === 38 || type === 39) {
      check(body.length >= 18);
      const w = input.getUint32(start), h = input.getUint32(start + 4);
      const options = body[17];
      rows ??= h;
      check(rows <= h);
      dimensions(w, rows);
      const payload = body.subarray(18, length === unknown ? -4 : undefined);
      if (options & 1) {
        faxRows(payload, w, rows, -1);
      } else {
        // Template-dependent adaptive pixels precede the arithmetic data.
        const adaptive = options & 6 ? 2 : options & 16 ? 24 : 8;
        check(payload.length >= adaptive + 2 && payload.at(-2) === 255 && payload.at(-1) === 172);
      }
    } else if (type === 16) {
      check(body.length >= 7);
      if (body[0] & 1) {
        const w = (input.getUint32(start + 3) + 1) * body[1];
        dimensions(w, body[2]);
        faxRows(body.subarray(7), w, body[2], -1);
      }
    }
  }
  if (!globals) check((pageHeight === unknown ? stripeHeight : pageHeight) >= height);
}

export function validateBilevel(data, width, height, globalData, params) {
  dimensions(width, height);
  if (params) {
    const { Columns, Rows, K, EndOfLine, EncodedByteAlign, EndOfBlock } = params;
    dimensions(Columns, height);
    check(Columns >= width && Number.isSafeInteger(K));
    // With EndOfBlock, Rows is advisory. Always require actual encoded
    // samples for the entire image, including when Rows was omitted.
    check(EndOfBlock || !Rows || Rows >= height);
    const marked = faxRows(data, Columns, height, K, EndOfLine, EncodedByteAlign);
    // Optional EOLs can be present on every row even when the PDF omits
    // EndOfLine. Tell the decoder so byte alignment does not drop rows.
    return marked && !EndOfLine ? { ...params, EndOfLine: true } : params;
  } else {
    if (globalData) segments(globalData, width, height, true);
    segments(data, width, height, false);
  }
}
