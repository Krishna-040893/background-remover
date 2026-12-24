"""Phase 15.6 and 15.7 review samples, rendered locally and through the browser worker."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import fitz
from PIL import Image
from playwright.sync_api import expect, sync_playwright

from scan_codecs import ROOT, local_page


def digits(image, neon=False):
    # Require ink in each individual digit, away from the reference line.
    x, y, step, height = (25, 168, 21.6, 42) if neon else (202, 34, 17.8, 36)
    for i in range(5):
        box = (round(x+i*step)+2, y, round(x+(i+1)*step)-2, y+height)
        assert image.crop(box).getextrema()[0] < 120, box


def check(browser, hosted, folder, files, expanded=False):
    p, errors = local_page(browser, hosted)
    p.set_default_timeout(60000)
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    link = p.locator('#download')
    failure = 'Page 2 could not be rendered completely'
    valid = 'cff-valid-big'
    first = 'cff-three-zeroarg-first'
    other = 'p156_cff_valid_p2_control'
    controls = {valid, other}
    if expanded:
        valid = 'cff_valid'
        first = None
        controls = {valid, 'tt_valid', 'blank_flate_empty', 's_content2_ok', 's_type3_ok',
                    'ctrl_unused_broken_t3', 'flate_len0_page_s2', 'new_flate_len0_form'}
    broken = sorted(files.keys() - controls - {first})
    assert len(broken) == (32 if expanded else 11)

    def visit(slug):
        p.goto(f'https://removepaper.test/{slug}/' if hosted else (ROOT/slug/'index.html').as_uri())

    def load(key):
        p.set_input_files('#files', dict(name='scan.pdf', mimeType='application/pdf', buffer=files[key]))

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=90000)

    def save(name):
        with p.expect_download() as event:
            link.click()
        path = folder/name
        event.value.save_as(path)
        return path

    for slug in ('compress-pdf', 'redact-pdf', 'pdf-ocr'):
        visit(slug)
        if first:
            load(first)
            expect(p.locator('#feedback.error')).to_contain_text('Page 1 could not be rendered completely')
            assert not link.get_attribute('href')
            visit(slug)
        for mode in (('balanced', 'small') if slug == 'compress-pdf' else (slug,)):
            for key in [valid, *broken]:
                load(key)
                expect(p.locator('#desk')).to_be_visible()
                idle()
                if slug == 'compress-pdf':
                    p.select_option('#mode', mode)
                    idle()
                if slug == 'redact-pdf':
                    for action in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                        p.locator('#marks').press(action)
                for _ in range(2 if key in ('cff-three-zeroarg', 'f2_flate_corrupt_content_stream', 'new_otf_composite_zeroarg_digit5', 's_type3_flate_trunc60') else 1):
                    p.click('#run')
                    idle()
                    if key != valid:
                        message = p.inner_text('#feedback')
                        assert failure in message and 'Type 1' not in message, (key, mode, message)
                        assert not link.get_attribute('href') and not p.inner_text('#result').strip()
                        if slug == 'pdf-ocr':
                            expect(p.locator('#transcript')).to_be_hidden()
                if key == valid:
                    if slug == 'pdf-ocr':
                        page = save('control.txt').read_text(encoding='utf8').split('\f')[1]
                        assert 'Invoice total 12345' in page, page
                    else:
                        with fitz.open(save(mode+'.pdf')) as doc:
                            digits(doc[1].get_pixmap(colorspace=fitz.csGRAY).pil_image())
                p.click('#reset')
            print(hosted, mode, len(broken), 'failures and control passed', flush=True)

    for key in [*broken, *([first] if first else []), *sorted(controls)]:
        visit('pdf-to-images')
        load(key)
        p.select_option('#resolution', label='72 dpi')
        if key in controls:
            with ZipFile(save('control.zip')) as archive:
                image = Image.open(BytesIO(archive.read('page-002.png'))).convert('L')
                if key in (valid, other, 'tt_valid'):
                    digits(image, key == other)
                elif key in ('flate_len0_page_s2', 'new_flate_len0_form'):
                    # These zero-byte streams contribute no drawing. The
                    # preceding text must survive, including its final 4.
                    for left in (220, 238, 256, 274):
                        assert image.crop((left+2, 110, left+16, 142)).getextrema()[0] < 120
                elif key == 'blank_flate_empty':
                    assert image.getextrema() == (255, 255)
                else:
                    assert image.getextrema()[0] < 128, key
            continue
        index = 0 if key == first else 1
        expect(p.locator('.sheet').nth(index)).to_have_text('Preview unavailable')
        link.click()
        expect(p.locator('#result')).to_contain_text(f'File 1 · scan.pdf · Page {index+1} could not be rendered completely')
        assert 'Type 1' not in p.inner_text('#result')
    assert len(downloads) == 4 + len(controls) and not errors, (len(downloads), errors)
    p.close()
    print(hosted, 'thumbnails and image exports passed', flush=True)


if __name__ == '__main__':
    import argparse
    parser = argparse.ArgumentParser()
    parser.add_argument('--expanded', action='store_true', help='Run Phase 15.7 cases')
    expanded = parser.parse_args().expanded
    name = 'phase157.zip' if expanded else 'renderer-integrity.zip'
    with ZipFile(ROOT/'tests/fixtures/scans'/name) as z:
        fixtures = {Path(name).stem: z.read(name) for name in z.namelist()}
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, hosted, Path(tmp), fixtures, expanded)
        browser.close()
