"""Reference reader checks for Phase 15.9 and 15.10 fixtures. Requires pdftoppm on PATH."""
from io import BytesIO
from pathlib import Path
import subprocess
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import base64
import pikepdf
import pypdfium2
from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright
from scan_codecs import ROOT, local_page
from scan_retries import second


def readers(data, folder):
    src = folder/'input.pdf'
    src.write_bytes(data)
    subprocess.run(['pdftoppm', '-f', '2', '-l', '2', '-singlefile', '-gray',
                    '-r', '72', str(src), str(folder/'page')], check=True, capture_output=True)
    with pypdfium2.PdfDocument(data) as pdf:
        image = pdf[1].render().to_pil().convert('L')
    return [second(data), image, Image.open(folder/'page.pgm').copy()]


def matches(source, image, key):
    # Compare shapes in each digit cell. An ink-only check passes swapped digits.
    narrow = str(key).startswith(('v1b','v1h')) or (isinstance(key, tuple) and key[0].startswith(('v1b','v1h')))
    for left in ((220,236,252,268,284) if narrow else range(220,309,18)):
        box = (left, 111, left+17, 143)
        a, b = [im.crop(box).point(lambda v: 255 if v < 128 else 0) for im in (source, image)]
        err = ImageChops.difference(a, b).histogram()[255]
        assert err < 115 and b.histogram()[255] > 30, (key, left, err)


def check(browser, hosted, folder, cases):
    p, errors = local_page(browser, hosted)
    p.set_default_timeout(60000)
    link = p.locator('#download')

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=90000)

    def load(slug, data):
        p.goto(f'https://removepaper.test/{slug}/' if hosted else (ROOT/slug/'index.html').as_uri())
        p.set_input_files('#files', dict(name='invoice.pdf', mimeType='application/pdf', buffer=data))
        if slug not in ('pdf-to-images', 'unlock-pdf'):
            expect(p.locator('#desk')).to_be_visible(timeout=20000)
            idle()

    def save():
        with p.expect_download() as capture:
            link.click()
        path = folder/'output'
        capture.value.save_as(path)
        return path.read_bytes()

    def run(mode):
        if mode in ('text', 'balanced', 'small'):
            p.select_option('#mode', mode)
            idle()
        if mode == 'redact-pdf':
            for action in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                p.locator('#marks').press(action)
        p.click('#run')
        idle()

    for key in ('mid_empty_plain', 'mid_empty_flate_compressed8') if 'mid_empty_plain' in cases else ():
        for position in (1, 0, 2):
            with pikepdf.open(BytesIO(cases[key])) as pdf:
                contents = list(pdf.pages[1].Contents)
                contents.insert(position, contents.pop(1))
                pdf.pages[1].Contents = pikepdf.Array(contents)
                plain, locked = BytesIO(), BytesIO()
                pdf.save(plain, compress_streams=False)
                pdf.save(locked, compress_streams=False,
                         encryption=pikepdf.Encryption(owner='test', user='test', R=6))
            data = plain.getvalue()
            original = readers(data, folder)
            assert min(sum(im.crop((10,25,320,80)).histogram()[:128]) for im in original) > 500
            # Padding allows even a tiny two-page document to produce savings.
            load('compress-pdf', data.replace(b'startxref', (b'%padding\n'*900)+b'startxref'))
            run('text')
            assert link.is_visible(), (p.inner_text('#feedback'),p.inner_text('#result'))
            copies = [save()]
            load('unlock-pdf', locked.getvalue())
            p.fill('#password', 'test')
            p.press('#password', 'Enter')
            copies.append(save())
            for copy in copies:
                for src, dst in zip(original, readers(copy, folder)):
                    assert ImageChops.difference(src, dst).getbbox() is None, (key, position)
    if 'mid_empty_plain' in cases:
        print(hosted, 'Keep text and Unlock passed in three readers', flush=True)

    for key, data in cases.items():
        if key.startswith('mid_'):
            continue
        load('pdf-to-images', data)
        p.select_option('#resolution', label='72 dpi')
        if key.startswith(('var_fd','var_zero','v1g')) or '_img_' in key:
            expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable', timeout=15000)
            link.click()
            expect(p.locator('#result')).to_contain_text('Page 2 could not be rendered completely')
            continue
        with ZipFile(BytesIO(save())) as z:
            image = Image.open(BytesIO(z.read('page-002.png'))).convert('L')
        ref = second(data)
        if key.startswith('empty') or '_blank_' in key:
            assert image.getextrema() == (255,255)
        elif 'invoice' in key or 'swapped' in key or (key.startswith('v1') and not key.startswith('v1e')):
            matches(ref, image, key)
        else:
            assert sum(ImageChops.difference(ref,image).histogram()[128:]) < 450, key
        if key.startswith('v1') and (not key.startswith(('v1b','v1c','v1h')) or 'ctrl' in key):
            continue
        if not key.endswith('_photo'):
            continue
        for mode in ('text', 'balanced', 'small', 'redact-pdf', 'pdf-ocr'):
            load(mode if mode in ('redact-pdf','pdf-ocr') else 'compress-pdf', data)
            run(mode)
            assert link.is_visible(), (key,mode,p.inner_text('#feedback'),p.inner_text('#result'))
            if mode == 'text':
                p.click('#next')
                expect(p.locator('#page-info')).to_contain_text('Copy · 2', timeout=20000)
                raw = p.eval_on_selector('#preview', "c => c.toDataURL().split(',')[1]")
                preview = Image.open(BytesIO(base64.b64decode(raw))).convert('L')
                matches(ref, preview.resize(ref.size), (key, 'preview'))
            output = save()
            if mode == 'pdf-ocr':
                transcript = output.decode('utf8').split('\f')[1]
                expected = '98760' if 'swapped' in key else '12341'
                if key.startswith('v1'):
                    expected = '98760' if key.startswith('v1c') else '99760'
                assert expected in transcript, (key, transcript)
            else:
                matches(ref, second(output), (key,mode))
        print(hosted, key, 'all modes passed', flush=True)
    assert not errors, errors
    p.close()


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--aliases', action='store_true')
    name = 'phase1510.zip' if parser.parse_args().aliases else 'phase159.zip'
    with ZipFile(ROOT/'tests/fixtures/scans'/name) as archive:
        cases = {Path(k).stem: archive.read(k) for k in archive.namelist()}
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, hosted, Path(tmp), cases)
        browser.close()

