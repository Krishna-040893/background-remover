"""Synthetic PDF download, field and editor regressions for Phase 5.5."""
import re
import zipfile

import fitz
from playwright.sync_api import expect, sync_playwright

from document_tools import ROOT, as_pdf, BOOKMARKS, BUNDLE, QR, FILL, read_code


def check_pdf(doc, *absent):
    pages = {p.xref for p in doc}
    objects = []
    for i in range(1,doc.xref_length()):
        try:
            doc.xref_get_key(i,'Type')
        except fitz.mupdf.FzErrorFormat as e:
            # Pruning discarded drawings and annotations leaves unused object numbers.
            if 'cannot find object in xref' not in str(e):
                raise
        else:
            objects.append(i)
    assert {i for i in objects if doc.xref_get_key(i,'Type')[1]=='/Page'} == pages
    for i in objects:
        data = doc.xref_object(i).encode() + (doc.xref_stream(i) or b'')
        for text in absent:
            for value in [text.encode(), text.encode('utf-16-be')]:
                assert value not in data and value.hex().encode() not in data.lower(), (text, i)


def widget(doc, field_type, title, value='', options=None, height=30):
    page = doc[0]
    y = 40 + 70 * len(list(page.widgets()))
    w = fitz.Widget()
    w.field_name = title
    w.field_type = field_type
    w.rect = fitz.Rect(55,y,225,y+height)
    w.text_fontsize = 12
    if options:
        w.choice_values = options
    w.field_value = value
    page.add_widget(w)
    return list(page.widgets())[-1].xref


def blank():
    doc = fitz.open()
    doc.new_page()
    return doc



def shared_pages(inherited):
    """All pages can see every drawing. Only page two actually uses the private ones."""
    doc = fitz.open()
    for _ in range(3):
        doc.new_page()
    doc[0].insert_text((65,130),'KEEP11')
    doc[2].insert_text((65,130),'LAST33')
    detail = blank()
    detail[0].insert_text((65,130),'OMIT22')
    doc[1].show_pdf_page(doc[1].rect,detail,0)
    pixels = fitz.Pixmap(fitz.csRGB,4,1,b'IMAGEOMIT22X',False)
    doc[1].insert_image(fitz.Rect(50,200,130,220),pixmap=pixels)
    font = doc[0].get_fonts()[0][0]
    drawing = doc[1].get_xobjects()[0][0]
    picture = doc[1].get_images()[0][0]
    shared = doc.get_new_xref()
    # A shared drawing is also aliased with the same name as the retained font.
    doc.update_object(shared, f'<</Font<</helv {font} 0 R>>/XObject<</fzFrm0 {drawing} 0 R/fzImg0 {picture} 0 R/helv {drawing} 0 R>>>>')
    if inherited:
        tree = int(doc.xref_get_key(doc.pdf_catalog(),'Pages')[1].split()[0])
        doc.xref_set_key(tree,'Resources',f'{shared} 0 R')
    for pg in doc:
        doc.xref_set_key(pg.xref,'Resources','null' if inherited else f'{shared} 0 R')
    doc = fitz.open(stream=doc.tobytes(),filetype='pdf')
    assert [pg.get_text().strip() for pg in doc]==['KEEP11','OMIT22','LAST33']
    assert len(doc[1].get_image_info())==1
    return doc


def editor(browser):
    p = browser.new_page(viewport={'width':1280,'height':850}, reduced_motion='reduce')
    p.context.set_offline(True)
    p.set_default_timeout(5000)
    errors = []
    p.on('pageerror',lambda e: errors.append(str(e)))
    p.on('request',lambda r: errors.append(r.url) if not r.url.startswith(('file:','blob:','data:')) else None)
    result = p.locator('#result')
    feedback = p.locator('#feedback')
    save = p.locator('#download')
    def start(slug, doc=None):
        p.goto((ROOT/slug/'index.html').as_uri())
        if doc is None:
            p.click('#sample')
        else:
            p.set_input_files('#files',as_pdf(doc))
        expect(p.locator('#choose')).to_be_enabled()

    def download(fmt=None):
        if fmt:
            p.select_option('#form-format',label=fmt+' PDF')
        try:
            with p.expect_download() as event:
                save.click()
            data = event.value.path()
            if event.value.suggested_filename.endswith('.zip'):
                with zipfile.ZipFile(data) as z:
                    return [fitz.open(stream=z.read(f),filetype='pdf') for f in sorted(z.namelist())]
            return fitz.open(stream=data.read_bytes(),filetype='pdf')
        except Exception:
            print(p.url,feedback.inner_text(),result.inner_text(),flush=True)
            raise


    return p, start, download, errors


def test(browser):
    p, start, download, errors = editor(browser)
    titles = p.locator('.page-title input')
    feedback = p.locator('#feedback')
    result = p.locator('#result')
    save = p.locator('#download')
    for inherited in (False,True):
        shared = shared_pages(inherited)
        for slug in ('extract-pdf-pages','delete-pdf-pages','split-pdf',BOOKMARKS,BUNDLE,QR):
            start(slug,shared)
            if slug=='split-pdf':
                first,middle,last = download()
                check_pdf(first,'OMIT22','IMAGEOMIT22X','LAST33')
                check_pdf(last,'OMIT22','IMAGEOMIT22X','KEEP11')
                check_pdf(middle,'KEEP11','LAST33')
                assert 'OMIT22' in middle[0].get_text() and len(middle[0].get_image_info())==1
                assert 'KEEP11' in first[0].get_text() and 'LAST33' in last[0].get_text()
                continue
            if slug==BOOKMARKS:
                titles.first.fill('Retained')
            if slug==QR:
                p.fill('#qr-text','Retained')
            if slug=='extract-pdf-pages':
                p.fill('#ranges','1,3')
            else:
                p.fill('#ranges','2')
                p.click('#remove')
            out = download()
            check_pdf(out,'OMIT22','IMAGEOMIT22X')
            assert 'KEEP11' in out[-2].get_text() and 'LAST33' in out[-1].get_text()
            if slug=='delete-pdf-pages':
                p.click('#undo')
                p.fill('#ranges','')
                restored = download()
                assert 'OMIT22' in restored[1].get_text() and len(restored[1].get_image_info())==1
    comments = blank()
    comments.new_page()
    previous = comments[1].add_text_annot((100,100),'OLDNOTE22')
    reply = comments[0].add_text_annot((100,100),'Public reply')
    comments.xref_set_key(reply.xref,'IRT',f'{previous.xref} 0 R')
    start('extract-pdf-pages',comments)
    p.fill('#ranges','1')
    out = download()
    check_pdf(out,'OLDNOTE22')
    assert next(out[0].annots()).info['content']=='Public reply'
    print('Shared and inherited resources, retained images and cross-page comments OK',flush=True)

    for initial in ('','/V(INITIAL123)'):
        kid = blank()
        child = widget(kid,fitz.PDF_WIDGET_TYPE_TEXT,'Client','OLDKID111')
        parent = kid.get_new_xref()
        kid.update_object(parent,f'<</T(Client)/FT/Tx{initial}/DA(/Helv 12 Tf 0 g)/Kids[{child} 0 R]>>')
        kid.xref_set_key(kid.pdf_catalog(),'AcroForm/Fields',f'[{parent} 0 R]')
        for k in ('T','FT'):
            kid.xref_set_key(child,k,'null')
        kid.xref_set_key(child,'Parent',f'{parent} 0 R')
        kid.xref_set_key(child,'RV','(OLDRICH123)')
        for slug in (FILL,'flatten-pdf'):
            start(slug,kid)
            expect(feedback).to_contain_text('conflicting')
            expect(p.locator('#organiser')).to_be_hidden()
    orphan = blank()
    known = widget(orphan,fitz.PDF_WIDGET_TYPE_TEXT,'First','Visible')
    widget(orphan,fitz.PDF_WIDGET_TYPE_TEXT,'Other','OLDORPHAN444')
    orphan.xref_set_key(orphan.pdf_catalog(),'AcroForm/Fields',f'[{known} 0 R]')
    for slug in (FILL,'flatten-pdf'):
        start(slug,orphan)
        expect(feedback).to_contain_text('unlisted')
        expect(p.locator('#organiser')).to_be_hidden()
    for act,visible,raw in [('F','18.00%','0.18'),('F','5,000.00','5000'),('K','01/01/2026','01012026')]:
        scripted = blank()
        w = widget(scripted,fitz.PDF_WIDGET_TYPE_TEXT,'Rate',visible)
        scripted.xref_set_key(w,'V',f'({raw})')
        scripted.xref_set_key(w,'AA',f'<</{act}<</S/JavaScript/JS()>>>>')
        for slug in (FILL,'flatten-pdf'):
            start(slug,scripted)
            expect(feedback).to_contain_text('Rate')
            expect(feedback).to_contain_text('format')
            expect(p.locator('#organiser')).to_be_hidden()
    print('Conflicting child values, unlisted widgets and custom formats refused OK',flush=True)
    for placeholder in ('[()(Select)]','()'):
        state = blank()
        w = widget(state,fitz.PDF_WIDGET_TYPE_COMBOBOX,'State',options=['Select','Kerala'])
        state.xref_set_key(w,'Opt',f'[{placeholder}[(KL)(Kerala)]]')
        state.xref_set_key(w,'V','()')
        state.xref_set_key(w,'I','[1]')
        start(FILL,state)
        select = p.locator('#form-fields select')
        expect(select).to_have_value('')
        expect(select.locator('option')).to_have_count(2)
        untouched = download('Editable')
        assert all(untouched.xref_get_key(w,k)[0]=='null' for k in ('V','I'))
        assert not untouched[0].get_text().strip() and not download('Flattened')[0].get_text().strip()
        select.select_option(label='Kerala')
        out = download('Editable')
        assert out.xref_get_key(w,'V')==('string','KL')
        assert 'Kerala' in download('Flattened')[0].get_text()
        start(FILL,out)
        select.select_option(value='')
        assert download('Editable').xref_get_key(w,'V')[0]=='null'
        assert not download('Flattened')[0].get_text().strip()
        state.xref_set_key(w,'V','null')
        start('flatten-pdf',state)
        assert not download()[0].get_text().strip()
    print('Blank choice placeholder, selection and clearing OK',flush=True)

    original = fitz.open()
    markers = ['KEEP11','OMIT22','LAST33']
    for text in markers:
        original.new_page().insert_text((65,130),text)
    for i in (1,2):
        original[0].insert_link(dict(kind=fitz.LINK_GOTO,page=i,to=fitz.Point(0,0),
                                     **{'from':fitz.Rect(20,20*i,120,20*i+15)}))
    # Exercise both direct destinations and GoTo actions.
    link = original[0].get_links()[1]['xref']
    original.xref_set_key(link,'A','null')
    original.xref_set_key(link,'Dest',f'[{original.page_xref(2)} 0 R /Fit]')
    assert any(b'OMIT22'.hex().encode() in (original.xref_stream(i) or b'').lower()
               for i in range(1,original.xref_length()))
    for slug in ('delete-pdf-pages','extract-pdf-pages',BOOKMARKS,BUNDLE,QR,'split-pdf'):
        start(slug,original)
        if slug=='split-pdf':
            parts = download()
            assert len(parts)==3
            for j,part in enumerate(parts):
                check_pdf(part,*[s for i,s in enumerate(markers) if i!=j])
                assert markers[j] in part[0].get_text()
            continue
        if slug==BOOKMARKS:
            titles.first.fill('Start')
        if slug==QR:
            p.fill('#qr-text','Confirm')
        if slug=='extract-pdf-pages':
            p.fill('#ranges','1,3')
        else:
            p.fill('#ranges','2')
            p.click('#remove')
        if slug==BUNDLE:
            numbered = download()
            check_pdf(numbered,'OMIT22')
            assert not numbered[1].get_links()
            p.select_option('#page-format',label='Keep original page size')
        out = download()
        check_pdf(out,'OMIT22')
        first = int(slug==BUNDLE)
        assert len(out)==first+2 and 'LAST33' in out[-1].get_text()
        links = out[first].get_links()
        assert len(links)==1
        assert re.search(r'\[\s*'+str(out[-1].xref)+r'\s+0\s+R\s*/Fit',out.xref_get_key(links[0]['xref'],'Dest')[1])
        if slug=='delete-pdf-pages':
            p.click('#undo')
            expect(save).to_be_disabled()
            p.fill('#ranges','')
            restored = download()
            check_pdf(restored)
            assert len(restored[0].get_links())==2 and 'OMIT22' in restored[1].get_text()
    print('Excluded content, links, split files and Undo OK',flush=True)

    doc = blank()
    ref = widget(doc,fitz.PDF_WIDGET_TYPE_TEXT,'Client','OLDVALUE579')
    doc.xref_set_key(ref,'DV','(OLDDATA789)')
    doc.xref_set_key(ref,'V','(INITIAL123)')
    start(FILL,doc)
    text = p.locator('#form-fields input').first
    for new in ('NEWVALUE246',''):
        text.fill(new)
        for fmt in ('Editable','Flattened'):
            out = download(fmt)
            check_pdf(out,'OLDVALUE579','OLDDATA789','INITIAL123')
            assert out[0].get_text().strip()==new
            if fmt=='Editable':
                w = next(out[0].widgets())
                assert (w.field_value or '')==new and out.xref_get_key(w.xref,'DV')[0]=='null'
            else:
                assert not list(out[0].widgets())
    for value in ['₹ 5,000','தமிழ்']:
        text.fill(value)
        expect(save).to_be_disabled()
        expect(result).to_contain_text('Client')
        expect(result).to_contain_text(value[0])
    text.fill('Rs 5000')
    expect(save).to_be_enabled()
    calc = blank()
    a = widget(calc,fitz.PDF_WIDGET_TYPE_TEXT,'Total','30')
    calc.xref_set_key(calc.pdf_catalog(),'AcroForm/CO',f'[{a} 0 R]')
    for i in range(2):
        p.set_input_files('#files',as_pdf(calc))
        expect(feedback).to_contain_text('calculated')
        expect(text).to_have_value('Rs 5000')
        calc.xref_set_key(calc.pdf_catalog(),'AcroForm/CO','null')
        calc.xref_set_key(a,'AA','<</C <</S /JavaScript /JS ()>>>>')
    start('flatten-pdf',calc)
    expect(feedback).to_contain_text('calculated')
    # Only the child widget has a calculation action. Its parent is a plain field.
    parent = calc.get_new_xref()
    calc.update_object(parent,f'<</FT/Tx/T(Total)/V(30)/Kids[{a} 0 R]>>')
    calc.xref_set_key(calc.pdf_catalog(),'AcroForm/Fields',f'[{parent} 0 R]')
    for key in ('FT','T','V','Ff'):
        calc.xref_set_key(a,key,'null')
    calc.xref_set_key(a,'Parent',f'{parent} 0 R')
    for slug in (FILL,'flatten-pdf'):
        start(slug,calc)
        expect(feedback).to_contain_text('calculated')
    print('Cleared and replaced values, reset defaults, unsupported fonts and calculations OK',flush=True)

    for kind in [fitz.PDF_WIDGET_TYPE_COMBOBOX,fitz.PDF_WIDGET_TYPE_LISTBOX]:
        for preset in ('null','(IN)'):
            choice = blank()
            r = widget(choice,kind,'Country',options=['India','United States'],height=52)
            choice.xref_set_key(r,'Opt','[[(IN)(India)][(US)(United States)]]')
            choice.xref_set_key(r,'V',preset)
            start(FILL,choice)
            select = p.locator('#form-fields select')
            expect(select).to_have_value('IN' if preset!='null' else '')
            select.select_option(label='United States')
            edited = download('Editable')
            assert edited.xref_get_key(r,'V')==('string','US')
            assert 'United States' in edited[0].get_text()
            flat = download('Flattened')
            assert 'United States' in flat[0].get_text()
            start(FILL,edited)
            expect(select).to_have_value('US')
            select.select_option(value='')
            clear = download('Editable')
            assert clear.xref_get_key(r,'V')[0]=='null'
    choice.xref_set_key(r,'Opt','[[(IN)(India)][(US)(India)]]')
    start(FILL,choice)
    expect(feedback).to_contain_text('choice field')
    long_list = blank()
    widget(long_list,fitz.PDF_WIDGET_TYPE_LISTBOX,'Office',options=['Opt '+str(i) for i in range(6)],height=50)
    start(FILL,long_list)
    expect(feedback).to_contain_text('scrollable')
    expect(p.locator('#organiser')).to_be_hidden()
    wrapping = blank()
    r = widget(wrapping,fitz.PDF_WIDGET_TYPE_LISTBOX,'Department',
               options=['Tax','Very Long Department Name That Wraps','Audit'],height=80)
    wrapping.xref_set_key(r,'Rect','[55 700 155 780]')
    start(FILL)
    text.fill('Keep current edits')
    for preset in ('null','(Tax)'):
        wrapping.xref_set_key(r,'V',preset)
        p.set_input_files('#files',as_pdf(wrapping))
        expect(p.locator('#choose')).to_be_enabled()
        expect(feedback).to_contain_text('wrapping options')
        expect(text).to_have_value('Keep current edits')
    box = blank()
    r = widget(box,fitz.PDF_WIDGET_TYPE_CHECKBOX,'Agree',True)
    yes = box.xref_get_key(r,'AP/N/Yes')[1]
    box.xref_set_key(r,'AP/N',f'<</Yes {yes}>>')
    box.xref_set_key(r,'V','/Yes')
    box.xref_set_key(r,'AS','/Yes')
    start(FILL,box)
    expect(text).to_be_checked()
    text.uncheck()
    edited = download('Editable')
    assert edited.xref_get_key(r,'V')[1]=='/Off'
    assert not list(download('Flattened')[0].widgets())
    for state in ['/Off','null']:
        box.xref_set_key(r,'V',state)
        box.xref_set_key(r,'AS',state)
        start(FILL,box)
        expect(text).not_to_be_checked()
        text.check()
        assert download('Editable').xref_get_key(r,'V')[1]=='/Yes'
        start('flatten-pdf',box)
        assert not list(download()[0].widgets())
    print('Export codes, preselected choices, duplicate labels, long lists and inactive drawings OK',flush=True)

    for slug in [BOOKMARKS,BUNDLE]:
        start(slug)
        # A structural correction must clear the previous preview warning.
        if slug==BUNDLE:
            p.locator('[data-action=right]').first.click()
        else:
            p.fill('#ranges','1,3')
            p.click('#remove')
        p.click('#preview-output')
        expect(p.locator('#settings-error')).not_to_be_empty()
        p.click('#undo')
        expect(p.locator('#settings-error')).to_be_empty()
        expect(save).to_be_enabled()
        p.fill('#ranges','')
        titles.first.scroll_into_view_if_needed()
        first = titles.first.bounding_box()
        second = p.locator('.pick-page').nth(1).bounding_box()
        p.mouse.move(first['x']+14,first['y']+15)
        p.mouse.down()
        p.mouse.move(first['x']+75,first['y']+15,steps=15)
        assert titles.first.evaluate('e=>e.selectionEnd>e.selectionStart')
        p.mouse.move(second['x']+35,second['y']+25,steps=15)
        p.mouse.up()
        expect(titles.first).to_have_value('Quarterly report')
        expect(titles.nth(1)).to_have_attribute('placeholder','Continuation page' if slug==BUNDLE else 'No bookmark')
        p.fill('#ranges','99')
        titles.nth(1).fill('Appendix')
        expect(p.locator('#sections')).to_contain_text('3 ')
        p.fill('#ranges','')
        titles.nth(1).fill('')
        p.drag_and_drop('#pages li:first-child .pick-page','#pages li:nth-child(2)')
        expect(titles.first).to_have_value('')
        p.click('#use-names')
        expect(titles.first).to_have_value('Quarterly report')
        expect(titles.nth(1)).to_have_value('')
        p.click('#undo')
        expect(titles.nth(1)).to_have_value('Quarterly report')
        p.click('#undo')
        titles.first.fill('Audit file')
        p.click('#use-names')
        p.click('#undo')
        expect(titles.first).to_have_value('Audit file')
    for field in [titles.first,p.locator('#bundle-title')]:
        for value in ['₹ 5000','W'*70]:
            field.fill(value)
            expect(save).to_be_disabled()
        field.fill('Accounts')
        expect(save).to_be_enabled()
    p.fill('#bundle-title','')
    expect(result).to_have_text('Enter a document title.')
    narrow = fitz.open()
    narrow.new_page(width=80,height=200)
    start(BUNDLE,narrow)
    expect(save).to_be_disabled()
    expect(result).to_contain_text('too narrow')
    p.select_option('#page-format',label='Keep original page size')
    expect(save).to_be_enabled()
    start(BOOKMARKS,original)
    expect(titles.first).to_have_value('')
    expect(p.locator('.pdf-heading')).to_contain_text('properties')
    start(QR)
    expect(p.locator('#qr-image')).to_have_attribute('role','img')
    p.fill('#qr-text','URL-text\n')
    expect(p.locator('#qr-size')).to_contain_text('whitespace')
    assert read_code(download()[0])=='URL-text\n'
    p.fill('#qr-text','a'*125)
    p.fill('#qr-width','20')
    expect(p.locator('#qr-size')).to_contain_text('Dense')
    p.fill('#qr-width','40')
    expect(p.locator('#qr-size')).not_to_contain_text('Dense')
    mixed = blank()
    mixed.new_page(width=120,height=120)
    start(QR,mixed)
    p.fill('#qr-text','Selected pages')
    p.fill('#qr-width','50')
    expect(save).to_be_disabled()
    expect(result).to_contain_text('too large')
    for mode in ('apply','selected'):
        p.fill('#ranges','2')
        p.select_option('#output',mode)
        p.click('#preview-output')
        expect(p.locator('#settings-error')).to_contain_text('too large')
        expect(save).to_be_disabled()
        p.fill('#ranges','1')
        expect(p.locator('#settings-error')).to_be_empty()
        expect(save).to_be_enabled()
        out = download()
        assert len(out)==(2 if mode=='apply' else 1)
        assert out[0].get_images() and (len(out)==1 or not out[1].get_images())
    p.select_option('#output','all')
    p.fill('#qr-width','20')
    expect(save).to_be_enabled()
    for slug in (FILL,QR,BUNDLE):
        start(slug)
        for width in (320,375):
            p.set_viewport_size({'width':width,'height':800})
            assert p.locator('#settings input, #settings select').evaluate_all(
                'els => els.length && els.every(e=>parseFloat(getComputedStyle(e).fontSize)>=16)')
            assert p.evaluate('document.documentElement.scrollWidth<=innerWidth+1')
    print('Title selection, drag, Undo, bundle limits and QR warnings OK',flush=True)
    assert not errors,errors
    p.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
