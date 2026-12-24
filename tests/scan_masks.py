"""Phase 15.12. Run from site with python -B -X utf8 tests/scan_masks.py."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import zlib

import fitz
from PIL import Image
from playwright.sync_api import expect, sync_playwright

from scan_codecs import ROOT, local_page


# Nine pixels need two bytes *per row*, even though the last seven bits
# are padding. The last useful bit changes independently of the first eight.
ROWS = bytes.fromhex('00 ff ff 00 00 7f')
FAILURE = 'Page 2 could not be rendered completely'


def fixture(kind):
    with fitz.open() as doc:
        first = doc.new_page(width=420, height=300)
        first.insert_text((20, 45), 'Statement page 1', fontsize=26)
        # Guarantee a downloadable saving even with the smaller test pages.
        ref = first.get_contents()[0]
        doc.update_stream(ref, doc.xref_stream(ref) + b'% padding for compression\n'*3000, compress=False)
        page = doc.new_page(width=420, height=300)
        page.insert_text((20, 45), 'Invoice total 12345', fontsize=26)
        content = page.get_contents()[0]
        resources = int(doc.xref_get_key(page.xref, 'Resources')[1].split()[0])

        def stream(fields, data, codec='FlateDecode'):
            obj = doc.get_new_xref()
            doc.update_object(obj, '<<' + fields + '>>')
            doc.update_stream(obj, zlib.compress(data) if codec == 'FlateDecode' else data, compress=False)
            if codec:
                doc.xref_set_key(obj, 'Filter', '/' + codec)
            return f'{obj} 0 R'

        def stencil(data, single=False, invert=False, codec='FlateDecode'):
            size = '/Width 1/Height 1' if single else '/Width 9/Height 3'
            decode = '/Decode[1 0]' if invert else ''
            return stream('/Subtype/Image/ImageMask true' + size + decode, data, codec)

        def inline(data):
            return b'BI /IM true /W 9 /H 3 /D [1 0] /F /Fl ID ' + zlib.compress(data) + b' EI'

        def paint(x, y, width, height, op):
            return f'q 0 g {width} 0 0 {height} {x} {y} cm '.encode() + op + b' Q\n'

        commands = doc.xref_stream(content)
        if kind == 'control':
            # Both values of a single bit, in both decode directions.
            for index in range(4):
                mask = stencil(bytes([128 * (index % 2)]), single=True, invert=index >= 2)
                doc.xref_set_key(resources, f'XObject/M{index}', mask)
                commands += paint(20 + index*100, 180, 60, 50, f'/M{index} Do'.encode())
            doc.xref_set_key(resources, 'XObject/Stripe', stencil(ROWS))
            commands += paint(20, 20, 180, 120, b'/Stripe Do')
            commands += paint(220, 20, 180, 120, inline(ROWS))
            doc.new_page(width=420, height=300)  # A genuinely blank page is valid.
        elif kind == 'inline':
            commands += paint(20, 20, 180, 120, inline(ROWS[:-1]))
        else:
            if kind in ('pixel', 'inverted'):
                obj = stencil(b'', single=True, invert=kind == 'inverted')
            elif kind == 'ascii85':
                obj = stencil(b'~>', codec='ASCII85Decode')
            elif kind == 'lzw':
                obj = stencil(bytes.fromhex('80 40 40'), codec='LZWDecode')
            elif kind in ('explicit', 'soft'):
                gray = '/Subtype/Image/Width 9/Height 3/ColorSpace/DeviceGray/BitsPerComponent 8'
                mask = '/Mask ' + stencil(ROWS[:-1]) if kind == 'explicit' else '/SMask ' + stream(gray, bytes(26))
                obj = stream(gray + mask, bytes(27))
            else:
                assert kind in ('short', 'raw', 'nested')
                obj = stencil(ROWS[:-1], codec=None if kind == 'raw' else 'FlateDecode')
                if kind == 'nested':
                    obj = stream('/Subtype/Form/BBox[0 0 1 1]/Resources<</XObject<</M ' + obj + '>>>>', b'/M Do')
            doc.xref_set_key(resources, 'XObject/Bad', obj)
            commands += paint(20, 20, 180, 120, b'/Bad Do')
        doc.update_stream(content, commands)
        return doc.tobytes()


def pixels(image):
    def check(x, y, black):
        value = image.getpixel((x, y))
        assert (value < 50 if black else value > 205), (x, y, black, value)

    for i, black in enumerate((True, False, False, True)):
        check(50 + 100*i, 95, black)
    for row in range(3):
        for col in range(9):
            black = not (ROWS[2*row + col//8] & (128 >> (col % 8)))
            check(30 + 20*col, 180 + 40*row, black)
            check(230 + 20*col, 180 + 40*row, not black)


def check(browser, hosted, folder, bad):
    p, errors = local_page(browser, hosted)
    p.set_default_timeout(60000)
    p.add_init_script("""const revoke=URL.revokeObjectURL.bind(URL);
        window.revoked=[]; URL.revokeObjectURL=url=>{revoked.push(url); revoke(url)};""")
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    link = p.locator('#download')
    good = fixture('control')

    def visit(slug):
        p.goto(f'https://removepaper.test/{slug}/' if hosted else (ROOT/slug/'index.html').as_uri())

    def load(data):
        p.set_input_files('#files', dict(name='invoice.pdf', mimeType='application/pdf', buffer=data))

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=90000)

    def save():
        with p.expect_download() as event:
            link.click()
        dest = folder/'output'
        event.value.save_as(dest)
        return dest.read_bytes()

    def verify_pdf(data, redacted=False):
        with fitz.open(stream=data, filetype='pdf') as doc:
            assert len(doc) == 3
            pixels(doc[1].get_pixmap(colorspace=fitz.csGRAY).pil_image())
            assert doc[2].get_pixmap(colorspace=fitz.csGRAY).pil_image().getextrema() == (255, 255)
            if redacted:
                assert not doc[1].get_text() and doc[0].get_pixmap().pixel(211, 151) == (0, 0, 0)

    for mode in ('balanced', 'small', 'redact-pdf', 'pdf-ocr'):
        visit('compress-pdf' if mode in ('balanced', 'small') else mode)
        url = None
        for key, data in [('control', good), *bad.items(), ('recovery', good)]:
            load(data)
            expect(p.locator('#desk')).to_be_visible(timeout=20000)
            idle()
            if url:
                assert p.evaluate('url=>revoked.includes(url)', url)
                url = None
            if mode in ('balanced', 'small'):
                p.select_option('#mode', mode)
                idle()
            if mode == 'redact-pdf':
                for action in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                    p.locator('#marks').press(action)
            count = len(downloads)
            for attempt in range(2 if key in bad else 1):
                p.click('#run')
                idle()
                if key in bad:
                    assert FAILURE in p.inner_text('#feedback'), (mode, key, attempt, p.inner_text('#result'))
                    assert not link.get_attribute('href') and not p.inner_text('#result').strip()
                    assert count == len(downloads)
                    if mode == 'pdf-ocr':
                        assert p.locator('#transcript').is_hidden() and not p.input_value('#words')
            if key not in bad:
                url = link.get_attribute('href')
                assert url, (mode, key, p.inner_text('#feedback'))
                if mode == 'pdf-ocr':
                    pages = save().decode('utf8').split('\f')
                    assert len(pages) == 3 and '12345' in pages[1] and not pages[2].strip(), pages
                else:
                    verify_pdf(save(), mode == 'redact-pdf')
        print(hosted, mode, 'mask controls, retries and recovery passed', flush=True)

    visit('compress-pdf')
    load(fixture('short'))
    expect(p.locator('#desk')).to_be_visible()
    idle()
    p.click('#run')  # Keep selectable text preserves drawing commands.
    idle()
    url = link.get_attribute('href')
    assert url, p.inner_text('#feedback')
    p.click('#next')
    idle()
    assert FAILURE in p.inner_text('#feedback') and not link.get_attribute('href')
    assert p.evaluate('url=>revoked.includes(url)', url)

    count = len(downloads)
    for key, data in bad.items():
        visit('pdf-to-images')
        load(data)
        expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable', timeout=20000)
        if key == 'short':
            p.click('#preview-output')
            p.click('dialog button:has-text("Next")')
            expect(p.locator('dialog section')).to_contain_text(FAILURE)
            p.click('dialog button:has-text("Close")')
        for _ in range(2):
            link.click()
            expect(p.locator('#reset')).to_be_enabled(timeout=20000)
            expect(p.locator('#result')).to_contain_text(FAILURE)
            assert count == len(downloads), key
    visit('pdf-to-images')
    load(good)
    p.select_option('#resolution', label='72 dpi')
    with ZipFile(BytesIO(save())) as z:
        pixels(Image.open(BytesIO(z.read('page-002.png'))).convert('L'))
        assert Image.open(BytesIO(z.read('page-003.png'))).convert('L').getextrema() == (255, 255)
    assert not errors, errors
    print(hosted, 'Keep text preview revocation, image retries and ZIP passed', flush=True)
    p.close()


if __name__ == '__main__':
    cases = {name: fixture(name) for name in ('pixel', 'inverted', 'short', 'raw', 'inline', 'nested',
                                             'ascii85', 'lzw', 'explicit', 'soft')}
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, hosted, Path(tmp), cases)
        browser.close()
