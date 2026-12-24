"""Phase 15.12 review invoices. Run with the same dependencies as scan_mapping."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import fitz
from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright
from scan_codecs import ROOT, local_page
from scan_mapping import readers
from scan_retries import second

FAILURE = 'Page 2 could not be rendered completely'
CONTROLS = ('v_intact', 'v2_ccitt_mask_dir_digits', 'v2_jbig2_mask_inv_digits',
            'c3_ccitt_full_dir', 'c3_jbig2_full_inv')


def check_amount(key, source, rendered):
    # A surviving heading won't catch an amount obscured near the bottom.
    # Compare each digit with the same reader's rendering of the original.
    assert source.size == rendered.size
    if key == 'v_intact':
        x, y, size = 209.65, 196, 32
    else:
        x, y, size = 215.64, (610 if key.startswith('c3') else 720), 40
    for digit in range(5):
        left = x + digit * .556 * size
        def ink(image, dx=0, dy=0):
            box = (left + dx, y - .8*size + dy, left + .556*size + dx, y + 2 + dy)
            return image.crop(box).point(lambda v: 255 if v < 128 else 0)

        # Vector and raster baselines differ slightly between readers.
        # Compare shape overlap allowing up to two pixels of displacement.
        ref = ink(source)
        expected = ref.histogram()[255]
        assert expected > 40

        def overlap(actual):
            different = ImageChops.difference(ref, actual).histogram()[255]
            return 1 - different / (expected + actual.histogram()[255])

        match = max(overlap(ink(rendered, i, j)) for i in range(-2, 3) for j in range(-2, 3))
        assert match >= .75, (key, digit, match)


def lzw_image(data):
    with fitz.open(stream=data, filetype='pdf') as doc:
        ref = doc[1].get_images()[0][0]
        return doc.xref_get_key(ref, 'Filter'), doc.xref_stream_raw(ref)


def check(browser, hosted, folder, cases):
    p, errors = local_page(browser, hosted)
    p.set_default_timeout(60000)
    p.add_init_script("""const revoke = URL.revokeObjectURL.bind(URL);
        window.revoked=[]; URL.revokeObjectURL=url=>{revoked.push(url); revoke(url)};""")
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    link = p.locator('#download')
    bad = sorted(key for key in cases if key.startswith('b'))
    assert len(bad) == 21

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

    def verify(key, mode):
        assert link.get_attribute('href'), (key, mode, p.inner_text('#feedback'), p.inner_text('#result'))
        output = save()
        if mode == 'pdf-ocr':
            pages = output.decode('utf8').split('\f')
            assert ('12345' if key == 'v_intact' else '98765') in pages[1], (key, pages)
            return
        with fitz.open(stream=output, filetype='pdf') as pdf:
            assert len(pdf) == (2 if key == 'v_intact' else 3)
            if mode == 'redact-pdf':
                im = pdf[0].get_pixmap()
                assert im.pixel(im.width//2+1, im.height//2+1) == (0, 0, 0)
                assert not pdf[1].get_text()
        for src, dst in zip(readers(cases[key], folder), readers(output, folder)):
            check_amount(key, src, dst)

    for mode in ('balanced', 'small', 'redact-pdf', 'pdf-ocr'):
        compress = mode in ('balanced', 'small')
        visit('compress-pdf' if compress else mode)
        url = None
        for key in (CONTROLS[0], *bad, *CONTROLS[1:]):
            load(cases[key])
            expect(p.locator('#desk')).to_be_visible(timeout=20000)
            idle()
            if url:
                assert p.evaluate('url=>revoked.includes(url)', url)
                url = None
            if compress:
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
                verify(key, mode)
                url = link.get_attribute('href')
        print(hosted, mode, 'bad images, retries and recovered invoice amounts passed', flush=True)

    # Structural compression is available before the page 2 preview. Check
    # the actual download at that point, then ensure a failed preview revokes it.
    visit('compress-pdf')
    for key in ('lzw_stencil', 'b_early_end', 'b2_jbig2_mask_inv_hover_digits'):
        load(cases[key])
        expect(p.locator('#desk')).to_be_visible()
        idle()
        p.click('#run')
        idle()
        url = link.get_attribute('href')
        assert url, (key, p.inner_text('#feedback'), p.inner_text('#result'))
        copy = save()
        if key == 'lzw_stencil':
            assert lzw_image(cases[key]) == lzw_image(copy) == (('name', '/LZWDecode'), bytes.fromhex('800100'))
            for a, b in zip(readers(cases[key], folder), readers(copy, folder)):
                assert ImageChops.difference(a, b).getbbox() is None
        p.click('#next')
        idle()
        assert FAILURE in p.inner_text('#feedback') and not link.get_attribute('href')
        assert p.evaluate('url=>revoked.includes(url)', url)
    print(hosted, 'LZW bytes, three readers and failed-preview revocation passed', flush=True)

    count = len(downloads)
    for key in bad:
        visit('pdf-to-images')
        load(cases[key])
        expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable', timeout=20000)
        for _ in range(2):
            link.click()
            expect(p.locator('#reset')).to_be_enabled(timeout=20000)
            expect(p.locator('#result')).to_contain_text(FAILURE)
            assert count == len(downloads), key
    for key in sorted(k for k in cases if k.startswith(('v', 'c'))):
        visit('pdf-to-images')
        load(cases[key])
        p.select_option('#resolution', label='72 dpi')
        with ZipFile(BytesIO(save())) as z:
            image = Image.open(BytesIO(z.read('page-002.png'))).convert('L')
        source = second(cases[key])
        if key in CONTROLS:
            check_amount(key, source, image)
        if key != 'v_intact':
            # Includes ordinary images, inverted stencils, Group 3, omitted
            # Rows, BlackIs1, a cropped page and a separate explicit mask.
            delta = ImageChops.difference(source, image).crop((40, 100, 520, 650))
            assert sum(delta.histogram()[128:]) < 4500, (key, sum(delta.histogram()[128:]))
    assert not errors, errors
    print(hosted, 'image export retries and 19 controls passed', flush=True)
    p.close()


if __name__ == '__main__':
    with ZipFile(ROOT/'tests/fixtures/scans/phase1512.zip') as z:
        fixtures = {Path(k).stem: z.read(k) for k in z.namelist()}
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        for origin in (False, True):
            check(browser, origin, Path(tmp), fixtures)
        browser.close()
