"""Keep selectable text must not change incomplete images. Same dependencies as scan_mapping."""
import base64
from io import BytesIO
from multiprocessing import Pool
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile
import zlib

import pikepdf
from PIL import ImageChops
from pikepdf import Array, Dictionary, Name
from playwright.sync_api import expect, sync_playwright
from scan_codecs import ROOT, local_page
from scan_mapping import readers

FAILURE = 'Page 2 could not be rendered completely'
ROWS = b'\xff\x00' * 650  # 100 by 100 stencil, 13 bytes a row


def stencil(pdf):
    return next(o for o in pdf.objects if isinstance(o, pikepdf.Stream) and '/ImageMask' in o)


def build(base, data, filters=None, parms=None, indirect=False, **changes):
    with pikepdf.open(BytesIO(base)) as pdf:
        image = stencil(pdf)
        if 'ColorSpace' in changes:
            del image['/ImageMask']
        image.write(data, filter=filters, decode_parms=parms)
        for key, value in changes.items():
            image['/' + key] = value
        if indirect:
            image.Filter = pdf.make_indirect(Array([pdf.make_indirect(f) for f in filters]))
        out = BytesIO()
        pdf.save(out, compress_streams=False, stream_decode_level=pikepdf.StreamDecodeLevel.none)
    return out.getvalue()


def cases():
    with ZipFile(ROOT/'tests/fixtures/scans/phase1513.zip') as z:
        saved = {Path(k).stem: z.read(k) for k in z.namelist()}
    base = saved['a85_trunc_over_amount_p2']
    a85, ahx, flate = Name.ASCII85Decode, Name.ASCIIHexDecode, Name.FlateDecode
    png = Dictionary(Predictor=15, Columns=100, BitsPerComponent=1)
    rows = b''.join(b'\0' + ROWS[i:i+13] for i in range(0, 1300, 13))
    deep = dict(ColorSpace=Name.DeviceCMYK, BitsPerComponent=16)
    # name: (file, source stream must survive, preview of page 2 must fail)
    out = {key: (data, True, True) for key, data in saved.items()}
    out |= {
        'a85_abbreviated': (build(base, b'!!', Name.A85), True, True),
        'ahx_abbreviated': (build(base, b'0', Name.AHx), True, True),
        'ahx_a85_indirect': (build(base, b'!!'.hex().encode() + b'>', [ahx, a85], indirect=True), True, True),
        'raw_short_mask': (build(base, b'\0' * 520), True, True),
        'raw_short_image': (build(base, b'\0' * 32400, **deep), True, None),
        'png_partial_row': (build(base, zlib.compress(b'\0' + b'\xff' * 6), flate, png, Height=1), True, None),
        'tiff_16bit': (build(base, zlib.compress(b'\xff' * 80000), flate,
                             Dictionary(Predictor=2, Colors=4, Columns=100, BitsPerComponent=16), **deep), True, None),
        'v_a85': (build(base, base64.a85encode(ROWS) + b'~>', a85), True, False),
        'v_ahx': (build(base, ROWS.hex().encode() + b'>', ahx), True, False),
        'v_a85_flate': (build(base, base64.a85encode(zlib.compress(ROWS)) + b'~>', [a85, flate]), True, False),
        # Complete images keep the normal compression path and its savings.
        'v_raw_mask': (build(base, ROWS), False, False),
        'v_raw_image': (build(base, bytes(range(200)) * 400, **deep), False, False),
        'v_png': (build(base, zlib.compress(rows), flate, png), False, False),
    }
    return out


def image_bytes(data):
    with pikepdf.open(BytesIO(data)) as pdf:
        image = pdf.pages[1].Resources.XObject.Im0
        return image.read_raw_bytes(), str(image.get('/Filter'))


def check(hosted):
    files = cases()
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        folder = Path(tmp)
        browser = pw.chromium.launch(channel='msedge')
        p, errors = local_page(browser, hosted)
        p.set_default_timeout(60000)
        p.add_init_script("""const revoke = URL.revokeObjectURL.bind(URL);
            window.revoked=[]; URL.revokeObjectURL=url=>{revoked.push(url); revoke(url)};""")
        p.goto('https://removepaper.test/compress-pdf/' if hosted else (ROOT/'compress-pdf/index.html').as_uri())
        link = p.locator('#download')

        def idle():
            p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=90000)

        previous = None
        # The page stays open, so each file also checks recovery from the last.
        for key, (data, preserved, fails) in files.items():
            p.set_input_files('#files', dict(name=key + '.pdf', mimeType='application/pdf', buffer=data))
            expect(p.locator('#name')).to_contain_text(key)
            expect(p.locator('#run')).to_be_enabled()
            idle()
            assert not link.get_attribute('href')
            if previous:
                assert p.evaluate('url=>revoked.includes(url)', previous), key
            p.select_option('#mode', 'text')
            idle()
            p.click('#run')
            idle()
            url = previous = link.get_attribute('href')
            assert url, (key, p.inner_text('#feedback'), p.inner_text('#result'))
            with p.expect_download() as event:
                link.click()
            event.value.save_as(folder/'copy')
            copy = (folder/'copy').read_bytes()
            assert len(copy) < len(data)
            # An unprotected 480 kB photo shows whether normal compression ran.
            assert (len(copy) < len(data) * .9) != preserved, (key, len(data), len(copy))
            if preserved:
                assert image_bytes(copy) == image_bytes(data), key
            for reader, a, b in zip(('MuPDF', 'PDFium', 'Poppler'), readers(data, folder), readers(copy, folder)):
                assert a.size == b.size and ImageChops.difference(a, b).getbbox() is None, (key, reader)
            p.click('#next')
            idle()
            failed = FAILURE in p.inner_text('#feedback')
            assert fails is None or failed == fails, (key, p.inner_text('#feedback'))
            if failed:
                assert not link.get_attribute('href') and p.evaluate('url=>revoked.includes(url)', url), key
            else:
                assert link.get_attribute('href') == url
            print('https' if hosted else 'disk', key, 'preview refused' if failed else 'preview shown', flush=True)
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    with Pool(2) as pool:
        pool.map(check, (False, True))
    print('Source streams, three readers, previews and recovery passed on both origins')
