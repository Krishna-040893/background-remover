"""Original Phase 15 mixed-page regressions. Real downloads from disk and an intercepted HTTPS origin."""
from pathlib import Path
from tempfile import TemporaryDirectory
from urllib.parse import urlsplit
import fitz
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
CODECS = ('JPXDecode', 'JBIG2Decode', 'CCITTFaxDecode')


def invoice(broken=False):
    with fitz.open() as doc:
        for index, codec in enumerate(CODECS):
            with fitz.open(ROOT/'tests/fixtures/scans'/f'{codec}.pdf') as src:
                ref = src[0].get_images()[0][0]
                if broken and index == 0:
                    src.update_stream(ref, b'invalid JPEG 2000', compress=False)
                    src.xref_set_key(ref, 'Filter', '/JPXDecode')
                if index == 1:
                    src.xref_set_key(ref, 'Filter', '[/JBIG2Decode]')
                page = doc.new_page(width=480, height=600)
                page.show_pdf_page(page.rect, src, 0)  # nested Form XObject
        # A full resolution uncompressed scan makes both lossy copies smaller.
        page = doc.new_page(width=480, height=600)
        page.insert_image(page.rect, pixmap=doc[0].get_pixmap(matrix=fitz.Matrix(2, 2)) if not broken
                          else doc[2].get_pixmap(matrix=fitz.Matrix(2, 2)))
        return doc.tobytes()


def local_page(browser, hosted):
    p = browser.new_page(viewport={'width': 1100, 'height': 900})
    errors = []
    p.on('pageerror', lambda err: errors.append(str(err)))
    p.set_default_timeout(20000)
    if hosted:
        def local(route):
            u = urlsplit(route.request.url)
            path = (ROOT/u.path.lstrip('/')).resolve()
            if path.is_dir():
                path /= 'index.html'
            if u.hostname != 'removepaper.test' or not path.is_relative_to(ROOT) or not path.is_file():
                errors.append(u.path)
                return route.abort()
            if path.suffix == '.js':
                return route.fulfill(path=path, content_type='application/javascript')
            route.fulfill(path=path)
        p.context.route('**/*', local)
    else:
        p.context.set_offline(True)
        p.on('request', lambda r: errors.append(r.url) if r.url.startswith(('http:', 'https:')) else None)
    return p, errors


def check(browser, folder, hosted):
    p, errors = local_page(browser, hosted)
    data, bad = invoice(), invoice(True)

    def load(payload):
        p.set_input_files('#files', dict(name='invoice.pdf', mimeType='application/pdf', buffer=payload))

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=70000)
        assert not p.locator('#feedback.error').count(), p.inner_text('#feedback')

    for slug in ('compress-pdf', 'redact-pdf', 'pdf-ocr'):
        p.goto(f'https://removepaper.test/{slug}/' if hosted else (ROOT/slug/'index.html').as_uri())
        load(bad)
        expect(p.locator('#feedback.error')).to_contain_text('rendered completely', timeout=15000)
        expect(p.locator('#download')).to_be_hidden()
        load(data)
        expect(p.locator('#desk')).to_be_visible()
        idle()
        if slug == 'redact-pdf':
            for key in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                p.locator('#marks').press(key)
        for mode in (('text','balanced','small') if slug == 'compress-pdf' else ('default',)):
            if mode != 'default':
                p.select_option('#mode', mode)
                idle()
            p.click('#run')
            idle()
            with p.expect_download() as capture:
                p.click('#download')
            dest = folder/(mode+'-'+capture.value.suggested_filename)
            capture.value.save_as(dest)
            if slug == 'pdf-ocr':
                pages = dest.read_text(encoding='utf8').split('\f')
                assert len(pages) == 4
                assert all('000142' in s and '12345' in s for s in pages), pages
            else:
                with fitz.open(dest) as doc:
                    assert len(doc) == 4
                    for page in doc:
                        # Do not count the surviving heading, border or black mark as a pass.
                        for box in ((30, 95, 310, 135), (35, 360, 280, 420)):
                            pixels = page.get_pixmap(clip=fitz.Rect(box), colorspace=fitz.csGRAY).samples
                            assert sum(v < 100 for v in pixels) > 120, (slug, mode, page.number, box)
                        if slug == 'redact-pdf':
                            assert not page.get_text()
                    if slug == 'redact-pdf':
                        assert doc[0].get_pixmap().pixel(245,305) == (0,0,0)
            print('https' if hosted else 'file', slug, mode, 'all codecs OK', flush=True)
    assert not errors, errors
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, Path(tmp), hosted)
        browser.close()
