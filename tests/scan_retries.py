"""Phase 15.8 review regressions. Run locally with Edge and synthetic data."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import fitz
from PIL import Image, ImageChops
from playwright.sync_api import expect, sync_playwright
from scan_codecs import ROOT, local_page


def second(data):
    with fitz.open(stream=data, filetype='pdf') as doc:
        return doc[1].get_pixmap(colorspace=fitz.csGRAY).pil_image()


def compare(key, data, image):
    ref = second(data)
    assert image.size == ref.size, key
    if 'blank' in key:
        assert image.getextrema()[0] == 255, key
    elif 'null' in key or 'Aacute' in key:
        # Detect both missing accents and font substitution boxes.
        diff = ImageChops.difference(ref, image)
        assert sum(diff.histogram()[128:]) < 120, (key, sum(diff.histogram()[128:]))
        assert sum(image.crop((118, 133, 150, 147)).histogram()[:128]) >= (0 if 'plainA' in key else 12)
    else:
        assert image.getextrema()[0] < 128, key


def check(browser, hosted, folder):
    p, errors = local_page(browser, hosted)
    p.set_default_timeout(60000)
    with ZipFile(ROOT/'tests/fixtures/scans/phase158.zip') as z:
        cases = {Path(k).stem: z.read(k) for k in z.namelist()}
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    link = p.locator('#download')

    def load(slug, key):
        p.goto(f'https://removepaper.test/{slug}/' if hosted else (ROOT/slug/'index.html').as_uri())
        p.set_input_files('#files', dict(name='test.pdf', mimeType='application/pdf', buffer=cases[key]))
        if slug != 'pdf-to-images':
            expect(p.locator('#desk')).to_be_visible(timeout=30000)
            idle()

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=90000)

    def save():
        with p.expect_download() as event:
            link.click()
        path = folder/'output'
        event.value.save_as(path)
        return path.read_bytes()

    def run(mode):
        if mode in ('balanced', 'small', 'text'):
            p.select_option('#mode', mode)
            idle()
        if mode == 'redact-pdf':
            for action in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                p.locator('#marks').press(action)
        p.click('#run')
        idle()

    load('compress-pdf', 'blank_flate_empty')
    run('text')
    cases['blank_roundtrip'] = save()
    saved = len(cases['blank_flate_empty']) - len(cases['blank_roundtrip'])
    assert 0 < saved * 1000 < len(cases['blank_flate_empty'])
    assert 'less than 0.1% smaller' in p.inner_text('#result')
    assert second(cases['blank_roundtrip']).getextrema()[0] == 255
    bad = ['annot_ap_lzw_no_eod_photo', 'annot_ap_pred_shortrow', 's_annot_lzw_badcode',
           's_annot_lzw_trunc', 'annot_ap_lzw_no_eod']
    good = ['adv_otf_composite_seac_Aacute', 'adv_fontfile2_null_symbolic_ff3', 'blank_roundtrip']
    for mode in ('balanced', 'small', 'redact-pdf', 'pdf-ocr'):
        slug = mode if mode in ('redact-pdf', 'pdf-ocr') else 'compress-pdf'
        for key in bad + good:
            load(slug, key)
            count = len(downloads)
            run(mode)
            if key in bad:
                for attempt in range(3):
                    if attempt:
                        p.click('#run')
                        idle()
                    assert 'Page 2 could not be rendered completely' in p.inner_text('#feedback'), (key, mode, attempt)
                    assert not link.get_attribute('href') and len(downloads) == count
                continue
            if mode == 'pdf-ocr':
                if key == 'blank_roundtrip':
                    assert not save().decode('utf8').split('\f')[1].strip()
                continue
            compare(key, cases[key], second(save()))
        print(hosted, mode, 'retries and controls passed', flush=True)

    bad += ['adv_asciihex_no_eod_clean', 'adv_asciihex_trunc_form', 'adv_unterminated_hex_string',
            'adv_tt_composite_comp1_trunc_instr_digit5', 'adv_cff_2args_endchar_digit5',
            'adv_opentype_ttf_cut_half_digit5']
    good += [k for k in cases if k not in good and k.startswith(('adv_fontfile','adv_otf','empty_flate',
             'arial_nine','arial_space','cff','annot_ap_lzw_ok')) and 'widget' not in k]
    for key in bad + good:
        load('pdf-to-images', key)
        p.select_option('#resolution', label='72 dpi')
        if key in bad:
            expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable', timeout=20000)
            count = len(downloads)
            for _ in range(2):
                link.click()
                expect(p.locator('#result')).to_contain_text('Page 2 could not be rendered completely', timeout=20000)
                assert len(downloads) == count, key
        else:
            with ZipFile(BytesIO(save())) as z:
                compare(key, cases[key], Image.open(BytesIO(z.read('page-002.png'))).convert('L'))
    assert not errors, errors
    p.close()
    print(hosted, 'image retries and controls passed', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw, TemporaryDirectory() as folder:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, hosted, Path(folder))
        browser.close()
