"""Offline checks for the advanced PDF workflows and actual downloaded files."""
import re

import cv2
import fitz
import numpy as np
from playwright.sync_api import sync_playwright, expect

from pdf_tools import ROOT, fixture

BUNDLE = 'pdf-bundle-builder'
BOOKMARKS = 'add-bookmarks-to-pdf'
FILL = 'fill-pdf-form'
QR = 'add-qr-code-to-pdf'


def as_pdf(doc):
    return dict(name='external.pdf', mimeType='application/pdf', buffer=doc.tobytes())


def destinations(doc, sheet):
    # PyMuPDF may report a Fit target as a one-based string or zero-based integer.
    # Resolve the page object in the link itself to check the actual destination.
    pages = {doc.page_xref(i):i for i in range(len(doc))}
    for link in doc[sheet].get_links():
        dest = doc.xref_get_key(link['xref'],'Dest')[1]
        yield pages[int(re.search(r'(\d+)\s+0\s+R\s*/Fit', dest)[1])]


def read_code(page):
    pix = page.get_pixmap(matrix=fitz.Matrix(3,3), colorspace=fitz.csGRAY)
    pixels = np.frombuffer(pix.samples, dtype=np.uint8).reshape(pix.height, pix.width)
    return cv2.QRCodeDetector().detectAndDecode(pixels)[0]


def test(browser):
    p = browser.new_page(viewport={'width':1280,'height':850}, reduced_motion='reduce')
    p.context.set_offline(True)
    p.set_default_timeout(7000)
    errors = []
    p.on('request', lambda req: errors.append(req.url) if not req.url.startswith(('file:','blob:','data:')) else None)
    p.on('pageerror',lambda e: errors.append(str(e)))
    p.on('console',lambda msg: errors.append(msg.text) if msg.type=='error' else None)

    def go(slug):
        p.goto((ROOT/slug/'index.html').as_uri())

    def download():
        try:
            with p.expect_download() as event:
                p.click('#download')
            return fitz.open(stream=event.value.path().read_bytes(), filetype='pdf')
        except Exception:
            print('Download failed',p.url,p.locator('#feedback').text_content(),p.locator('#result').text_content())
            raise

    def layout():
        for width in [320,390,768,1280]:
            p.set_viewport_size(dict(width=width,height=830))
            bad = p.evaluate("""() => [...document.querySelectorAll('main,.topbar,.intro,.settings,.pdf-heading,.selection,#pages,.page-actions,.page-title,.form-entry,.export')].filter(
              el=>el.scrollWidth>el.clientWidth+2 || el.getBoundingClientRect().right>innerWidth+2).map(el=>el.id||el.className)""")
            assert not bad,(p.url,width,bad)

    for slug in [BUNDLE, BOOKMARKS, QR, FILL]:
        go(slug)
        layout()
        p.click('#sample')
        expect(p.locator('#download')).to_be_enabled()
        layout()
        p.click('#theme')
        p.click('#preview-output')
        expect(p.locator('.output-preview canvas')).to_be_visible()
        if slug!=FILL:
            total = 4 if slug==BUNDLE else 3
            expect(p.locator('.output-preview strong')).to_have_text(f'1 of {total}')
            p.locator('.output-preview button').nth(1).click()
            expect(p.locator('.output-preview canvas')).to_be_visible()
            expect(p.locator('.output-preview strong')).to_have_text(f'2 of {total}')
        p.keyboard.press('Escape')
        expect(p.locator('#preview-output')).to_be_focused()
        out = download()
        if slug == BUNDLE:
            assert out.get_toc()==[[1,'Contents',1],[1,'Quarterly report',2],[1,'Invoice',4]]
            assert list(destinations(out,0))==[1,3]
        if slug == BOOKMARKS:
            assert out.get_toc()==[[1,'Quarterly report',1],[1,'Invoice',3]]
        if slug == QR:
            assert read_code(out[0])=='https://removepaper.com/tools/'
        if slug == FILL:
            assert not list(out[0].widgets()) and 'Example Services' in out[0].get_text()
        p.click('#reset')
        expect(p.locator('#organiser')).to_be_hidden()
        assert not p.locator('.form-entry, .page-title').count()
        assert not errors,errors
        print(slug,'sample, preview, layout and export OK',flush=True)

    # An external PDF with all rotations, a nonzero crop origin and a blank separator.
    original = fitz.open()
    for angle in [0,90,180,270]:
        page = original.new_page(width=420,height=580)
        page.insert_text((70,100),f'Original {angle}')
        page.insert_text((90,560),'OUTSIDE CROP')
        page.set_cropbox(fitz.Rect(15,20,405,540))
        page.set_rotation(angle)
    original.new_page()
    go(BUNDLE)
    p.set_input_files('#files',as_pdf(original))
    titles=p.locator('.page-title input')
    expect(titles).to_have_count(5)
    p.fill('#bundle-title','Annual review')
    expect(p.locator('#result')).to_contain_text('remove source links and annotations')
    titles.first.fill('')
    expect(p.locator('#download')).to_be_disabled()
    for i in range(5):
        titles.nth(i).fill('Annexure '+str(i+1))
    out=download()
    assert len(out)==6 and out.metadata['title']=='Annual review'
    assert list(destinations(out,0))==list(range(1,6))
    for i in range(5):
        page=out[i+1]
        assert abs(page.rect.height-original[i].rect.height-30)<.1
        if i<4:
            assert f'Original {i*90}' in page.get_text()
            assert 'OUTSIDE CROP' not in page.get_text()
        label=page.search_for('Page '+str(i+2))[0]*page.rotation_matrix
        assert page.rect.height-30<label.y0<label.y1<page.rect.height
    p.select_option('#page-format',label='Keep original page size')
    expect(p.locator('#result')).not_to_contain_text('remove source links and annotations')
    out=download()
    assert all(out[i+1].rect==original[i].rect for i in range(5))
    p.set_input_files('#files',fixture('more','M'*15))
    expect(titles).to_have_count(20)
    for i in range(5,20):
        titles.nth(i).fill('Item '+str(i+1))
    out=download()
    assert len(out)==22 and len(out.get_toc())==21
    assert list(destinations(out,1))==[20,21]
    assert out.get_toc()[-1]==[1,'Item 20',22]
    print('Bundle links, numbered margins, rotations, clipping, second contents sheet OK',flush=True)

    go(BOOKMARKS)
    p.set_input_files('#files',[fixture('first','AB'),fixture('second','C')])
    expect(titles).to_have_count(3)
    p.click('#use-names')
    titles.nth(1).fill('Résumé ②')
    p.locator('[data-action=right]').first.click()
    out=download()
    assert out.get_toc()==[[1,'Résumé ②',1],[1,'first',2],[1,'second',3]]
    assert 'B' in out[0].get_text()
    p.fill('#ranges','1')
    p.click('#remove')
    assert download().get_toc()==[[1,'first',1],[1,'second',2]]
    p.click('#undo')
    assert download().get_toc()==out.get_toc()
    print('Bookmark destinations follow reordering, removal and Undo',flush=True)

    go(QR)
    p.set_input_files('#files',fixture('codes','AB'))
    expect(p.locator('#download')).to_be_disabled()
    expect(p.locator('#qr-text')).to_be_visible()
    p.fill('#qr-text','a'*241)
    expect(p.locator('#qr-size')).to_contain_text('241 / 240')
    expect(p.locator('#download')).to_be_disabled()
    p.fill('#qr-text','文'*100)
    expect(p.locator('#download')).to_be_disabled()
    p.fill('#qr-text','INV-2026-058')
    p.select_option('#position',label='Top left')
    p.fill('#ranges','2')
    p.select_option('#output','apply')
    out=download()
    assert len(out)==2 and not out[0].get_images()
    assert read_code(out[1])=='INV-2026-058'
    rect=fitz.Rect(out[1].get_image_info()[0]['bbox'])*out[1].rotation_matrix
    assert abs(rect.x0-18)<.1 and abs(rect.y0-18)<.1
    p.fill('#qr-width','0')
    expect(p.locator('#download')).to_be_disabled()
    print('Independent QR decode, selection and rotation OK',flush=True)

    go(FILL)
    p.click('#sample')
    organisation=p.locator('#form-fields input').first
    organisation.fill('')
    expect(p.locator('#download')).to_be_disabled()
    p.click('#view-original')
    expect(p.locator('.output-preview canvas')).to_be_visible()
    p.keyboard.press('Escape')
    expect(p.locator('#view-original')).to_be_focused()
    expect(organisation).to_have_value('')
    organisation.fill('Synthetic & Co')
    p.locator('#form-fields select').select_option(label='July to September')
    p.locator('#form-fields input[type=checkbox]').check()
    p.select_option('#form-format',label='Editable PDF')
    edited=download()
    fields={w.field_name:w.field_value for w in edited[0].widgets()}
    assert fields['Organisation']=='Synthetic & Co' and fields['Period']=='July to September'
    assert fields['Include supporting documents']=='Yes',fields
    p.select_option('#form-format',label='Flattened PDF')
    flat=download()
    assert not list(flat[0].widgets())
    assert 'Synthetic & Co' in flat[0].get_text() and 'July to September' in flat[0].get_text()
    p.click('#restore-fields')
    expect(organisation).to_have_value('Example Services')
    expect(p.locator('#form-fields input[type=checkbox]')).not_to_be_checked()
    p.set_input_files('#files',fixture('plain','AB'))
    expect(p.locator('#feedback')).to_contain_text('AcroForm')
    expect(organisation).to_have_value('Example Services')
    external=fitz.open()
    page=external.new_page()
    field=fitz.Widget()
    field.field_name='Reference'
    field.field_type=fitz.PDF_WIDGET_TYPE_TEXT
    field.text_maxlen=8
    field.text_fontsize=14
    field.rect=fitz.Rect(80,80,300,105)
    page.add_widget(field)
    p.set_input_files('#files',as_pdf(external))
    expect(p.locator('.form-entry')).to_have_count(1)
    organisation.fill('123456789')
    expect(p.locator('#download')).to_be_disabled()
    organisation.fill('ID000001')
    output=download()
    assert 'ID000001' in output[0].get_text() and not list(output[0].widgets())
    external.xref_set_key(next(page.widgets()).xref, 'F', '2')
    p.set_input_files('#files',as_pdf(external))
    expect(p.locator('#feedback')).to_contain_text('hidden')
    expect(organisation).to_have_value('ID000001')
    p.set_input_files('#files',fixture('private','X',protected=True))
    expect(p.locator('#feedback')).to_contain_text('protected')
    expect(organisation).to_have_value('ID000001')
    assert p.evaluate('localStorage.length===0 && Object.keys(sessionStorage).every(k=>k==="rp-theme")')
    assert not errors,errors
    print('Editable and flattened output, restored fields, replacement and field limits OK',flush=True)
    p.route('**/document-tools.js', lambda route: route.abort())
    go(BOOKMARKS)
    expect(p.locator('#feedback')).to_contain_text('could not load')
    expect(p.locator('#choose')).to_be_disabled()
    expect(p.locator('#sample')).to_be_disabled()
    expect(p.locator('#download')).to_have_count(0)
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
