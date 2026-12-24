"""Round-trip libtiff pixels through the pinned decoder and test shortened fax rows."""
import base64
from io import BytesIO
import json
from pathlib import Path
import random
import subprocess
import sys

from PIL import Image, TiffImagePlugin


SITE = Path(__file__).resolve().parents[1]
WIDTHS = (1, 2, 3, 4, 5, 7, 8, 9, 10, 13, 15, 16, 17, 27, 33, 63, 64, 65, 95, 128,
          192, 255, 256, 270, 352, 511, 640, 696, 704, 832, 960, 1600, 1728, 1792,
          2432, 2560, 2697, 5184, 9660)


def patterns(width, rng):
    for solid in (0, 1):
        yield Image.new('1', (width, 13), solid)
    for pattern in ('alternating', 'sparse', 'diagonal', 'random'):
        image = Image.new('1', (width, 13))
        points = image.load()
        for y in range(image.height):
            bit = y & 1
            for x in range(width):
                if pattern == 'alternating':
                    bit = (x + y) & 1
                elif pattern == 'sparse':
                    bit ^= rng.random() < .009
                elif pattern == 'diagonal':
                    bit = x >= width // 2 - y + 7
                else:
                    bit = rng.getrandbits(1)
                points[x, y] = bit
        yield image


def strips():
    rng = random.Random(2026)
    for width in WIDTHS:
        for image in patterns(width, rng):
            for kind, option in (('group4', 0), ('group3', 0), ('group3', 1), ('group3', 4), ('group3', 5)):
                tags = TiffImagePlugin.ImageFileDirectory_v2()
                if kind == 'group3':
                    tags[292] = option  # Bit 0 selects mixed rows, bit 2 adds fill before the EOL.
                stream = BytesIO()
                image.save(stream, 'TIFF', compression=kind, tiffinfo=tags)
                stream.seek(0)
                with Image.open(stream) as encoded:
                    start, = encoded.tag_v2[273]
                    size, = encoded.tag_v2[279]
                    data = stream.getvalue()[start:start + size]
                # libtiff ends its Group 3 strip with the last row. Group 4
                # has two trailing EOLs. Neither marker is a row of pixels.
                minimum = size
                if kind == 'group4':
                    end = ''.join(f'{byte:08b}' for byte in data).rfind('000000000001' * 2)
                    assert end > 0 and 24 <= size * 8 - end <= 31
                    minimum = (end + 7) // 8
                yield (width, image.height, -1 if kind == 'group4' else option & 1, option >= 4,
                       base64.b64encode(data).decode(), base64.b64encode(image.tobytes()).decode(), minimum)


CHECK = """
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {validateBilevel} from './scripts/pdf-bilevel.mjs';

const source = readFileSync(process.argv[1]).toString('base64');
const codec = await (await import('data:text/javascript;base64,' + source)).default();
const concat = parts => Buffer.concat(parts);
const number = n => { const b = Buffer.alloc(4); b.writeUInt32BE(n); return b; };
const segment = (i, type, data) => concat([number(i), Buffer.of(type, 0, 1), number(data.length), data]);
function jbig2(width, height, data) {
    const size = concat([number(width), number(height)]);
    return concat([segment(1, 48, concat([size, Buffer.alloc(11)])),
                   segment(2, 38, concat([size, Buffer.alloc(9), Buffer.of(1), data])),
                   segment(3, 49, Buffer.alloc(0))]);
}

let decoded = 0, refused = 0, complete = 0;
for (const [w, h, k, padded, coded, pixels, needed] of JSON.parse(readFileSync(0))) {
    const input = Buffer.from(coded, 'base64'), expected = Buffer.from(pixels, 'base64');
    const base = {Columns: w, K: k, EndOfBlock: true, EndOfLine: k >= 0};
    for (const eol of k < 0 ? [false] : [false, true]) {
        for (const align of padded ? [false, true] : [false]) {
            const params = validateBilevel(input, w, h, null, {...base, EndOfLine: eol, EncodedByteAlign: align});
            const ptr = codec._malloc(input.length);
            try {
                codec.writeArrayToMemory(input, ptr);
                codec._ccitt_decode(ptr, input.length, w, h, k, +params.EndOfLine, +align, 1, w, h);
                const out = Buffer.from(codec.imageData);
                assert.equal(out.length, expected.length);
                // Ignore unused low bits in the last byte of each row.
                const stride = Math.ceil(w / 8), last = (w % 8) ? 255 << (8 - w % 8) : 255;
                for (let i = 0; i < out.length; i++) {
                    const mask = i % stride === stride - 1 ? last : 255;
                    assert.equal(out[i] & mask, expected[i] & mask, 'decoded byte ' + i + ' at width ' + w);
                }
                decoded++;
            } finally {
                codec._free(ptr);
            }
        }
    }
    const cuts = new Set([0, 1, needed - 2, needed - 1, needed, needed + 1, input.length]);
    for (let n = needed - 1; n >= 0; n -= Math.max(1, Math.floor(needed / 15))) cuts.add(n);
    for (const n of cuts) {
        if (n < 0 || n > input.length) continue;
        const bytes = input.subarray(0, n);
        const test = (payload, params) => {
            if (n < needed) {
                assert.throws(() => validateBilevel(payload, w, h, null, params), /bilevel image/);
                refused++;
            } else {
                validateBilevel(payload, w, h, null, params);
                complete++;
            }
        };
        test(bytes, base);
        if (k < 0) test(jbig2(w, h, bytes));
        if (padded) test(bytes, {...base, EncodedByteAlign: true, EndOfLine: false});
    }
}
assert.equal(decoded, 3042);
console.log(decoded, 'pixel comparisons,', refused, 'short inputs refused,', complete, 'complete inputs accepted');
"""


if __name__ == '__main__':
    deps = Path(sys.argv[1]).resolve() if len(sys.argv) > 1 else SITE.parent / 'rp-pdf-deps'
    decoder = deps / 'node_modules/pdfjs-dist/wasm/jbig2_nowasm_fallback.js'
    subprocess.run(['node', '--input-type=module', '-e', CHECK, str(decoder)], cwd=SITE,
                   input=json.dumps(list(strips())).encode(), check=True)
