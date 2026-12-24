"""Compare all pixels of a 13 by 7 image with and without OffscreenCanvas."""
import base64
from itertools import product
import struct
import zlib

import fitz
from playwright.sync_api import sync_playwright

from scan_codecs import ROOT, local_page


# Three libtiff encodings of the same diagonal four-pixel stripe. Group 3
# includes fill before each EOL. The final row uses bits in the second byte.
GROUP3 = bytes.fromhex('0001357400011dcc000177e00187c001b78001c76001e700')
MIXED = bytes.fromhex('00019aba0001370001bbf001370001dbc001370001f380')
GROUP4 = bytes.fromhex('26aeddbb76eddb80080080')


def jbig2(fax):
    def segment(number, kind, body):
        return struct.pack('>IBBBI', number, kind, 0, 1, len(body)) + body

    size = struct.pack('>II', 13, 7)
    # Even the shortened stream has correct segment lengths. Only reading
    # the MMR row codes can detect the missing samples in its generic region.
    return (segment(1, 48, size + bytes(11)) +
            segment(2, 38, size + bytes(9) + b'\x01' + fax) +
            segment(3, 49, b''))


def invoice(codec, location, invert, wrap, short):
    fax, k = {'g3': (GROUP3, 0), 'mixed': (MIXED, 1), 'g4': (GROUP4, -1),
              'jbig2': (GROUP4, None)}[codec.split('-')[0]]
    if short:
        fax = fax[:len(fax) // 2]
    if k is None:
        data, filters, params = jbig2(fax), '/JBIG2Decode', '<<>>'
    else:
        data, filters = fax, '/CCITTFaxDecode'
        align = '/EncodedByteAlign true' if k >= 0 else ''
        eol = '/EndOfLine true' if codec.endswith('-eol') else ''
        params = f'<</K {k}/Columns 13/Rows 7{align}{eol}>>'
    if wrap:
        data = zlib.compress(data)
        filters, params = f'[/FlateDecode {filters}]', f'[null {params}]'
    fields = '/ColorSpace/DeviceGray/BitsPerComponent 1' if location == 'gray' else '/ImageMask true'
    if invert:
        fields += '/Decode[1 0]'

    with fitz.open() as doc:
        page = doc.new_page(width=420, height=300)
        page.insert_text((30, 35), 'Control 54321', fontsize=22)
        ref = page.get_contents()[0]

        def stream(attrs, payload, filtered=False):
            obj = doc.get_new_xref()
            doc.update_object(obj, '<<' + attrs + '>>')
            doc.update_stream(obj, payload, compress=False)
            if filtered:
                doc.xref_set_key(obj, 'Filter', filters)
                doc.xref_set_key(obj, 'DecodeParms', params)
            return f'{obj} 0 R'

        if location == 'inline':
            fields = fields.replace('/ImageMask', '/IM').replace('/Decode', '/D')
            op = f'BI /W 13 /H 7 {fields} /F {filters} /DP {params} ID '.encode() + data + b' EI'
        else:
            obj = stream('/Subtype/Image/Width 13/Height 7' + fields, data, True)
            if location == 'explicit':
                obj = stream('/Subtype/Image/Width 13/Height 7/ColorSpace/DeviceGray'
                             '/BitsPerComponent 8/Mask ' + obj, bytes(13 * 7))
            elif location == 'form':
                obj = stream('/Subtype/Form/BBox[0 0 1 1]/Resources<</XObject<</M ' + obj + '>>>>', b'/M Do')
            resources = int(doc.xref_get_key(page.xref, 'Resources')[1].split()[0])
            doc.xref_set_key(resources, 'XObject/Shape', obj)
            op = b'/Shape Do'
        doc.update_stream(ref, doc.xref_stream(ref) + b'q 0 g 260 0 0 140 20 40 cm ' + op + b' Q\n')
        return doc.tobytes()


RENDER = """async ([bytes, offscreen]) => {
    const task = pdfjsLib.getDocument({
        worker: window.testWorker, data: Uint8Array.from(atob(bytes), c=>c.charCodeAt(0)),
        useWasm: false, useWorkerFetch: false, stopAtErrors: true,
        isEvalSupported: false, isOffscreenCanvasSupported: offscreen
    });
    const doc = await task.promise, page = await doc.getPage(1);
    const results = [];
    for (let repeat = 0; repeat < 2; repeat++) {
        const canvas = document.createElement('canvas');
        canvas.width = 420;
        canvas.height = 300;
        const ctx = canvas.getContext('2d');
        try {
            await page.render({canvasContext: ctx, viewport: page.getViewport({scale: 1})}).promise;
            const pixels = ctx.getImageData(0, 0, 420, 300).data;
            let bits = '';
            for (let y = 0; y < 7; y++) for (let x = 0; x < 13; x++) {
                bits += pixels[4 * ((130 + y * 20) * 420 + 30 + x * 20)] < 128 ? '1' : '0';
            }
            results.push(bits);
        } catch (e) {
            results.push('refused');
        } finally {
            page.cleanup();
            canvas.width = canvas.height = 0;
        }
    }
    await task.destroy();
    return results;
}"""


def check(browser, hosted, cases):
    p, errors = local_page(browser, hosted)
    p.goto('https://removepaper.test/compress-pdf/' if hosted else (ROOT/'compress-pdf/index.html').as_uri())
    if not hosted:
        p.add_script_tag(url='../assets/pdf/pdf.worker.min.js')
    p.evaluate("""() => {
        pdfjsLib.GlobalWorkerOptions.workerSrc = new URL('../assets/pdf/pdf.worker.min.js', document.baseURI).href;
        window.testWorker = new pdfjsLib.PDFWorker();
    }""")
    for offscreen in (False, True):
        for key, data in cases.items():
            _, _, invert, _, short = key
            expected = 'refused' if short else ''.join(
                '1' if (y <= x < y + 4) ^ invert else '0' for y in range(7) for x in range(13))
            result = p.evaluate(RENDER, [data, offscreen])
            assert result == [expected, expected], (hosted, offscreen, key, expected, result)
        print(hosted, 'OffscreenCanvas', offscreen, len(cases), 'images and retries passed', flush=True)
    assert not errors, errors
    p.close()


if __name__ == '__main__':
    keys = product(('g3', 'g3-eol', 'mixed', 'mixed-eol', 'g4', 'jbig2'),
                   ('mask', 'gray', 'form', 'explicit', 'inline'), (False, True), (False, True), (False, True))
    fixtures = {k: base64.b64encode(invoice(*k)).decode() for k in keys}
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge')
        for origin in (False, True):
            check(browser, origin, fixtures)
        browser.close()
