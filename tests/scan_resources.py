"""Synthetic font, annotation, page-tree and image preview regressions."""
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import fitz
from PIL import Image
from playwright.sync_api import expect, sync_playwright

from scan_codecs import ROOT, local_page


def fixture(kind):
    with fitz.open() as doc:
        first = doc.new_page(width=360, height=380)
        first.insert_text((20, 45), 'Statement page 1', fontsize=26)
        # Make both scan settings produce a downloadable saving for the control.
        first.insert_image(first.rect, pixmap=first.get_pixmap(matrix=fitz.Matrix(2, 2)))
        page = doc.new_page(width=360, height=380)
        page.insert_text((20, 45), 'Invoice total 12345', fontsize=26)
        ref = page.get_contents()[0]
        resources = int(doc.xref_get_key(page.xref, 'Resources')[1].split()[0])
        content = doc.xref_stream(ref).replace(b'/helv ', b'/F9 ')
        if kind in ('valid', 'annotation', 'annotation-font'):
            note = page.add_freetext_annot((20, 150, 340, 200), 'Annot total 777', fontsize=20)
            ap = int(doc.xref_get_key(note.xref, 'AP/N')[1].split()[0])
            if kind == 'annotation':
                doc.update_stream(ap, doc.xref_stream(ap) + b'\n/Logo Do\n')
            elif kind == 'annotation-font':
                doc.xref_set_key(ap, 'Resources', '<<>>')
        elif kind == 'nested':
            form = doc.get_new_xref()
            doc.update_object(form, '<</Type/XObject/Subtype/Form/BBox[0 0 360 380]/Resources<<>>>>')
            doc.update_stream(form, content)
            doc.xref_set_key(resources, 'XObject', f'<</Art {form} 0 R>>')
            doc.update_stream(ref, b'/Art Do')
        else:
            doc.update_stream(ref, content)
            if kind == 'null':
                doc.xref_set_key(resources, 'Font', '<</F9 null>>')
            elif kind == 'composite':
                doc.xref_set_key(resources, 'Font', '<</F9 <</Type/Font/Subtype/Type0/BaseFont/Test>>>>')
            elif kind == 'corrupt':
                stream = doc.get_new_xref()
                doc.update_object(stream, '<<>>')
                doc.update_stream(stream, b'invalid compressed font', compress=False)
                doc.xref_set_key(stream, 'Filter', '/FlateDecode')
                doc.xref_set_key(resources, 'Font', '<</F9 <</Type/Font/Subtype/TrueType/BaseFont/Test'
                                 '/FontDescriptor <</Type/FontDescriptor/FontName/Test/Flags 32'
                                 f'/FontFile2 {stream} 0 R>>>>>>')
            else:
                assert kind == 'missing'
        last = doc.new_page(width=360, height=380)
        last.insert_font(fontname='Embedded', fontbuffer=fitz.Font('helv').buffer)
        last.insert_text((20, 45), 'Balance 54321', fontname='Embedded', fontsize=26)
        return doc.tobytes()


def page_tree(root_count, branch_count):
    with fitz.open() as doc:
        for i in (1, 2):
            doc.new_page().insert_text((40, 80), f'Page {i}')
        root = int(doc.xref_get_key(doc.pdf_catalog(), 'Pages')[1].split()[0])
        branch = doc.get_new_xref()
        kids = doc.xref_get_key(root, 'Kids')[1]
        doc.update_object(branch, f'<</Type/Pages/Count {branch_count}/Parent {root} 0 R/Kids {kids}>>')
        for page in doc:
            doc.xref_set_key(page.xref, 'Parent', f'{branch} 0 R')
        doc.xref_set_key(root, 'Kids', f'[{branch} 0 R]')
        doc.xref_set_key(root, 'Count', str(root_count))
        return doc.tobytes()


def check(browser, folder, hosted):
    p, errors = local_page(browser, hosted)
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    link = p.locator('#download')
    failure = 'Page 2 could not be rendered completely'
    bad = ('missing', 'null', 'composite', 'corrupt', 'nested', 'annotation', 'annotation-font')

    def visit(slug):
        p.goto(f'https://removepaper.test/{slug}/' if hosted else (ROOT/slug/'index.html').as_uri())

    def load(data):
        p.set_input_files('#files', dict(name='sample.pdf', mimeType='application/pdf', buffer=data))

    def save(name):
        with p.expect_download() as event:
            link.click()
        path = folder/name
        event.value.save_as(path)
        return path

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=60000)

    for slug in ('compress-pdf', 'redact-pdf', 'pdf-ocr'):
        visit(slug)
        for counts in ((9, 2), (1, 2), (2, 4), (2, 1)):
            load(page_tree(*counts))
            expect(p.locator('#feedback.error')).to_contain_text('page count is inconsistent')
            expect(p.locator('#desk')).to_be_hidden()
            assert not link.get_attribute('href')
        load(page_tree(2, 2))
        expect(p.locator('#desk')).to_be_visible()
        idle()
        p.click('#reset')
        for mode in (('balanced', 'small') if slug == 'compress-pdf' else (None,)):
            for kind in (*bad, 'valid'):
                load(fixture(kind))
                expect(p.locator('#desk')).to_be_visible()
                idle()
                if mode:
                    p.select_option('#mode', mode)
                    idle()
                if slug == 'redact-pdf':
                    for key in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                        p.locator('#marks').press(key)
                p.click('#run')
                idle()
                if kind != 'valid':
                    assert failure in p.inner_text('#feedback'), (slug, mode, kind, p.inner_text('#result'))
                    assert not link.get_attribute('href') and not p.inner_text('#result').strip()
                    if slug == 'pdf-ocr':
                        expect(p.locator('#transcript')).to_be_hidden()
                elif slug == 'pdf-ocr':
                    pages = save('control.txt').read_text(encoding='utf8').split('\f')
                    assert len(pages) == 3 and '12345' in pages[1] and '777' in pages[1] and '54321' in pages[2], pages
                else:
                    with fitz.open(save((mode or slug)+'.pdf')) as result:
                        assert len(result) == 3
                        for index, box in [(1, (20, 20, 300, 50)), (1, (20, 150, 300, 200)), (2, (20, 20, 300, 50))]:
                            pixels = result[index].get_pixmap(clip=fitz.Rect(box), colorspace=fitz.csGRAY)
                            assert sum(v < 128 for v in pixels.samples) > 150, (slug, mode, index, box)
                p.click('#reset')
            print('https' if hosted else 'file', slug, mode, 'resources and page counts passed', flush=True)

    for kind in (*bad, 'drawing', 'valid'):
        visit('pdf-to-images')
        load((ROOT/'tests/fixtures/scans/missing-logo.pdf').read_bytes() if kind == 'drawing' else fixture(kind))
        p.select_option('#resolution', label='72 dpi')
        if kind == 'valid':
            with ZipFile(save('pages.zip')) as images:
                page = Image.open(BytesIO(images.read('page-002.png'))).convert('L')
                assert page.crop((20, 150, 300, 200)).getextrema()[0] < 128
            continue
        expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable')
        p.click('#preview-output')
        p.click('dialog button:has-text("Next")')
        expect(p.locator('dialog section')).to_contain_text(failure)
        p.click('dialog button:has-text("Close")')
        link.click()
        expect(p.locator('#result')).to_contain_text(failure)
    assert len(downloads) == 5 and not errors, (len(downloads), errors)
    print('PDF to Images previews, ZIP and failed exports passed', flush=True)
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, Path(tmp), hosted)
        browser.close()
