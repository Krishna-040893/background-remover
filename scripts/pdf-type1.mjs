// Inlined in the pinned browser worker by vendor-pdf.cjs.
// PDF.js recovers what it can from a damaged Type 1 program, which can erase
// or change a digit. Read the whole program strictly before it is converted.
const fail = reason => { throw Error('Invalid Type 1 font program: ' + reason); };
const isSpace = c => c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 0;
const isHex = c => c >= 48 && c <= 57 || c >= 65 && c <= 70 || c >= 97 && c <= 102;
const isMark = c => [40, 41, 47, 60, 62, 91, 93, 123, 125].includes(c);

function decrypt(bytes, key, skip) {
  const out = new Uint8Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    out[i] = bytes[i] ^ key >> 8;
    key = (bytes[i] + key) * 52845 + 22719 & 65535;
  }
  return out.subarray(skip);
}

// PFB segments carry their own lengths. Join them before looking for eexec.
function unwrap(bytes) {
  if (bytes[0] !== 128) return bytes;
  const parts = [];
  for (let i = 0; bytes[i] === 128 && bytes[i + 1] !== 3;) {
    const size = bytes[i + 2] + bytes[i + 3] * 256 + bytes[i + 4] * 65536 + bytes[i + 5] * 16777216;
    if (![1, 2].includes(bytes[i + 1]) || !(size >= 0) || i + 6 + size > bytes.length) fail('segment');
    parts.push(...bytes.subarray(i + 6, i + 6 + size));
    i += 6 + size;
  }
  return Uint8Array.from(parts);
}

function reader(bytes) {
  let pos = 0;
  return {
    token() {
      while (pos < bytes.length) {
        if (isSpace(bytes[pos])) pos++;
        else if (bytes[pos] === 37) while (pos < bytes.length && bytes[pos] !== 10 && bytes[pos] !== 13) pos++;
        else break;
      }
      if (pos >= bytes.length) return null;
      const start = pos++;
      if (!isMark(bytes[start])) while (pos < bytes.length && !isSpace(bytes[pos]) && !isMark(bytes[pos]) && bytes[pos] !== 37) pos++;
      return String.fromCharCode(...bytes.subarray(start, pos));
    },
    integer(what) {
      const word = this.token();
      if (!/^\d{1,6}$/.test(word)) fail(what);
      return Number(word);
    },
    // An encoded string follows its length, a reader procedure and one space.
    binary(size) {
      const word = this.token();
      if (!word || isMark(word.charCodeAt(0)) || bytes[pos] !== 32 || pos + 1 + size > bytes.length) fail('string');
      pos += 1 + size;
      return bytes.subarray(pos - size, pos);
    },
    peek() { const at = pos, word = this.token(); pos = at; return word; }
  };
}

// The matrix scales every outline. A damaged one can shrink the text to
// nothing or stretch it, while other readers fall back to the usual scale.
function checkMatrix(header) {
  const text = Array.from(header, c => String.fromCharCode(c)).join('');
  const at = text.indexOf('/FontMatrix');
  if (at < 0) fail('missing matrix');
  const values = /^\s*[[{]([^\]}]*)[\]}]/.exec(text.slice(at + 11))?.[1].trim().split(/\s+/) || [];
  if (values.length !== 6 || !values.every(v => /^[-+]?(?:\d+\.?\d*|\.\d+)(?:E[-+]?\d+)?$/i.test(v))) fail('matrix');
  const [a, b, c, d, e, f] = values.map(Number);
  if (!(a >= 0.0004 && a <= 0.0025 && d >= 0.0004 && d <= 0.0025 && a / d > 0.55 && a / d < 1.6) ||
      Math.abs(b) > a / 2 || Math.abs(c) > a / 2 || Math.abs(e) > 1 || Math.abs(f) > 1) fail('matrix');
}

function checkEncoding(header) {
  const text = Array.from(header, c => String.fromCharCode(c)).join('');
  const at = text.search(/\/Encoding\b/);
  if (at < 0) fail('encoding');
  const words = reader(header.subarray(at + 9));
  if (words.peek() === 'StandardEncoding') return;
  words.integer('encoding size');
  if (words.token() !== 'array') fail('encoding');
  let word;
  while ((word = words.token()) !== 'dup' && word !== 'def' && word !== 'readonly') if (word === null) fail('encoding');
  while (word === 'dup') {
    if (words.integer('character code') > 255 || words.token() !== '/' || !words.token() || words.token() !== 'put') fail('encoding entry');
    word = words.token();
  }
  if (word === 'readonly') word = words.token();
  if (word !== 'def') fail('encoding end');
}

// Follow the drawing exactly as an interpreter would. Each command must use
// precisely the operands it defines and the program must finish deliberately.
function checkGlyph(program, subrs) {
  // Command 15 is obsolete. Older Adobe fonts still use it and readers ignore it.
  const counts = {1: 2, 3: 2, 4: 1, 5: 2, 6: 1, 7: 1, 8: 6, 9: 0, 15: 2, 21: 2, 22: 1, 30: 4, 31: 4,
    '12,0': 0, '12,1': 6, '12,2': 6, '12,33': 2};
  let stack = [], returned = [], flex = -1, started = false, ended = false, accents = null, steps = 0;
  function run(code, depth) {
    if (depth > 10) fail('subroutine depth');
    for (let i = 0; i < code.length;) {
      if (++steps > 200000) fail('program length');
      const b = code[i++];
      if (b >= 32) {
        const extra = b < 247 ? 0 : b < 255 ? 1 : 4;
        if (i + extra > code.length) fail('operand');
        stack.push(b < 247 ? b - 139 : b < 251 ? (b - 247) * 256 + code[i] + 108 : b < 255 ? -(b - 251) * 256 - code[i] - 108 :
          code[i] << 24 | code[i + 1] << 16 | code[i + 2] << 8 | code[i + 3]);
        i += extra;
        if (stack.length > 24) fail('operand count');
        continue;
      }
      if (b === 12 && i >= code.length) fail('command');
      const op = b === 12 ? '12,' + code[i++] : b;
      if (op === 11) {
        if (!depth || i !== code.length) fail('return');
        return;
      }
      if (op === 10) {
        const index = stack.pop();
        if (!subrs.get(index)?.length) fail('subroutine');
        run(subrs.get(index), depth + 1);
        if (ended) {
          if (i !== code.length) fail('trailing commands');
          return;
        }
        continue;
      }
      if (op === '12,12') {
        const divisor = stack.pop(), value = stack.pop();
        if (value === undefined || !divisor) fail('division');
        stack.push(value / divisor);
        continue;
      }
      if (op === '12,17') {
        if (!returned.length) fail('pop');
        stack.push(returned.pop());
        continue;
      }
      if (op === '12,16') {
        const index = stack.pop(), size = stack.pop();
        if (!Number.isInteger(size) || size < 0 || size > stack.length) fail('procedure');
        const values = size ? stack.splice(-size) : [];
        if (index === 0) {
          if (flex !== 7 || size !== 3 || stack.length) fail('flex');
          flex = -1;
          returned = [values[2], values[1]];
        } else if (index === 1) {
          if (flex >= 0 || size || stack.length) fail('flex');
          flex = 0;
        } else if (index === 2) {
          if (flex < 1 || size || stack.length) fail('flex');
        } else if (index === 3) {
          if (size !== 1) fail('hint replacement');
          returned = values;
        } else fail('unknown procedure');
        continue;
      }
      // PDF.js writes integers as 16 bits.
      if (stack.some(v => !(Math.abs(v) <= 32767))) fail('coordinate');
      if (op === 13 || op === '12,7') {
        if (started || stack.length !== (op === 13 ? 2 : 4)) fail('width');
        started = true;
      } else if (!started) fail('missing width');
      else if (op === 14 || op === '12,6') {
        // A shared ending may carry a return that is never reached.
        const last = depth && code[i] === 11 ? i + 1 : i;
        if (stack.length !== (op === 14 ? 0 : 5) || flex >= 0 || last !== code.length) fail('ending');
        if (op !== 14) accents = stack.slice(3);
        ended = true;
        return;
      } else {
        if (stack.length !== counts[op]) fail('command ' + op);
        if (flex >= 0) {
          if (![4, 21, 22].includes(op)) fail('flex');
          flex++;
        }
      }
      stack = [];
    }
    // A program must return or end explicitly. Falling off is a truncation.
    fail('unfinished program');
  }
  run(program, 0);
  if (!ended) fail('unfinished program');
  return accents;
}

export function validateType1(source, standardEncoding) {
  const bytes = unwrap(source);
  let start = -1;
  for (let i = 0; i + 6 < bytes.length && start < 0; i++) {
    if (bytes[i] === 101 && bytes[i + 1] === 101 && bytes[i + 2] === 120 && bytes[i + 3] === 101 && bytes[i + 4] === 99 &&
        isSpace(bytes[i + 5])) start = i + 6;
  }
  if (start < 0) fail('missing encrypted section');
  checkEncoding(bytes.subarray(0, start));
  checkMatrix(bytes.subarray(0, start));
  while (isSpace(bytes[start])) start++;
  let encrypted = bytes.subarray(start);
  if (encrypted.length > 8 && encrypted.subarray(0, 8).every(isHex)) {
    const digits = encrypted.filter(isHex);
    encrypted = new Uint8Array(digits.length >> 1);
    for (let i = 0; i < encrypted.length; i++) encrypted[i] = parseInt(String.fromCharCode(digits[2 * i], digits[2 * i + 1]), 16);
  }
  const words = reader(decrypt(encrypted, 55665, 4));
  const subrs = new Map(), glyphs = new Map();
  let lenIV = 4, word, sections = 0;
  const string = size => {
    const data = words.binary(size);
    return lenIV < 0 ? data : decrypt(data, 4330, lenIV);
  };
  while (!glyphs.size && (word = words.token()) !== null) {
    if (word !== '/') continue;
    word = words.token();
    if (word === 'lenIV') lenIV = Number(words.token());
    else if (word === 'Subrs') {
      if (sections++ || !(lenIV >= -1 && lenIV <= 16)) fail('subroutines');
      if (words.peek() === '[') continue;
      const total = words.integer('subroutine count');
      if (words.token() !== 'array') fail('subroutines');
      while (words.peek() === 'dup') {
        words.token();
        const index = words.integer('subroutine number');
        if (index >= total || subrs.has(index)) fail('subroutine number');
        subrs.set(index, string(words.integer('subroutine length')));
        if (words.token() === 'noaccess' && words.token() !== 'put') fail('subroutine end');
      }
    } else if (word === 'CharStrings') {
      const total = words.integer('character count');
      if (words.token() !== 'dict' || words.token() !== 'dup' || words.token() !== 'begin') fail('characters');
      while ((word = words.token()) !== 'end') {
        const name = word === '/' && words.token();
        if (!name || !/^[!-~]+$/.test(name) || glyphs.has(name)) fail('character name');
        glyphs.set(name, string(words.integer('character length')));
        if (words.token() === 'noaccess' && words.token() !== 'def') fail('character end');
      }
      if (!glyphs.size || glyphs.size > total) fail('character count');
    }
  }
  if (!glyphs.size) fail('missing characters');
  for (const program of glyphs.values()) {
    const accents = checkGlyph(program, subrs);
    if (accents?.some(code => !glyphs.has(standardEncoding[code]))) fail('accent');
  }
  return [...glyphs.keys()];
}

// List the characters this font cannot draw. Readers show nothing for them,
// so only a space may be missing without hiding part of the document.
export function missingType1(font, mapping, baseEncoding) {
  const blank = /^(?:space|nbspace|nonbreakingspace|uni0020|uni00A0|figurespace|\.notdef)?$/;
  return code => {
    if (mapping[code]) return false;
    const name = font.differences?.[code] ?? baseEncoding?.[code];
    return name ? !blank.test(name) : ![9, 10, 13, 32, 160].includes(code);
  };
}
