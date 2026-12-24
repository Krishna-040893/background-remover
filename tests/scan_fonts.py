"""Font failures, damaged and intact Type 1 programs, and supported TrueType / Type 3 controls."""
import re
from io import BytesIO
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

import fitz
import reportlab
from PIL import Image
from playwright.sync_api import expect, sync_playwright
from reportlab.pdfbase import pdfmetrics
from reportlab.pdfgen.canvas import Canvas

from scan_resources import ROOT, local_page, page_tree


def embedded_truetype():
    from reportlab.pdfbase.ttfonts import TTFont
    vera = Path(reportlab.__file__).parent / 'fonts' / 'Vera.ttf'
    pdfmetrics.registerFont(TTFont('TestEmbedded', str(vera)))
    data = BytesIO()
    canvas = Canvas(data, pagesize=(360, 380))
    canvas.setFont('TestEmbedded', 32)
    canvas.drawString(25, 220, 'Invoice 12345')
    canvas.save()
    return data.getvalue()


def type1_files(doc):
    found = [x for x in range(1, doc.xref_length()) if doc.xref_is_stream(x) and b'eexec' in (doc.xref_stream(x) or b'')]
    assert found, 'no Type 1 font'
    return found


def obsolete_command(data):
    """Add the ignored Type 1 command 15 after the width of every character."""
    def crypt(raw, key, decrypting):
        out = bytearray()
        for byte in raw:
            out.append(byte ^ key >> 8)
            key = ((byte if decrypting else out[-1]) + key) * 52845 + 22719 & 65535
        return bytes(out)

    def extend(match):
        program = crypt(match[3], 4330, True)
        at = 4
        while program[at] >= 32:
            at += 1 if program[at] < 247 else 2 if program[at] < 255 else 5
        assert program[at] == 13
        program = crypt(program[:at+1] + bytes((139, 139, 15)) + program[at+1:], 4330, False)
        return match[1] + str(len(program)).encode() + match[2] + program

    with fitz.open(stream=data, filetype='pdf') as doc:
        for file in type1_files(doc):
            font = doc.xref_stream(file)
            start = font.index(b'eexec') + 6
            private = crypt(font[start:], 55665, True)
            at = private.index(b'/CharStrings')
            head, rest, changed = private[:at], private[at:], b''
            while found := re.search(rb'(/\S+ )(\d+)( (?:RD|-\|) )', rest):
                end = found.end() + int(found[2])
                part = (None, found[1], found[3], rest[found.end():end])
                changed += rest[:found.start()] + extend(part)
                rest = rest[end:]
            assert changed
            doc.update_stream(file, font[:start] + crypt(head + changed + rest, 55665, False))
            doc.xref_set_key(file, 'Length1', str(start))
        return doc.tobytes()


def cases():
    with ZipFile(ROOT/'tests/fixtures/scans/font-cases.zip') as z:
        files = {Path(name).stem: z.read(name) for name in z.namelist()}
    with ZipFile(ROOT/'tests/fixtures/scans/font-partial.zip') as z:
        files.update({Path(name).stem: z.read(name) for name in z.namelist()})
    with ZipFile(ROOT/'tests/fixtures/scans/font-integrity.zip') as z:
        files.update({Path(name).stem: z.read(name) for name in z.namelist()})
    files['obsolete-command'] = obsolete_command(files['t1-valid'])
    # A damaged font matrix can shrink every character to nothing.
    with fitz.open(stream=files['t1-valid'], filetype='pdf') as doc:
        file = type1_files(doc)[0]
        font = doc.xref_stream(file)
        assert b'0.001' in font
        doc.update_stream(file, font.replace(b'0.001', b'0.0$1', 1))
        files['damaged-matrix'] = doc.tobytes()
    # A referenced glyph absent from CharProcs cannot trigger a decoding error.
    with fitz.open(stream=files['type3-digits-ok'], filetype='pdf') as doc:
        resources = int(doc.xref_get_key(doc[1].xref, 'Resources')[1].split()[0])
        glyph = doc.xref_get_key(resources, 'Font/T3/CharProcs/d7')[1]
        dictionary = doc.xref_object(resources)
        assert '/d7 '+glyph in dictionary
        doc.update_object(resources, dictionary.replace('/d7 '+glyph, ''))
        files['missing-glyph'] = doc.tobytes()
    with fitz.open(stream=files['type3-digits-ok'], filetype='pdf') as doc:
        # A valid gap between Type 3 digits and an entire blank page.
        ref = doc[1].get_contents()[-1]
        doc.update_stream(ref, doc.xref_stream(ref).replace(b'(777)', b'(7 77)'))
        with fitz.open(stream=embedded_truetype(), filetype='pdf') as font:
            doc.insert_pdf(font)
        doc.new_page(width=360, height=380)
        files['control'] = doc.tobytes()
    with fitz.open(stream=files['t3_valid_code1_space'], filetype='pdf') as doc:
        # Publishers use push buttons with no drawing or value as tooltips.
        ref = doc.get_new_xref()
        doc.update_object(ref, '<</Type/Annot/Subtype/Widget/FT/Btn/Ff 65536/T(tip)/TU(Glossary)/Rect[10 10 60 30]>>')
        doc.xref_set_key(doc[0].xref, 'Annots', f'[{ref} 0 R]')
        files['tooltip-button'] = doc.tobytes()
    return files


def check(browser, hosted, folder, files):
    p, errors = local_page(browser, hosted)
    p.set_default_navigation_timeout(60000)
    downloads = []
    p.on('download', lambda d: downloads.append(d))
    link = p.locator('#download')
    failure = 'Page 2 could not be rendered completely'
    broken = ('corrupt-type1-fontfile', 'corrupt-type1-helvetica-fontfile', 'type3-broken',
              'type3-broken-charproc', 'type3-digits-broken', 'missing-glyph', 'invisible-missing-font',
              't1_truncated_after_grave', 't1_truncated_partial_digits', 't1-bitflip-60',
              't1-trunc-55', 't1-trunc-after-two', 't1-trunc-after-zero', 't3_missing_at_code32', 'damaged-matrix')

    # Intact Type 1 programs must render. Every damaged one must be refused.
    intact = ('t1-valid', 'three-last-valid', 't1_symbolic_builtin_code1_space_valid')
    with ZipFile(ROOT/'tests/fixtures/scans/font-integrity.zip') as z:
        broken += tuple(Path(n).stem for n in z.namelist() if not n.startswith('ok-') and Path(n).stem not in intact)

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
        p.locator('#desk[aria-busy]').wait_for(state='detached', timeout=90000)

    def validate(pages):
        assert len(pages) == 5
        assert pages[1].crop((15, 190, 160, 250)).getextrema()[0] < 100
        assert pages[3].crop((20, 110, 330, 200)).getextrema()[0] < 100
        assert pages[4].getextrema() == (255, 255)

    for slug in ('compress-pdf', 'redact-pdf', 'pdf-ocr'):
        visit(slug)
        for mode in (('balanced', 'small') if slug == 'compress-pdf' else (slug,)):
            for kind in (*broken, 'control'):
                load(files[kind])
                expect(p.locator('#desk')).to_be_visible()
                idle()
                if slug == 'compress-pdf':
                    p.select_option('#mode', mode)
                    idle()
                if slug == 'redact-pdf':
                    for key in ('Enter', 'Shift+ArrowRight', 'Shift+ArrowDown', 'Enter'):
                        p.locator('#marks').press(key)
                for _ in range(2 if kind == 'type3-digits-broken' else 1):
                    p.click('#run')
                    idle()
                    if kind != 'control':
                        assert failure in p.inner_text('#feedback'), (mode, kind, p.inner_text('#result'), p.inner_text('#feedback'))
                        assert not link.get_attribute('href') and not p.inner_text('#result').strip()
                        if slug == 'pdf-ocr':
                            expect(p.locator('#transcript')).to_be_hidden()
                if kind == 'control':
                    if slug == 'pdf-ocr':
                        sections = save('control.txt').read_text(encoding='utf8').split('\f')
                        assert len(sections) == 5 and '12345' in sections[1] and not sections[4].strip()
                    else:
                        with fitz.open(save(mode+'.pdf')) as result:
                            validate([page.get_pixmap(colorspace=fitz.csGRAY).pil_image() for page in result])
                p.click('#reset')
            print('https' if hosted else 'file', mode, 'fonts passed', flush=True)

    visit('pdf-to-images')
    for data in (files['count-missing'], page_tree(1, 2), page_tree(9, 2), page_tree(2, 4), page_tree(2, 1)):
        load(data)
        expect(p.locator('#feedback.problem')).to_contain_text('page count is inconsistent')
        expect(p.locator('.sheet')).to_have_count(0)
    for kind in (*broken, 'control'):
        visit('pdf-to-images')
        load(files[kind])
        p.select_option('#resolution', label='72 dpi')
        if kind == 'control':
            with ZipFile(save('images.zip')) as z:
                validate([Image.open(BytesIO(z.read(f))).convert('L') for f in sorted(z.namelist())])
            continue
        expect(p.locator('.sheet').nth(1)).to_have_text('Preview unavailable')
        p.click('#preview-output')
        p.click('dialog button:has-text("Next")')
        expect(p.locator('dialog section')).to_contain_text('sample.pdf · '+failure)
        p.click('dialog button:has-text("Close")')
        link.click()
        expect(p.locator('#result')).to_contain_text(failure)
    visit('pdf-to-images')
    p.set_input_files('#files', [dict(name='scan.pdf', mimeType='application/pdf', buffer=files[k])
                                 for k in ('tree-indirect-type', 'three-last-trunc-q1')])
    expect(p.locator('.sheet')).to_have_count(6)
    link.click()
    expect(p.locator('#result')).to_contain_text('File 2 · scan.pdf · '+failure)
    assert len(downloads) == 5 and not errors, (len(downloads), errors)
    for slug in ('compress-pdf', 'pdf-to-images'):
        for kind in ('ok-32-figurespace', 'ok-32-uni0020', 't3_valid_code1_space', 't3_valid_nbsp_space',
                     't3_unused_broken_charproc', 'tree-indirect-type', 'tooltip-button', 'obsolete-command', *intact):
            visit(slug)
            load(files[kind])
            if slug == 'compress-pdf':
                expect(p.locator('#desk')).to_be_visible()
                idle()
                p.select_option('#mode', 'balanced')
                idle()
                p.click('#run')
                idle()
                assert not p.locator('#feedback.error').count(), (kind, p.inner_text('#feedback'))
            else:
                p.select_option('#resolution', label='72 dpi')
                with ZipFile(save('valid.zip')) as z:
                    assert len(z.namelist()) == 3
                    image = Image.open(BytesIO(z.read(sorted(z.namelist())[1]))).convert('L')
                    assert image.getextrema()[0] < 150, kind
                    if kind.startswith('t3_'):
                        second = {'t3_valid_code1_space': 68, 't3_valid_nbsp_space': 83}.get(kind, 54)
                        for x in (25, second, second+29):
                            assert image.crop((x, 190, x+28, 242)).getextrema()[0] < 120, kind
                    if kind.startswith('ok-32'):
                        assert image.crop((20, 190, 150, 245)).getextrema()[0] < 120, kind
    assert not errors, errors
    print('Image previews, page counts, ZIP and failed exports passed', flush=True)
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw, TemporaryDirectory() as tmp:
        browser = pw.chromium.launch(channel='msedge')
        files = cases()
        for hosted in (False, True):
            check(browser, hosted, Path(tmp), files)
        browser.close()
