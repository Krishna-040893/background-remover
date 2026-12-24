"""Synthetic checks for the preparation and conversion suite, including the actual exports."""
from io import BytesIO
from pathlib import Path
import zipfile

import fitz
from openpyxl import load_workbook
from PIL import Image
from playwright.sync_api import sync_playwright, expect

from pdf_tools import ROOT, fixture

TOOLS = ["images-to-pdf","pdf-to-images","pdf-to-excel","add-page-numbers","watermark-pdf","add-text-to-pdf","overlay-pdf","resize-pdf","crop-pdf","flatten-pdf","edit-pdf-metadata"]


def inspect_pdf(data):
    return fitz.open(stream=data, filetype='pdf')


def test(browser):
    page = browser.new_page(viewport={'width': 1200, 'height': 900}, reduced_motion='reduce')
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('console', lambda m: errors.append(m.text[:180]) if m.type == 'error' else None)
    page.on('request', lambda req: errors.append(req.url) if not req.url.startswith('file:') else None)

    def open_tool(tool):
        page.goto((ROOT / tool / 'index.html').as_uri())

    def download():
        try:
            with page.expect_download() as event:
                page.click('#download')
            return event.value.path().read_bytes()
        except Exception:
            print('Download failed', page.locator('#result').inner_text(), flush=True)
            raise

    def width(w):
        page.set_viewport_size({'width': w, 'height': 850})
        assert page.evaluate("""() => [...document.querySelectorAll('main,.settings,.export,.selection,.topbar,.tool-grid')].every(
            el => el.scrollWidth <= el.clientWidth + 2 && el.getBoundingClientRect().right <= innerWidth + 1)"""), (page.url, w)

    # External form with a stale saved appearance and a newer stored value.
    for flag in (False, True):
        doc = fitz.open()
        sheet = doc.new_page()
        field = fitz.Widget()
        field.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        field.field_name = 'Name'
        field.rect = fitz.Rect(50,60,360,100)
        field.field_value = 'Old' if flag else ''
        field.text_fontsize = 14
        sheet.add_widget(field)
        doc = inspect_pdf(doc.tobytes())
        sheet = doc[0]
        doc.xref_set_key(next(sheet.widgets()).xref,'V',fitz.get_pdf_str('Ramesh Kumar 12345'))
        if flag:
            doc.xref_set_key(doc.pdf_catalog(),'AcroForm/NeedAppearances','true')
        open_tool('flatten-pdf')
        page.set_input_files('#files',dict(name='filled.pdf',mimeType='application/pdf',buffer=doc.tobytes()))
        out = inspect_pdf(download())
        sheet = out[0]
        assert not list(sheet.widgets()) and 'Ramesh Kumar 12345' in sheet.get_text()
        assert 'Old' not in sheet.get_text()
        assert min(sheet.get_pixmap(colorspace=fitz.csGRAY,clip=field.rect).samples) < 100

    # Standard Latin font cannot safely redraw this value. Keep the original intact.
    doc.xref_set_key(next(doc[0].widgets()).xref,'V',fitz.get_pdf_str('தமிழ்'))
    open_tool('flatten-pdf')
    page.set_input_files('#files',dict(name='unicode.pdf',mimeType='application/pdf',buffer=doc.tobytes()))
    expect(page.locator('#feedback')).to_contain_text('preserve')
    expect(page.locator('#pages li')).to_have_count(0)
    doc = fitz.open()
    sheet = doc.new_page()
    for i, state in enumerate((False,True)):
        widget = fitz.Widget()
        widget.field_name = 'Check'+str(i)
        widget.field_type = fitz.PDF_WIDGET_TYPE_CHECKBOX
        widget.field_value = state
        widget.rect = fitz.Rect(40+i*60,40,70+i*60,70)
        sheet.add_widget(widget)
    open_tool('flatten-pdf')
    page.set_input_files('#files',dict(name='checks.pdf',mimeType='application/pdf',buffer=doc.tobytes()))
    out = inspect_pdf(download())
    sheet = out[0]
    assert not list(sheet.widgets())
    def darkness(x):
        pixels = sheet.get_pixmap(colorspace=fitz.csGRAY,clip=fitz.Rect(x+3,43,x+27,67))
        return sum(v<150 for v in pixels.samples)
    assert darkness(100)>darkness(40)+10

    def refused(data, reason):
        open_tool('flatten-pdf')
        page.set_input_files('#files',dict(name='unsafe.pdf',mimeType='application/pdf',buffer=data))
        expect(page.locator('#feedback')).to_contain_text(reason)
        expect(page.locator('#pages li')).to_have_count(0)

    # The state and drawing name agree, but the selected stream paints nothing.
    empty = inspect_pdf(doc.tobytes())
    sheet = empty[0]
    ref = list(sheet.widgets())[1].xref
    drawing = int(empty.xref_get_key(ref,'AP/N/Yes')[1].split()[0])
    empty.update_stream(drawing,b'')
    for flag in ('true','false'):
        empty.xref_set_key(empty.pdf_catalog(),'AcroForm/NeedAppearances',flag)
        open_tool('flatten-pdf')
        page.set_input_files('#files',dict(name='empty-check.pdf',mimeType='application/pdf',buffer=empty.tobytes()))
        out = inspect_pdf(download())
        sheet = out[0]
        assert not list(sheet.widgets()) and darkness(100)>darkness(40)+10

    for kind in (fitz.PDF_WIDGET_TYPE_COMBOBOX,fitz.PDF_WIDGET_TYPE_LISTBOX):
        for overflow in (False,True):
            choice_doc = fitz.open()
            sheet = choice_doc.new_page()
            choice = fitz.Widget()
            choice.field_name = 'Office'
            choice.field_type = kind
            choice.rect = fitz.Rect(50,60,180,110)
            choice.text_fontsize = 14
            choice.field_value = 'District branch number 1234567890 ' * 4 if overflow else 'Main branch'
            choice.choice_values = ['Other',choice.field_value]
            sheet.add_widget(choice)
            if overflow:
                refused(choice_doc.tobytes(),'does not fit')
            else:
                open_tool('flatten-pdf')
                page.set_input_files('#files',dict(name='office.pdf',mimeType='application/pdf',buffer=choice_doc.tobytes()))
                out = inspect_pdf(download())
                assert 'Main branch' in out[0].get_text()

    for stored, visible in [('null','/Yes'), ('/Off','/Yes'), ('/Yes','/Off'), ('/On','/Yes')]:
        changed = inspect_pdf(doc.tobytes())
        sheet = changed[0]
        ref = next(sheet.widgets()).xref
        changed.xref_set_key(ref,'V',stored)
        changed.xref_set_key(ref,'AS',visible)
        refused(changed.tobytes(),'preserve')

    # Reuse the externally drawn buttons as widgets of a two-option radio field.
    radio = inspect_pdf(doc.tobytes())
    radio_page = radio[0]
    first, second = [w.xref for w in radio_page.widgets()]
    parent = radio.get_new_xref()
    radio.update_object(parent, f'<</FT/Btn/Ff 32768/T(Choice)/V/Yes/Kids[{first} 0 R {second} 0 R]>>')
    radio.xref_set_key(radio.pdf_catalog(),'AcroForm/Fields',f'[{parent} 0 R]')
    for ref in [first,second]:
        for key in ['FT','Ff','T','V']:
            radio.xref_set_key(ref,key,'null')
        radio.xref_set_key(ref,'Parent',f'{parent} 0 R')
    radio.update_object(first,radio.xref_object(first).replace('/Yes','/Other'))
    open_tool('flatten-pdf')
    page.set_input_files('#files',dict(name='radio.pdf',mimeType='application/pdf',buffer=radio.tobytes()))
    out = inspect_pdf(download())
    sheet = out[0]
    assert not list(sheet.widgets()) and darkness(100)>darkness(40)+10
    # The inactive option may have no Off drawing. Keep validating both states.
    for ref, key in [(first,'Other'),(second,'Yes')]:
        on = radio.xref_get_key(ref,'AP/N/'+key)[1]
        radio.xref_set_key(ref,'AP/N',f'<</{key} {on}>>')
    open_tool('flatten-pdf')
    page.set_input_files('#files',dict(name='radio-no-off.pdf',mimeType='application/pdf',buffer=radio.tobytes()))
    out = inspect_pdf(download())
    sheet = out[0]
    assert not list(sheet.widgets()) and darkness(100)>darkness(40)+10
    radio.xref_set_key(parent,'V','/Other')
    refused(radio.tobytes(),'preserve')

    for multiline in (False,True):
        text_doc = fitz.open()
        sheet = text_doc.new_page()
        widget = fitz.Widget()
        widget.field_type = fitz.PDF_WIDGET_TYPE_TEXT
        widget.field_name = 'Account'
        widget.field_flags = fitz.PDF_TX_FIELD_IS_MULTILINE if multiline else 0
        widget.field_value = 'ACCOUNT NUMBER 1234567890123456 BRANCH CODE 000123 IFSC ABCD0123456'
        widget.rect = fitz.Rect(40,40,185,80)
        widget.text_fontsize = 14
        sheet.add_widget(widget)
        refused(text_doc.tobytes(),'does not fit')

    doc = fitz.open()
    doc.new_page(width=350,height=600)
    sheet = doc.new_page(width=350,height=600)
    sheet.insert_text((40,60),'Rotated')
    sheet.set_rotation(90)
    open_tool('resize-pdf')
    page.set_input_files('#files',dict(name='mixed.pdf',mimeType='application/pdf',buffer=doc.tobytes()))
    page.click('#preview-output')
    expect(page.locator('.output-preview canvas')).to_be_visible()
    page.keyboard.press('Escape')
    expect(page.locator('#preview-output')).to_be_focused()
    out = inspect_pdf(download())
    assert len(out)==2 and not out[0].get_text() and 'Rotated' in out[1].get_text()
    assert abs(out[0].rect.width-595)<1 and abs(out[1].rect.height-595)<1
    open_tool('overlay-pdf')
    page.set_input_files('#files',fixture('rotated','AB'))
    page.set_input_files('#art',dict(name='bad.txt',mimeType='text/plain',buffer=b'bad'))
    expect(page.locator('#settings-error')).to_contain_text('PNG or JPG')
    page.fill('#ranges','1')
    expect(page.locator('#settings-error')).to_contain_text('PNG or JPG')
    overlay = BytesIO()
    Image.new('RGB',(60,30),'blue').save(overlay,format='PNG')
    page.set_input_files('#art',dict(name='mark.png',mimeType='image/png',buffer=overlay.getvalue()))
    out=inspect_pdf(download())
    for sheet in out:
        rect=sheet.get_image_info()[0]['bbox']
        displayed=fitz.Rect(rect)*sheet.rotation_matrix
        assert displayed.x0>sheet.rect.width/2 and displayed.y0<sheet.rect.height/2
    for tool, option, action, message in [('watermark-pdf','apply','#preview-output','#settings-error'),
                                          ('pdf-to-excel','selected','#review','#review-state')]:
        open_tool(tool)
        page.click('#sample')
        page.select_option('#output',option)
        page.click(action)
        expect(page.locator(message)).to_contain_text('Select at least')
        page.fill('#ranges','1')
        expect(page.locator(message)).to_be_empty()
    open_tool('watermark-pdf')
    page.click('#sample')
    page.fill('#ranges','99')
    page.click('#preview-output')
    expect(page.locator('.output-preview')).to_have_count(0)
    expect(page.locator('#settings-error')).to_contain_text('selection')
    page.fill('#ranges','1')
    expect(page.locator('#settings-error')).to_be_empty()
    page.fill('#wording','')
    page.click('#preview-output')
    page.fill('#ranges','2')
    expect(page.locator('#settings-error')).to_contain_text('Watermark')
    open_tool('pdf-to-excel')
    page.set_input_files('#files',dict(name='mixed.pdf',mimeType='application/pdf',buffer=doc.tobytes()))
    page.click('#review')
    expect(page.locator('#review-state')).to_contain_text('OCR')
    page.fill('#ranges','2')
    expect(page.locator('#review-state')).to_contain_text('OCR')
    page.select_option('#output','selected')
    expect(page.locator('#review-state')).to_be_empty()
    print('External forms, blank pages, rotations, selection recovery and focus OK',flush=True)
    # Glyph numbers in place of letters look normal on the page but export as nonsense.
    garbled = fitz.open()
    garbled.new_page().insert_text((72,72),'ABCDEF 12345',fontname='helv')
    font = garbled[0].get_fonts()[0][0]
    cmap = garbled.get_new_xref()
    garbled.update_object(cmap,'<<>>')
    garbled.update_stream(cmap,b'/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def '
        b'1 begincodespacerange <00> <FF> endcodespacerange 1 beginbfrange <30> <5A> <000E> endbfrange endcmap end end')
    garbled.xref_set_key(font,'ToUnicode',f'{cmap} 0 R')
    open_tool('pdf-to-excel')
    page.set_input_files('#files',dict(name='garbled.pdf',mimeType='application/pdf',buffer=garbled.tobytes()))
    page.click('#review')
    expect(page.locator('#review-state')).to_contain_text('Output page 1 looks normal but its text codes are unreadable')
    expect(page.locator('.workbook')).to_have_count(0)
    print('Unreadable text codes are refused before review',flush=True)
    # A few unreadable characters stay visible and are reported.
    page.goto((ROOT/'pdf-to-excel/index.html').as_uri())
    partial = fitz.open(stream=garbled.tobytes(),filetype='pdf')
    partial[0].insert_text((72,120),'Ordinary readable words ' * 3,fontname='cour',fontsize=8)
    for row in range(40):
        partial[0].insert_text((72,140+row*12),'Ordinary readable words on every row of this page',fontname='cour',fontsize=8)
    stream = partial.xref_stream(partial[0].get_contents()[0])
    partial.update_stream(partial[0].get_contents()[0],stream.replace(b'ABCDEF 12345'.hex().encode(),b'98765'.hex().encode()))
    page.set_input_files('#files',dict(name='partial.pdf',mimeType='application/pdf',buffer=partial.tobytes()))
    page.click('#review')
    expect(page.locator('.workbook [role=alert]')).to_contain_text('1 cell has unreadable characters')
    page.locator('.workbook .btn').click()
    expect(page.locator('#review-state')).to_contain_text('unreadable characters')
    with page.expect_download() as event:
        page.click('#download')
    with zipfile.ZipFile(event.value.path()) as z:
        assert '\ufffd' * 5 in z.read('xl/worksheets/sheet1.xml').decode('utf8')
    # Some writers label a visible hyphen as a soft hyphen. The sign must survive,
    # and amounts in columns one space apart must stay in their own cells.
    signed = fitz.open()
    signed.new_page()
    face = fitz.Font('helv')
    for row, (day, debit, balance) in enumerate([('01-04-2026','-2,500.75','14,620.35'),
            ('02-04-2026','1,100.00','-13,520.35'), ('03-04-2026','-900.10','-14,420.45'), ('04-04-2026','75.00','-14,345.45')]):
        for text, right in ((day,130), (debit,190), (balance,193+face.text_length('-14,420.45',10))):
            signed[0].insert_text((right-face.text_length(text,10),100+row*15),text,fontname='helv',fontsize=10)
    font = signed[0].get_fonts()[0][0]
    cmap = signed.get_new_xref()
    signed.update_object(cmap,'<<>>')
    signed.update_stream(cmap,b'/CIDInit /ProcSet findresource begin 12 dict begin begincmap /CMapName /X def '
        b'1 begincodespacerange <00> <FF> endcodespacerange 2 beginbfrange <20> <2C> <0020> <2E> <7E> <002E> endbfrange '
        b'1 beginbfchar <2D> <00AD> endbfchar endcmap end end')
    signed.xref_set_key(font,'ToUnicode',f'{cmap} 0 R')
    open_tool('pdf-to-excel')
    page.set_input_files('#files',dict(name='signed.pdf',mimeType='application/pdf',buffer=signed.tobytes()))
    page.click('#review')
    page.locator('.workbook .btn').click()
    with page.expect_download() as event:
        page.click('#download')
    rows = list(load_workbook(BytesIO(Path(event.value.path()).read_bytes())).active.values)
    assert rows == [('01-04-2026','-2,500.75','14,620.35'), ('02-04-2026','1,100.00','-13,520.35'),
                    ('03-04-2026','-900.10','-14,420.45'), ('04-04-2026','75.00','-14,345.45')], rows
    # A sign, bracket or Dr/Cr mark one space away belongs to its own amount, never
    # the previous one. A lone dash for nil and a separate Dr/Cr column stay apart.
    sheet = browser.new_page()
    tables = []
    for mark in ('- {}','(-) {}','( {} )','- ₹{}','{} -','{} Dr','{} (Cr)','{} %'):
        tables.append([[f'Head {i+1}',f'{(i+3)*11111.17:,.2f}',f'{(i+3)*12222.29:,.2f}',
            (mark if i in (3,8) else '{}').format(f'{(i+3)*1111.12:,.2f}')] for i in range(12)])
    tables.append([[f'Item {i+1}','-' if i%2 else f'{(i+3)*911.17:,.2f}',f'{(i+3)*7222.29:,.2f}' if i%2 else '-',
        f'{(i+3)*91111.12:,.2f}'] for i in range(12)])
    tables.append([[f'Item {i+1}',f'{(i+3)*911.17:,.2f}','Dr' if i%3 else 'Cr',f'{(i+3)*7222.29:,.2f}'] for i in range(12)])
    tables.append([[f'0{i+1}/04/2026','CHQ PAID 12.50' if i%2 else 'CASH DEPOSIT',f'0{i+1}/04/2026',f'{(i+3)*911.17:,.2f}'] for i in range(9)])
    for rows in tables:
        for pad in (2,4):
            sheet.set_content(f'<style>body{{font:12px Arial}}table{{border-collapse:collapse}}td{{padding:2px {pad}px;'
                'white-space:nowrap;text-align:right}</style><table>' +
                ''.join('<tr>'+''.join(f'<td>{c}</td>' for c in r)+'</tr>' for r in rows)+'</table>')
            open_tool('pdf-to-excel')
            page.set_input_files('#files',dict(name='marks.pdf',mimeType='application/pdf',buffer=sheet.pdf(format='A4')))
            page.click('#review')
            page.locator('.workbook .btn').click()
            with page.expect_download() as event:
                page.click('#download')
            got = [[c for c in r if c] for r in load_workbook(BytesIO(Path(event.value.path()).read_bytes())).active.values]
            assert got == rows, (pad, [x for x in zip(got,rows) if x[0] != x[1]][:3])
    # Fixed-width statements leave one space between a nil dash and a full-width balance.
    def fixed(rows, widths, left=2):
        return '<style>pre{font:9px Consolas}</style><pre>' + '\n'.join(' '.join(
            c.ljust(w) if i < left else c.rjust(w) for i,(c,w) in enumerate(zip(r,widths))) for r in rows) + '</pre>'
    lakhs = [[f'0{i+1}/04/2024',('CASH DEPOSIT','UPI/SWIGGY','RENT')[i%3],'-' if i in (2,5) else f'{(i+1)*1577.25:,.2f}',
        f'{(i+3)*1111.11:,.2f}' if i in (2,5) else '-',f'12,{17+i},954.60'] for i in range(9)]
    single = [[*r[:2],'-' if i == 4 else '15,772.85','15,772.85' if i == 4 else '-',r[4]] for i,r in enumerate(lakhs)]
    # A paragraph above the table must not pull amounts under its own column.
    under = [['Dept '+str(i),f'{(i+2)*9130.48:,.2f}',f'{(i+1)*7.52:,.2f}',f'{(i+4)*1810.11:,.2f}'] for i in range(8)]
    spread = ('<style>body{font:11px Arial}p{text-align:right}table{width:100%}td{text-align:right}td:first-child{text-align:left}</style>'
        '<p>These figures are provisional and are published for the information of members of the public and staff</p><table>' +
        ''.join('<tr>'+''.join(f'<td>{c}</td>' for c in r)+'</tr>' for r in under)+'</table>')
    # Whole rupees, and a statement whose Deposit column is all nil.
    whole = [[*r[:2],*(c.split('.')[0] for c in r[2:])] for r in lakhs]
    nodep = [['Date','Particulars','Withdrawal','Deposit','Balance']] + [[*r[:2],'15,772.85','-',r[4]] for r in lakhs]
    paidin = [['Date','Particulars','Paid Out','Paid In','Balance'],*nodep[1:]]
    # The end of a left-aligned heading can sit exactly above a minus sign.
    minus = [['Date','Particulars','Amount'.ljust(15)]] + [[*r[:2],f'- {(i+1)*877.25:,.2f}'] for i,r in enumerate(lakhs)]
    # The right-aligned page number ends just past the last column.
    register = [['Supplier','Invoice No','Invoice Amount']] + [['Lotus Paper',f'L-{i:03}',f'{i*100}.00'] for i in range(1,10)]
    paged = ('<style>body{font:11px Arial}p{text-align:right;margin:0}table{width:100%;border-collapse:collapse}td{padding:4px}td:last-child{text-align:right}</style><p>Page 2</p><table>' +
        ''.join('<tr>'+''.join(f'<td>{c}</td>' for c in r)+'</tr>' for r in register)+'</table>')
    # Words above a table can end exactly over a minus sign and its amount by chance.
    chance = [['Notes','to','staff     loss']] + [[*r[:2],f'- {i+1},877.25'] for i,r in enumerate(lakhs)]
    # A minus can fall between the two words of one heading, and an empty column can have left-aligned headings.
    twoword = [['Date','Particulars','Credit Amount']] + [[*r[:2],f'- {600+i}.25' if i%3 else f'{500+i}.75'] for i,r in enumerate(lakhs)]
    everyneg = [['Date','Particulars','Paid Out','Paid In','Balance']] + [[*r[:2],f'- 1{i},772.85',f'- 2{i},150.40',r[4]] for i,r in enumerate(lakhs)]
    lefthead = [['Date','Particulars','Paid Out'.ljust(12),'Paid In'.ljust(12),'Balance'.ljust(12)]] + nodep[1:]
    # A minus typed before its amount stays with it when the column before it is empty.
    spend = [['Date','Description','Cheque No','Amount','Balance']] + [[f'0{i+1}/06/2025','UPI SWIGGY','004512' if i == 4 else '',f'- 1,{249+i}.00',f'2,4{8-i},751.00'] for i in range(8)]
    web = ('<style>body{font:12px Arial}table{width:100%}td{padding:3px}td:nth-child(n+4){text-align:right}</style><table>' +
        ''.join('<tr>'+''.join(f'<td>{c}</td>' for c in r)+'</tr>' for r in spend)+'</table>')
    blank = [['Date','Particulars','Deposits','Withdrawals','Balance']] + [[r[0],r[1],'',r[3],r[4]] for r in spend[1:]]
    slash = [['Date','Particulars','Debit / Credit','Balance']] + [[r[0],r[1],r[3],r[4]] for r in spend[1:]]
    filled = lambda rows: [[c for c in r if c] for r in rows]
    trim = lambda rows: [[c.strip() for c in r] for r in rows]
    twodash = [[c if c != '-' else '- -' for c in r] for r in lakhs]
    counts = [[f'Item {i}',f'1,{120+i}','-' if i%3 else f'2,{200+i}',f'3,{340+i}'] for i in range(9)]
    grid = '<style>body{font:12px Calibri}table{border-collapse:collapse}td{padding:1px 3px;text-align:right}</style><table>' + \
        ''.join('<tr>'+''.join(f'<td>{c}</td>' for c in r)+'</tr>' for r in counts)+'</table>'
    DOUBT = 'On page 1, a dash before an amount could be a minus sign or an empty column. Check these amounts against the PDF.'
    doubtful = [(t,(10,20,12,12,12)) for t in (nodep,paidin,lefthead,everyneg,single)] + [(minus,(10,20,15)),(chance,(10,20,15)),(blank,(10,20,12,13,11)),(slash,(10,20,14,11))]
    for html, rows, skip in ((fixed(whole,(10,20,9,9,9)),whole,0), (fixed(nodep,(10,20,12,12,12)),nodep,0),
            (fixed(paidin,(10,20,12,12,12)),paidin,0), (fixed(minus,(10,20,15)),[[c.strip() for c in r] for r in minus],0), (paged,register,1), (fixed(chance,(10,20,15)),chance[1:],1),
            (fixed(twoword,(10,20,13)),twoword,0), (fixed(everyneg,(10,20,12,12,12)),everyneg,0), (fixed(lefthead,(10,20,12,12,12)),trim(lefthead),0),
            (web,filled(spend),0), (fixed(blank,(10,20,12,13,11)),filled(blank),0), (fixed(slash,(10,20,14,11)),slash,0),
            (fixed(twodash,(10,20,12,12,12)),twodash,0), (grid,counts,0), (fixed(lakhs,(10,20,12,12,12)),lakhs,0), (fixed(single,(10,20,12,12,12)),single,0), (spread,under,1)):
        sheet.set_content(html)
        open_tool('pdf-to-excel')
        page.set_input_files('#files',dict(name='layout.pdf',mimeType='application/pdf',buffer=sheet.pdf(format='A4')))
        page.click('#review')
        page.locator('.workbook .btn').click()
        with page.expect_download() as event:
            page.click('#download')
        full = list(load_workbook(BytesIO(Path(event.value.path()).read_bytes())).active.values)[skip:]
        assert [[c for c in r if c] for r in full] == rows, full[:4]
        # Say so when a dash in fixed-width text could be a minus or an empty column.
        expect(page.locator('#review-state'),str(rows[:3])).to_have_text(DOUBT if any(html == fixed(*x) for x in doubtful) else '')
        full = full[1:] if rows[0][0] == "Date" else full
        assert html == web or html == fixed(blank,(10,20,12,13,11)) or len({tuple(i for i,c in enumerate(r) if c) for r in full}) == 1, full[:4]
    sheet.close()
    print('Signs, brackets, Dr/Cr marks and nil dashes stay with the right column OK',flush=True)
    # Copied pages lose layer settings, so hidden content must never get that far.
    def layered(config='', usage='', member=''):
        doc = fitz.open()
        doc.new_page().insert_text((72,72),'Public')
        group = doc.get_new_xref()
        doc.update_object(group,f'<</Type/OCG/Name(Costs){usage}>>')
        doc.xref_set_key(doc.pdf_catalog(),'OCProperties',f'<</OCGs[{group} 0 R]/D<<{config.format(group)}>>>>')
        rule = doc.get_new_xref()
        doc.update_object(rule,f'<</Type/OCMD/OCGs {group} 0 R{member}>>')
        return doc.tobytes()
    states = '/Usage<</View<</ViewState/{}>>>>'
    automatic = '/AS[<</Event/View/Category[/View]/OCGs[{} 0 R]>>]'
    for kind, data, refused in [
            ('off',layered('/OFF[{} 0 R]'),True), ('base',layered('/BaseState/OFF'),True),
            ('auto',layered(automatic,states.format('OFF')),True), ('rule',layered(member='/P/AllOff'),True),
            ('visible',layered(automatic,states.format('ON')),False), ('listed',layered('/BaseState/OFF/ON[{} 0 R]'),False)]:
        for tool in ('edit-pdf-metadata','watermark-pdf','pdf-to-excel'):
            open_tool(tool)
            page.set_input_files('#files',dict(name=kind+'.pdf',mimeType='application/pdf',buffer=data))
            if refused:
                expect(page.locator('#feedback.problem')).to_contain_text('has hidden layers that this tool could reveal')
            else:
                expect(page.locator('#organiser')).to_be_visible()
    # A crop box larger than the page must not push the number out of sight.
    wide = fitz.open()
    wide.new_page()
    wide.xref_set_key(wide[0].xref,'CropBox','[-100 -100 795 1042]')
    open_tool('add-page-numbers')
    page.set_input_files('#files',dict(name='wide.pdf',mimeType='application/pdf',buffer=wide.tobytes()))
    expect(page.locator('#organiser')).to_be_visible()
    with page.expect_download() as event:
        page.click('#download')
    with fitz.open(event.value.path()) as result:
        assert result[0].get_pixmap(colorspace=fitz.csGRAY).pil_image().getextrema()[0] < 120
    print('Partly unreadable cells, hidden layers and oversized crop boxes OK',flush=True)

    try:
        for tool in TOOLS:
            open_tool(tool)
            width(320)
            width(1200)
            page.click('#sample')
            expect(page.locator('#organiser')).to_be_visible()
            if tool == 'pdf-to-excel':
                page.click('#review')
                expect(page.locator('.workbook')).to_be_visible()
                expect(page.locator('[aria-label=A2]')).to_have_value('001')
                page.locator('[aria-label=B2]').fill('=2+3 & <review>')
                page.locator('.workbook .btn').click()
            if page.locator('#preview-output').count():
                page.click('#preview-output')
                expect(page.locator('.output-preview canvas')).to_be_visible()
                page.locator('.output-preview .btn').click()
            width(320)
            width(390)
            width(1200)
            fitz.TOOLS.reset_mupdf_warnings()
            data = download()
            if tool == 'pdf-to-excel':
                book = load_workbook(BytesIO(data))
                assert book.active['B2'].value == '=2+3 & <review>' and book.active['B2'].data_type == 's'
                assert book.active['A2'].value == '001' and book.active['C3'].value == '140.00'
            elif tool == 'pdf-to-images':
                with zipfile.ZipFile(BytesIO(data)) as z:
                    assert len(z.namelist()) == 3
                    pic = Image.open(BytesIO(z.read('page-001.png')))
                    assert pic.size == (880,1140) and pic.format == 'PNG'
                    assert pic.convert('L').getextrema()[0] < 80
            else:
                doc = inspect_pdf(data)
                first = doc[0]
                if tool == 'images-to-pdf':
                    assert len(doc) == 2 and len(first.get_images()) == 1
                if tool == 'watermark-pdf':
                    assert 'DRAFT' in first.get_text()
                if tool == 'add-page-numbers':
                    assert '3' in doc[2].get_text()
                if tool == 'overlay-pdf':
                    assert first.get_images()
                if tool == 'add-text-to-pdf':
                    assert 'For review' in first.get_text()
                if tool == 'resize-pdf':
                    assert abs(first.rect.width - 595.28) < 1 and 'Quarterly' in first.get_text()
                if tool == 'crop-pdf':
                    assert abs(first.rect.width - 440*.92) < 1
                if tool == 'edit-pdf-metadata':
                    assert doc.metadata['author'] == 'Example office'
                if tool == 'flatten-pdf':
                    assert not list(first.widgets()) and 'Invoice 001' in first.get_text()
                    first.get_pixmap()
                    assert not fitz.TOOLS.mupdf_warnings()
            page.click('#reset')
            assert not errors, errors
            print(tool, 'OK', flush=True)
    except Exception:
        print('Failed', page.url, page.locator('#feedback').inner_text(),
              page.locator('#settings-error').inner_text(), page.locator('.output-preview section').all_text_contents(), errors, flush=True)
        raise
    # Mixed sizes, non-zero page rotations, a skipped cover and a custom sequence.
    open_tool('add-page-numbers')
    page.set_input_files('#files',fixture('rotated','ABC'))
    expect(page.locator('#pages li')).to_have_count(3)
    page.fill('#start','12')
    page.fill('#skip','1')
    page.select_option('#pattern',label='Page 1')
    page.select_option('#position',label='Bottom right')
    page.click('#preview-output')
    expect(page.locator('.output-preview canvas')).to_be_visible()
    page.locator('.output-preview button').nth(1).click()
    expect(page.locator('.output-preview canvas')).to_be_visible()
    page.locator('.output-preview .btn').click()
    result = inspect_pdf(download())
    assert 'Page' not in result[0].get_text()
    for index in [1,2]:
        sheet = result[index]
        box = sheet.search_for('Page ' + str(11 + index))[0] * sheet.rotation_matrix
        assert box.x0 > sheet.rect.width/2 and box.y0 > sheet.rect.height*.8
    open_tool('watermark-pdf')
    page.set_input_files('#files',fixture('draft','AB'))
    page.fill('#wording','REVIEW')
    page.fill('#ranges','2')
    page.select_option('#output','apply')
    result = inspect_pdf(download())
    assert 'REVIEW' not in result[0].get_text() and 'REVIEW' in result[1].get_text()
    open_tool('crop-pdf')
    page.set_input_files('#files',fixture('quarter','AB'))
    page.fill('#Top','80')
    page.fill('#Bottom','20')
    expect(page.locator('#download')).to_be_disabled()
    page.fill('#Top','10')
    result = inspect_pdf(download())
    assert abs(result[1].rect.height - 416*.70) < 1
    open_tool('images-to-pdf')
    img = BytesIO()
    Image.new('RGB',(400,200),'red').save(img,format='PNG')
    page.set_input_files('#files',dict(name='receipt.png',mimeType='image/png',buffer=img.getvalue()))
    expect(page.locator('#pages li')).to_have_count(1)
    page.select_option('#paper',label='Match image')
    page.fill('#margin','0')
    result = inspect_pdf(download())
    assert abs(result[0].rect.width-300)<1 and result[0].get_pixmap().pixel(10,10)[0]>240
    scan=result.tobytes()
    open_tool('pdf-to-excel')
    page.set_input_files('#files',dict(name='scan.pdf',mimeType='application/pdf',buffer=scan))
    page.click('#review')
    expect(page.locator('#review-state')).to_contain_text('OCR')
    expect(page.locator('#download')).to_be_disabled()
    page.click('#reset')
    page.set_input_files('#files',fixture('records','AB'))
    page.click('#review')
    expect(page.locator('.workbook select option')).to_have_count(2)
    page.locator('.workbook .btn').click()
    book=load_workbook(BytesIO(download()))
    assert [ws['A1'].value for ws in book] == ['A','B']
    open_tool('pdf-to-images')
    for codec in ('JPXDecode','CCITTFaxDecode','JBIG2Decode'):
        page.set_input_files('#files',ROOT/'tests/fixtures/scans'/f'{codec}.pdf')
        page.select_option('#resolution',label='72 dpi')
        scan = Image.open(BytesIO(download())).convert('L')
        assert scan.crop((35,360,280,420)).getextrema()[0] < 100, codec
        open_tool('pdf-to-images')
    page.set_input_files('#files',fixture('small','AB'))
    page.fill('#ranges','2')
    page.select_option('#output','selected')
    page.select_option('#resolution',label='72 dpi')
    page.select_option('#format',label='JPG')
    pic = Image.open(BytesIO(download()))
    assert pic.format == 'JPEG' and pic.size == (610,416)
    open_tool('edit-pdf-metadata')
    page.click('#sample')
    page.click('#clear-info')
    page.fill('#Title','Annual review')
    info = inspect_pdf(download()).metadata
    assert info['title'] == 'Annual review' and not info['author']
    assert not errors, errors
    print('Rotated pages, custom marks, ranges, image import, scans, multi-sheet exports and properties OK',flush=True)
    page.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
