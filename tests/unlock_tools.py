"""Offline fixtures only. Do not use personal statements or passwords."""
import re
from pathlib import Path
from tempfile import TemporaryDirectory

import fitz
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def document(method, key, declared=None):
    with fitz.open() as doc:
        for number in (1, 2):
            page = doc.new_page(width=380, height=480)
            page.insert_text((30, 60), f'Synthetic statement - Page {number}', fontsize=15)
            page.insert_text((30, 90), 'Closing balance INR 12,345.60')
            page.draw_rect((28, 100, 330, 101), color=(0, 0, 1))
        doc.set_toc([[1, 'Summary', 1], [1, 'Transactions', 2]])
        if declared:
            root = int(doc.xref_get_key(doc.pdf_catalog(), 'Pages')[1].split()[0])
            doc.xref_set_key(root, 'Count', str(declared))
        return doc.tobytes(encryption=method, owner_pw='Synthetic-owner!', user_pw=key)


def inflated_count(data):
    header, marker, trailer = data.rpartition(b'trailer')
    changed, n = re.subn(rb'/Size\s*(\d+)', lambda m: b'/Size '+str(int(m[1])+5).encode(), trailer)
    assert n == 1
    return header+marker+changed


def check(browser, directory):
    page = browser.new_page()
    page.context.set_offline(True)
    errors, network, downloads = [], [], []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda r: network.append(r.url) if r.url.startswith(('https:', 'http:')) else None)
    page.on('download', lambda d: downloads.append(d))
    page.goto((ROOT/'unlock-pdf/index.html').as_uri())
    field, status, link = [page.locator('#'+name) for name in ('password', 'status', 'download')]

    def load(data, name='statement.pdf'):
        page.set_input_files('#files', dict(name=name, mimeType='application/pdf', buffer=data))
        assert link.get_attribute('href') is None
        expect(field).to_have_value('')

    def submit(key):
        field.fill(key)
        field.press('Enter')
        expect(page.locator('#unlock')).to_be_enabled(timeout=15000)
        expect(field).to_have_value('')
        expect(field).to_have_attribute('type', 'password')

    for method, key in [(fitz.PDF_ENCRYPT_AES_256, '00123456'), (fitz.PDF_ENCRYPT_AES_128, 'TSTXX1234Z'),
                        (fitz.PDF_ENCRYPT_RC4_128, '09021999'), (fitz.PDF_ENCRYPT_RC4_40, ' X-0!@ ')]:
        data = document(method, key)
        load(data)
        expect(field).to_be_visible()
        expect(status).to_contain_text('needs an opening password')
        page.click('#unlock')
        expect(status).to_contain_text('Enter the password')
        page.click('#show')
        expect(field).to_have_attribute('type', 'text')
        submit('not-the-key')
        expect(status).to_contain_text('did not open')
        expect(link).to_be_hidden()
        submit(key)
        expect(link).to_be_visible()
        expect(status).to_contain_text('2 pages unlocked.')
        assert 'different page count' not in status.inner_text()
        with page.expect_download() as capture:
            link.click()
        assert capture.value.suggested_filename == 'statement-unlocked.pdf'
        path = directory / capture.value.suggested_filename
        capture.value.save_as(path)
        with fitz.open(stream=data, filetype='pdf') as original, fitz.open(path) as copy:
            assert original.needs_pass and original.authenticate(key)
            assert not copy.needs_pass and copy.metadata['encryption'] is None
            assert copy.page_count == original.page_count == 2
            assert copy.get_toc() == original.get_toc()
            for before, after in zip(original, copy):
                assert 'Closing balance' in after.get_text() == before.get_text()
                assert after.get_pixmap().samples == before.get_pixmap().samples
        assert key not in page.url and not page.evaluate('localStorage.length')
    # Clear revokes the working copy, leaving the downloaded copy on disk.
    page.click('#clear')
    expect(link).to_be_hidden()
    assert not link.get_attribute('href')
    assert path.is_file()
    for method in (fitz.PDF_ENCRYPT_NONE, fitz.PDF_ENCRYPT_AES_256):
        load(document(method, ''))
        expect(status).to_contain_text('already opens')
        expect(field).to_be_hidden()
        expect(link).to_be_hidden()
    load(inflated_count(document(fitz.PDF_ENCRYPT_NONE, '')))
    expect(status).to_contain_text('already opens')
    expect(status).to_contain_text('object count')
    expect(link).to_be_hidden()
    # Other repairs (e.g. a broken xref offset) must not pass the trailer-count exception.
    damaged = re.sub(rb'startxref\s+\d+', b'startxref\n1', document(fitz.PDF_ENCRYPT_NONE, ''))
    load(damaged)
    expect(status).to_contain_text('Unable to read')
    expect(link).to_be_hidden()
    load(b'%PDF-1.7 broken')
    expect(status).to_contain_text('Unable to read')
    expect(field).to_be_hidden()
    load(bytes(25000001))
    expect(status).to_contain_text('25 MB')
    load(b'abc', 'statement.txt')
    expect(status).to_contain_text('Choose one')
    # Clearing a file before its worker replies must not reopen the prompt.
    page.evaluate('''async bytes => {
        const drop = new DataTransfer();
        drop.items.add(new File([new Uint8Array(bytes)],'pending.pdf',{type:'application/pdf'}));
        document.dispatchEvent(new DragEvent('drop',{dataTransfer:drop}));
        document.getElementById('clear').click();
    }''', list(data))
    expect(field).to_be_hidden()
    expect(status).to_be_empty()
    # Replacement during detection must discard the older result.
    page.evaluate('''([locked, plain]) => {
        for (const bytes of [locked, plain]) {
            const drop = new DataTransfer();
            drop.items.add(new File([new Uint8Array(bytes)],'same-name.pdf',{type:'application/pdf'}));
            document.dispatchEvent(new DragEvent('drop',{dataTransfer:drop}));
        }
    }''', [list(data), list(document(fitz.PDF_ENCRYPT_NONE,''))])
    expect(status).to_contain_text('already opens')
    expect(field).to_be_hidden()
    assert not link.get_attribute('href')
    load(data, 'x'*145+'.pdf')
    expect(field).to_be_visible()
    for width in (320, 375, 768, 1024, 1280):
        page.set_viewport_size(dict(width=width,height=760))
        assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
    field.press('/')
    expect(field).to_have_value('/')
    expect(page.locator('#tool-panel')).to_be_hidden()
    field.fill(key)
    page.evaluate("document.getElementById('unlock').click(); document.getElementById('clear').click()")
    expect(field).to_have_value('')
    expect(link).to_be_hidden()
    assert not link.get_attribute('href')
    key='known-test-password'
    data=inflated_count(document(fitz.PDF_ENCRYPT_AES_256,key))
    load(data)
    expect(field).to_be_visible()
    submit('wrong')
    expect(link).to_be_hidden()
    submit(key)
    expect(status).to_contain_text('object count')
    with page.expect_download() as capture:
        link.click()
    path=directory/'corrected.pdf'
    capture.value.save_as(path)
    with fitz.open(path) as copy, fitz.open(stream=data,filetype='pdf') as source:
        assert not copy.needs_pass and source.authenticate(key)
        assert len(copy)==len(source)==2 and copy.get_toc()==source.get_toc()
        for a,b in zip(copy,source):
            assert a.get_text()==b.get_text() and a.get_pixmap().samples==b.get_pixmap().samples
    for declared in (9, 1):
        load(document(fitz.PDF_ENCRYPT_AES_256, key, declared))
        expect(field).to_be_visible()
        submit(key)
        expect(status).to_contain_text('2 pages unlocked.')
        expect(status).to_contain_text('different page count')
        assert 'object count' not in status.inner_text()
        with page.expect_download() as capture:
            link.click()
        path = directory/f'count-{declared}.pdf'
        capture.value.save_as(path)
        with fitz.open(path) as copy:
            assert not copy.needs_pass
            assert sum(copy.xref_get_key(i, 'Type')[1]=='/Page' for i in range(1, copy.xref_length())) == 2
    assert len(downloads)==7 and not errors and not network, (errors, network)
    print('7 encrypted fixtures including trailer and page count warnings, wrong passwords, unchanged renders, text, bookmarks, clear, limits and offline isolation passed.')


if __name__ == '__main__':
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        check(browser, Path(tmp))
        browser.close()
