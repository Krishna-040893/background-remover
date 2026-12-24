"""Run in offline Edge on synthetic documents. Verify the downloaded bytes independently."""
import re
from pathlib import Path
from tempfile import TemporaryDirectory

import fitz
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def fixtures():
    with fitz.open() as doc, fitz.open() as scan:
        for number in (1, 2):
            page = doc.new_page(width=400, height=480)
            page.insert_text((40, 55), 'Northside Supplies', fontsize=23)
            page.insert_text((50, 110), 'SECRET 000142', fontsize=19)
            page.insert_text((40, 200), 'Invoice total 12345', fontsize=20)
            page.insert_text((40, 320), f'Statement page {number}', fontsize=17)
            pix = page.get_pixmap(matrix=fitz.Matrix(3, 3))
            scan.new_page(width=400, height=480).insert_image(page.rect, pixmap=pix)
            page.insert_text((50, 145), 'SECRET HIDDEN', render_mode=3)
            page.insert_text((30, 285), 'Visible text', fontsize=13)
            page.add_text_annot((330, 100), 'SECRET comment')
            page.insert_link({'kind': fitz.LINK_URI, 'from': fitz.Rect(40, 80, 210, 120),
                              'uri': 'https://example.org/SECRET'})
            for i in range(50):
                page.draw_line((10, 380+i), (325, 380+i), color=(.8, .86, 1))
            if number == 2:
                page.set_rotation(90)
        doc.set_toc([[1, 'SECRET bookmark', 1]])
        doc.set_metadata({'title': 'SECRET title'})
        doc.embfile_add('SECRET.txt', b'SECRET attachment')
        return doc.tobytes(), scan.tobytes(), pix


def inflated_count(data):
    header, marker, trailer = data.rpartition(b'trailer')
    changed, n = re.subn(rb'/Size\s*(\d+)', lambda m: b'/Size '+str(int(m[1])+5).encode(), trailer)
    assert n == 1
    return header+marker+changed


def check(browser, folder):
    p = browser.new_page(viewport={'width': 1150, 'height': 1060})
    p.context.set_offline(True)
    p.set_default_timeout(15000)
    errors, network = [], []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: network.append(r.url) if r.url.startswith(('http:', 'https:')) else None)
    link, run, desk = (p.locator('#'+name) for name in ('download', 'run', 'desk'))
    source, scans, pix = fixtures()

    def load(data, name='sample.pdf', mime='application/pdf', error=None):
        p.set_input_files('#files', dict(name=name, mimeType=mime, buffer=data))
        assert link.get_attribute('href') is None
        if error:
            expect(p.locator('#feedback')).to_contain_text(error)
            expect(desk).to_be_hidden()
        else:
            expect(desk).to_be_visible()
            idle()

    def idle():
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=60000)
        assert not p.locator('#feedback.error').count(), p.inner_text('#feedback')

    def action(control):
        p.click('#'+control)
        idle()

    def save(name):
        with p.expect_download() as event:
            link.click()
        result = event.value
        assert result.suggested_filename == name
        path = folder/name
        result.save_as(path)
        return path

    def layout():
        for width in (320, 390, 768, 820, 1280):
            p.set_viewport_size({'width': width, 'height': 800})
            assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width, p.url)
            if desk.is_visible():
                assert p.evaluate("document.querySelector('.options').scrollWidth <= document.querySelector('.options').clientWidth + 1"), width
        p.set_viewport_size({'width': 1150, 'height': 1060})

    def visit(slug):
        p.goto((ROOT/slug/'index.html').as_uri())
        layout()
        with fitz.open() as doc:
            page = doc.new_page()
            load(doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw='owner', user_pw='test'), error='protected')
            assert 'unlock-pdf' in p.get_attribute('#feedback a', 'href')
            load(doc.tobytes(encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw='owner', user_pw=''), error='security restrictions')
            expect(p.locator('#feedback a')).to_have_count(0)
            field = fitz.Widget()
            field.rect, field.field_name, field.field_type = fitz.Rect(10, 10, 80, 30), 'Test', fitz.PDF_WIDGET_TYPE_TEXT
            page.add_widget(field)
            load(doc.tobytes(), error='Interactive')
            doc.xref_set_key(doc.pdf_catalog(), 'AcroForm', 'null')
            load(doc.tobytes(), error='Interactive')
        with fitz.open() as doc:
            for _ in range(16 if slug == 'pdf-ocr' else 41):
                doc.new_page()
            load(doc.tobytes(), error='pages')
        load(b'', error='non-empty')
        load(b'wrong file', error='Could not process')
        load(source)
        for direction, target in [('next', 'prev'), ('prev', 'next')]:
            p.locator('#'+direction).press('Enter')
            idle()
            expect(p.locator('#'+target)).to_be_focused()
        p.click('#reset')

    visit('compress-pdf')
    load(inflated_count(source))
    action('run')
    expect(link).to_be_focused()
    expect(p.locator('#result')).to_contain_text('object count')
    with fitz.open(save('compressed.pdf')) as doc, fitz.open(stream=source, filetype='pdf') as original:
        assert len(doc)==len(original)==2
        for a,b in zip(doc,original):
            assert a.get_text()==b.get_text() and a.get_pixmap().samples==b.get_pixmap().samples
    p.click('#reset')
    load(source)
    action('run')
    path = save('compressed.pdf')
    assert path.stat().st_size < len(source)
    with fitz.open(path) as doc:
        assert len(doc) == 2 and doc[1].rotation == 90 and 'Visible text' in doc[0].get_text()
        assert doc.get_toc()[0][1] == 'SECRET bookmark'
    p.select_option('#mode', 'balanced')
    idle()
    expect(link).to_be_hidden()
    p.click('#reset')
    load(scans)
    for mode in ('balanced', 'small'):
        p.select_option('#mode', mode)
        idle()
        action('run')
        path = save('compressed.pdf')
        assert path.stat().st_size < len(scans)
        with fitz.open(path) as doc:
            assert len(doc) == 2 and not doc[0].get_text() and len(doc[0].get_images()) == 1
            assert min(doc[0].get_pixmap(clip=fitz.Rect(40, 170, 240, 207)).samples) < 100
        layout()
    p.click('#reset')
    with fitz.open() as doc:
        doc.new_page()
        load(doc.tobytes())
    p.select_option('#mode', 'small')
    idle()
    action('run')
    expect(link).to_be_hidden()
    assert 'No saving' in p.inner_text('#result')
    print('Compression passed', flush=True)

    visit('redact-pdf')
    load(source)
    expect(run).to_be_disabled()
    marks = p.locator('#marks')
    expect(p.locator('#count')).to_have_attribute('role', 'status')
    for key in ('Enter','Shift+ArrowRight','Enter'):
        marks.press(key)
    expect(p.locator('#feedback')).to_contain_text('No mark added')
    expect(run).to_be_disabled()
    marks.scroll_into_view_if_needed()
    r = marks.bounding_box()
    p.mouse.move(r['x']+r['width']*.07, r['y']+r['height']*.15)
    p.mouse.down()
    p.mouse.move(r['x']+r['width']*.75, r['y']+r['height']*.27)
    p.mouse.up()
    expect(run).to_be_enabled()
    action('next')
    assert p.inner_text('#count').startswith('0 on this page')
    for key in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
        marks.press(key)
    assert '2 marked' in p.inner_text('#count')
    p.locator('#undo').press('Enter')
    expect(marks).to_be_focused()
    assert '1 marked' in p.inner_text('#count')
    action('prev')
    action('run')
    path = save('redacted.pdf')
    with fitz.open(path) as doc:
        assert len(doc) == 2 and doc[1].rect == fitz.Rect(0, 0, 480, 400)
        assert not doc.get_toc() and doc.embfile_count() == 0
        assert 'SECRET' not in str(doc.metadata) and b'SECRET' not in path.read_bytes()
        for page in doc:
            assert not page.get_text() and not page.get_links() and not list(page.annots())
            assert len(page.get_images()) == 1
        # Check the raw embedded pixels too. A black rectangle drawn over an intact scan would fail.
        image = fitz.Pixmap(doc, doc[0].get_images()[0][0])
        assert all(image.pixel(x, y) == (0, 0, 0) for x in range(65, 580, 3) for y in range(150, 249, 3))
        assert min(doc[0].get_pixmap(clip=fitz.Rect(40, 170, 240, 207)).samples) < 100
        assert doc[0].get_pixmap().pixel(45, 95) == (0, 0, 0)
    layout()
    p.locator('#erase').press('Enter')
    expect(marks).to_be_focused()
    expect(link).to_be_hidden()
    expect(run).to_be_disabled()
    p.click('#reset')
    # Check an image-only source at 200% zoom, after panning and drawing in reverse.
    load(scans)
    p.select_option('#zoom', '2')
    action('pan')
    p.emulate_media(color_scheme='dark')
    expect(p.locator('#pan')).to_have_css('color', 'rgb(16, 25, 55)')
    marks.click()
    expect(run).to_be_disabled()
    action('pan')
    p.locator('#scroll').evaluate('e => e.scrollTo(70, 90)')
    r = marks.bounding_box()
    p.mouse.move(r['x']+r['width']*.55, r['y']+r['height']*.27)
    p.mouse.down()
    p.mouse.move(r['x']+r['width']*.095, r['y']+r['height']*.15)
    p.mouse.up()
    action('run')
    with fitz.open(save('redacted.pdf')) as doc:
        image = fitz.Pixmap(doc, doc[0].get_images()[0][0])
        assert len(doc[0].get_images()) == 1 and image.width == 800
        assert all(image.pixel(x, y) == (0, 0, 0) for x in range(90, 410, 4) for y in range(160, 238, 4))
        assert min(doc[1].get_pixmap(clip=fitz.Rect(50, 90, 200, 110)).samples) < 100
    p.click('#reset')
    print('Redaction passed', flush=True)

    visit('pdf-ocr')
    load(scans)
    action('run')
    assert '12345' in p.input_value('#words')
    expect(p.locator('#words')).to_be_focused()
    p.fill('#words', 'Corrected 000142')
    action('next')
    assert '12345' in p.input_value('#words')
    p.fill('#words', 'Second page')
    action('prev')
    assert p.input_value('#words') == 'Corrected 000142'
    path = save('recognised-text.txt')
    assert path.read_text(encoding='utf8') == 'Corrected 000142\n\n\f\n\nSecond page'
    layout()
    p.click('#reset')
    load(b'not an image', 'test.png', '', error='JPG or PNG')
    for fmt in ('png', 'jpeg'):
        load(pix.tobytes(fmt), 'scan.'+fmt, '')
        p.click('#reset')
        load(pix.tobytes(fmt), 'scan.'+fmt, 'image/'+fmt)
        action('run')
        assert '12345' in p.input_value('#words')
        p.fill('#words', '')
        expect(link).to_be_hidden()
        p.click('#reset')
    # A page that fails must not lose the pages already read.
    p.evaluate('''() => {
        const Original = Worker;
        window.sent = 0;
        window.Worker = class extends Original {
            postMessage(data, transfer) {
                if (++window.sent === 2) this.onmessage({data:{error:true}});
                else super.postMessage(data, transfer);
            }
        };
    }''')
    load(scans)
    p.click('#run')
    expect(p.locator('#feedback')).to_contain_text('Could not read page 2. Earlier pages are kept. Choose Read text', timeout=60000)
    expect(link).to_be_hidden()
    action('run')
    assert p.evaluate('window.sent') == 3
    assert save('recognised-text.txt').read_text(encoding='utf8').count('\f') == 1
    p.click('#reset')
    load(scans)
    p.evaluate("document.getElementById('run').click(); document.getElementById('reset').click()")
    expect(link).to_be_hidden()
    expect(p.locator('#start')).to_be_visible()
    assert not p.input_value('#words') and not p.evaluate('localStorage.length')
    assert not errors and not network, (errors, network)
    print('Offline OCR, edits, page order, PDF, JPG, PNG, cancellation, layouts and isolation passed')
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        check(browser, Path(tmp))
        browser.close()
