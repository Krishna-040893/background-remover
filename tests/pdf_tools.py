"""Run with python tests/pdf_tools.py. Only synthetic PDFs and locally fulfilled requests."""
import mimetypes
from pathlib import Path
import re
import zipfile
from urllib.parse import urlsplit

import fitz
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
BASE = 'https://local.test/removepaper/'
ROUTES = ['merge-pdf', 'split-pdf', 'rotate-pdf', 'reorder-pdf', 'extract-pdf-pages', 'delete-pdf-pages']


def fixture(name, labels, protected=False, padding=0):
    doc = fitz.open()
    for label in labels:
        page = doc.new_page(width=350 + ord(label), height=610)
        page.insert_text((24, 100), label, fontsize=28)
        if label == 'B':
            page.set_rotation(90)
    opts = dict(encryption=fitz.PDF_ENCRYPT_AES_256, owner_pw="owner", user_pw="test") if protected else {}
    content = doc.tobytes(**opts)
    if padding:
        content = content.replace(b'%%EOF', b'%' + b' ' * padding + b'\n%%EOF')
    return {'name': name + '.pdf', 'mimeType': 'application/pdf', 'buffer': content}


def inspect(data):
    with fitz.open(stream=data, filetype='pdf') as doc:
        return [(p.get_text().strip(), p.rotation) for p in doc]


def test(browser):
    page = browser.new_page(reduced_motion='reduce', viewport=dict(width=1280, height=850))
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)

    def respond(route):
        req = route.request
        url = urlsplit(req.url)
        path = ROOT / url.path.removeprefix('/removepaper/')
        if path.is_dir():
            path /= 'index.html'
        if (req.method != 'GET' or not req.url.startswith(BASE) or url.query or
                path.suffix not in {'.js','.html','.css','.woff2','.svg','.png'} or
                not path.resolve().is_relative_to(ROOT) or not path.is_file()):
            errors.append(req.url)
            route.abort()
        else:
            mime = 'text/javascript' if path.suffix == '.js' else mimetypes.guess_type(path.name)[0]
            route.fulfill(path=path, content_type=mime)

    page.route('**/*', respond)
    files = [fixture('first', 'AB'), fixture('second', 'CD')]
    expected = [('A', 0), ('B', 90), ('C', 0), ('D', 0)]

    def download():
        with page.expect_download() as result:
            page.click('#download')
        item = result.value
        if item.suggested_filename.endswith('.zip'):
            with zipfile.ZipFile(item.path()) as archive:
                return [inspect(archive.read(n)) for n in sorted(archive.namelist())]
        return inspect(item.path().read_bytes())

    def width(w):
        page.set_viewport_size({'width': w, 'height': 800})
        assert page.evaluate("""() => {
            const elements = [...document.querySelectorAll('.topbar, .tabs, .utilities, .selection, .export, .pick-page, main')];
            return elements.every(el => el.scrollWidth <= el.clientWidth + 2 && el.getBoundingClientRect().right <= innerWidth + 1);
        }"""), (page.url, w)

    for route in ['tools', '', 'signature-background-remover', 'signature-resizer', 'stamp-background-remover', 'privacy', 'terms']:
        page.goto(BASE + (route + '/' if route else ''))
        expect(page.locator('.all-tools')).to_be_visible()
        if route == 'tools':
            expect(page.locator('.tool-grid a')).to_have_count(74)
            for term, slug in [('annexure','pdf-bundle-builder'),('acroform','fill-pdf-form'),
                               ('qrcode','add-qr-code-to-pdf'),('chapters','add-bookmarks-to-pdf')]:
                page.fill('#find-tool',term)
                expect(page.locator('.tool-grid a:visible')).to_have_attribute('href','../'+slug+'/')
            page.fill('#find-tool', 'pdf excel')
            expect(page.locator('.tool-grid a:visible')).to_have_count(1)
            expect(page.locator('.tool-grid a:visible')).to_have_attribute('href', '../pdf-to-excel/')
            page.fill('#find-tool', 'nothing matches')
            expect(page.locator('#no-matches')).to_be_visible()
            page.fill('#find-tool', '')
            expect(page.locator('.tool-grid a:visible')).to_have_count(74)
            expect(page.locator('.practice a')).to_have_attribute('rel', 'noopener noreferrer')
        if route in ['signature-background-remover', 'signature-resizer', 'stamp-background-remover']:
            page.click('.demo')
            expect(page.locator('body')).to_have_class(re.compile('editing'))
        for w in [320, 390, 831, 1180]:
            width(w)
    for index, route in enumerate(ROUTES):
        width(1280)
        page.goto(BASE + route + '/')
        width(320)
        width(1280)
        page.set_input_files('#files', files)
        expect(page.locator('#pages canvas')).to_have_count(4)
        if index == 0:
            assert download() == expected
            page.set_input_files('#files', fixture('another', 'E'))
            expect(page.locator('#pages li')).to_have_count(5)
            page.click('#undo')
            expect(page.locator('#pages li')).to_have_count(4)
        elif index == 1:
            assert download() == [[v] for v in expected]
            page.fill('#cuts', '3, 2')
            expect(page.locator('#download')).to_be_disabled()
            page.fill('#cuts', '2')
            page.fill('#ranges','1')
            page.click('#rotate')
            page.click('#undo')
            expect(page.locator('#ranges')).to_have_value('1')
            expect(page.locator('#cuts')).to_have_value('2')
            assert download() == [expected[:2], expected[2:]]
            page.fill('#ranges','4')
            page.click('#remove')
            assert download() == [expected[:2], expected[2:3]]
            page.click('#undo')
            page.fill('#ranges','1')
            page.click('#remove')
            assert download() == [expected[1:2], expected[2:]]
            page.click('#undo')
            page.fill('#ranges','1,2')
            page.click('#remove')
            expect(page.locator('#download')).to_be_disabled()
            page.click('#undo')
            page.click('#rotate')
            page.fill('#cuts','1')
            page.click('#undo')
            assert download() == [expected[:1],expected[1:]]
        elif index == 2:
            page.fill('#ranges', '1-2, 4')
            page.click('#rotate')
            assert download() == [('A', 90), ('B', 180), ('C', 0), ('D', 90)]
            page.click('#undo')
            assert download() == expected
        elif index == 3:
            page.locator('[data-action=right]').first.press('Enter')
            assert download() == [expected[1], expected[0], *expected[2:]]
            page.drag_and_drop('#pages li:first-child', '#pages li:last-child')
            assert download() == [expected[0], *expected[2:], expected[1]]
        elif index == 4:
            expect(page.locator('#download')).to_be_disabled()
            page.fill('#ranges', '3-8')
            expect(page.locator('#download')).to_be_disabled()
            page.fill('#ranges', '2, 4')
            assert download() == expected[1::2]
        else:
            expect(page.locator('#output option[value=selected]')).to_have_count(0)
            page.click('#select-all')
            expect(page.locator('#remove')).to_be_disabled()
            page.click('#select-all')
            page.locator('.pick-page').first.click()
            expect(page.locator('#download')).to_be_disabled()
            expect(page.locator('#result')).to_contain_text('Remove')
            page.click('#remove')
            assert download() == expected[1:]
            page.click('#undo')
            expect(page.locator('#download')).to_be_disabled()
            page.fill('#ranges','')
            assert download() == expected
        page.click('#theme')
        for w in [320, 375, 768, 940]:
            width(w)
        page.click('#reset')
        expect(page.locator('#pages li')).to_have_count(0)
        print(route, 'OK', flush=True)

    page.set_input_files('#files', fixture('private', 'A', protected=True))
    expect(page.locator('#feedback')).to_contain_text('This PDF is protected')
    expect(page.locator('#feedback a')).to_have_attribute('href','../unlock-pdf/')
    page.set_input_files('#files', [files[0], dict(files[1], buffer=b'bad file')])
    expect(page.locator('#feedback')).to_contain_text('Could not read')
    expect(page.locator('#pages li')).to_have_count(0)
    page.set_input_files('#files', fixture('large', 'AB', padding=5300000))
    expect(page.locator('#pages canvas')).to_have_count(2)
    assert download() == expected[:2]
    page.set_input_files('#files', fixture('long', 'A' * 199))
    expect(page.locator('#feedback')).to_contain_text('200 pages')
    assert download() == expected[:2]
    page.click('#reset')
    page.set_input_files('#files', [fixture('sheet-' + ch, ch) for ch in 'ABCDEFGH'])
    expect(page.locator('#pages canvas')).to_have_count(8)
    assert len(page.workers) == 1
    page.fill('#ranges', '2-7')
    page.click('#remove')
    page.locator('[data-action=right]').first.click()
    page.locator('[data-action=turn]').first.click()
    assert download() == [('H', 90), ('A', 0)]
    page.click('#reset')
    page.click('#sample')
    expect(page.locator('#pages canvas')).to_have_count(3)
    page.set_input_files('#files', files)
    expect(page.locator('#pages canvas')).to_have_count(4)
    assert download() == expected
    page.goto(BASE + 'add-page-numbers/')
    page.click('#sample')
    page.click('#preview-output')
    expect(page.locator('.output-preview canvas')).to_be_visible()
    page.locator('.output-preview .btn').click()
    assert 'Quarterly report' in download()[0][0]
    page.goto(BASE + 'pdf-to-excel/')
    page.click('#sample')
    page.click('#review')
    expect(page.locator('.workbook [aria-label="A2"]')).to_have_value('001')
    page.locator('.workbook .btn').click()
    page.unroute_all()
    page.goto((ROOT / 'tools/index.html').as_uri())
    page.locator('.tool-grid a[href*="/merge-pdf/"]').click()
    page.click('#sample')
    expect(page.locator('#pages canvas')).to_have_count(3)
    assert len(download()) == 3
    assert not errors, errors[:5]
    print('Directory, existing tools, screen widths, errors, large files, direct file access and local-only requests OK')
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
