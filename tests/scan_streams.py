"""A failed drawing stream must never be exported as a blank or partial page."""
from pathlib import Path
from tempfile import TemporaryDirectory

import fitz
from playwright.sync_api import expect, sync_playwright

from scan_codecs import ROOT, local_page


def fixture(kind):
    if kind == 'missing':
        return (ROOT/'tests/fixtures/scans/missing-logo.pdf').read_bytes()
    with fitz.open() as doc:
        for i in range(3):
            page = doc.new_page(width=360, height=380)
            if i == 1 and kind == 'blank':
                continue
            page.insert_text((20, 45), 'Invoice total 12345', fontsize=26)
            if i == 0:
                # Enough uncompressed pixels for a real saving in both JPEG modes.
                page.insert_image((0, 0, 360, 380), pixmap=page.get_pixmap(matrix=fitz.Matrix(2, 2)))
            if i != 1:
                continue
            ref = page.get_contents()[0]
            stream = doc.xref_stream(ref)
            resources = int(doc.xref_get_key(page.xref, 'Resources')[1].split()[0])
            if kind == 'nested':
                form = doc.get_new_xref()
                doc.update_object(form, '<</Type/XObject/Subtype/Form/BBox[0 0 360 380]/Resources<<>>>>')
                doc.update_stream(form, b'/Logo Do')
                doc.xref_set_key(resources, 'XObject', f'<</Art {form} 0 R>>')
                stream += b'\n/Art Do'
            elif kind == 'null':
                doc.xref_set_key(resources, 'XObject', '<</Logo null>>')
                stream += b'\n/Logo Do'
            else:
                assert kind == 'partial'
                # Multiple drawing chunks arrive before this error. Pixel tests alone miss it.
                stream += b'\n0 0 1 1 re f\n' * 15000 + b'/Logo Do\n' + stream
            doc.update_stream(ref, stream)
        return doc.tobytes()


def check(browser, folder, hosted):
    p, errors = local_page(browser, hosted)
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    link = p.locator('#download')
    feedback = p.locator('#feedback.error')
    failure = 'Page 2 could not be rendered completely'

    def visit(slug):
        p.goto(f'https://removepaper.test/{slug}/' if hosted else (ROOT/slug/'index.html').as_uri())

    def load(kind):
        p.set_input_files('#files', dict(name=kind+'.pdf', mimeType='application/pdf', buffer=fixture(kind)))

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=70000)
        assert not feedback.count(), p.inner_text('#feedback')

    def blocked():
        expect(feedback).to_contain_text(failure, timeout=60000)
        expect(link).to_be_hidden()
        assert link.get_attribute('href') is None
        assert not p.inner_text('#result').strip()

    for slug in ('compress-pdf', 'redact-pdf', 'pdf-ocr'):
        visit(slug)
        if slug == 'compress-pdf':
            load('missing')
            expect(p.locator('#desk')).to_be_visible()
            idle()
            # Exercise both API paths, including reuse of the failed drawing list.
            outcomes = p.evaluate('''async bytes => {
                const task = pdfjsLib.getDocument({data: new Uint8Array(bytes),
                    stopAtErrors:true, useWasm:false, useWorkerFetch:false, isEvalSupported:false});
                try {
                    const page = await (await task.promise).getPage(2);
                    const render = () => page.render({canvasContext:document.createElement('canvas').getContext('2d'),
                        viewport:page.getViewport({scale:1})}).promise;
                    const checks = [];
                    for (const run of [() => page.getOperatorList(), render, render]) {
                        checks.push(await run().then(() => 'completed', () => 'rejected'));
                    }
                    return checks;
                } finally {
                    await task.destroy();
                }
            }''', list(fixture('missing')))
            assert outcomes == ['rejected'] * 3, outcomes
            p.click('#run')  # Structural compression leaves the source drawing reference intact.
            idle()
            expect(link).to_be_visible()
            old = link.get_attribute('href')
            p.evaluate('''() => {
                const revoke = URL.revokeObjectURL.bind(URL);
                window.revoked = [];
                URL.revokeObjectURL = u => { window.revoked.push(u); revoke(u); };
            }''')
            p.click('#next')
            blocked()
            assert p.evaluate('u => window.revoked.includes(u)', old)
        for mode in (('balanced', 'small') if slug == 'compress-pdf' else (None,)):
            for kind in ('missing', 'nested', 'null', 'partial', 'blank'):
                load(kind)
                expect(p.locator('#desk')).to_be_visible()
                idle()
                if mode:
                    p.select_option('#mode', mode)
                    idle()
                if slug == 'redact-pdf':
                    for key in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                        p.locator('#marks').press(key)
                p.click('#run')
                if kind != 'blank':
                    blocked()
                else:
                    idle()
                    with p.expect_download() as event:
                        link.click()
                    path = folder/event.value.suggested_filename
                    event.value.save_as(path)
                    if slug == 'pdf-ocr':
                        first, middle, last = path.read_text(encoding='utf8').split('\f')
                        assert '12345' in first and not middle.strip() and '12345' in last
                    else:
                        with fitz.open(path) as doc:
                            assert len(doc) == 3 and min(doc[1].get_pixmap().samples) == 255
                            for i in (0, 2):
                                assert min(doc[i].get_pixmap(clip=fitz.Rect(20, 20, 300, 50)).samples) < 100
                p.click('#reset')
            print('https' if hosted else 'file', slug, mode, 'four failures and blank control passed', flush=True)
    visit('pdf-to-images')
    load('missing')
    expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable')
    link.click()
    expect(p.locator('#result')).to_contain_text(failure)
    assert len(downloads) == 4 and not errors, (len(downloads), errors)
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, Path(tmp), hosted)
        browser.close()
