"""Exercise browser font rejection on a valid embedded face, including retries."""
from zipfile import ZipFile
from playwright.sync_api import sync_playwright, expect
from scan_codecs import ROOT, local_page


def check(browser, hosted, synchronous):
    p, errors = local_page(browser, hosted)
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    p.add_init_script("""{
        window.rejectedFaces = 0;
        window.FontFace = new Proxy(FontFace, {construct(target, args) {
            if (typeof args[1] !== 'string' && args[0].startsWith('g_')) {
                window.rejectedFaces++;
                throw new Error('Synthetic constructor error');
            }
            return Reflect.construct(target, args);
        }});
    }""" if synchronous else """{
        const descriptor = Object.getOwnPropertyDescriptor(FontFace.prototype, 'loaded');
        window.rejectedFaces = 0;
        Object.defineProperty(FontFace.prototype, 'loaded', {get() {
            if (this.family.startsWith('g_')) {
                window.rejectedFaces++;
                return Promise.reject(new Error('Synthetic font rejection'));
            }
            return descriptor.get.call(this);
        }});
    }""")
    p.goto('https://removepaper.test/pdf-to-images/' if hosted else (ROOT/'pdf-to-images/index.html').as_uri())
    with ZipFile(ROOT/'tests/fixtures/scans/phase157.zip') as z:
        data = z.read('tt_valid.pdf')
    p.set_input_files('#files', dict(name='invoice.pdf', mimeType='application/pdf', buffer=data))
    expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable')
    assert p.evaluate('window.rejectedFaces') > 0
    for _ in range(2):
        p.click('#download')
        expect(p.locator('#result')).to_contain_text('Page 2 could not be rendered completely')
    assert not downloads and not errors, (downloads, errors)
    p.close()
    print(hosted, 'browser refusal blocked preview and export')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge')
        for hosted in (False, True):
            check(browser, hosted, False)
            check(browser, hosted, True)
        browser.close()
