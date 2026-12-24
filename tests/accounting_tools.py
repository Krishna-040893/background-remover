"""Reopen accounting exports independently. Synthetic inputs only, no Tally connection."""
import csv
from decimal import Decimal
from io import BytesIO, StringIO
from pathlib import Path
from xml.etree import ElementTree as ET

import openpyxl
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def test(browser):
    page = browser.new_page(reduced_motion='reduce', viewport={'width':1250, 'height':850})
    page.context.set_offline(True)
    page.set_default_timeout(8000)
    errors = []
    page.on('pageerror',lambda e: errors.append(str(e)))
    page.on('request',lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)

    def download(selector):
        with page.expect_download() as event:
            page.click(selector)
        return event.value.path().read_bytes()

    def workbook(selector='#download'):
        return openpyxl.load_workbook(BytesIO(download(selector)))

    def upload(data, name='rows.csv'):
        page.set_input_files('#file-0',dict(name=name,mimeType='application/octet-stream',
            buffer=data.encode() if isinstance(data,str) else data))
        expect(page.locator('#file-name-0')).to_have_text(name)
        expect(page.locator('#run')).to_be_enabled()
        expect(page.locator('#results')).to_be_hidden()

    def layout():
        for width in (320,390,768,980,1280):
            page.set_viewport_size({'width':width,'height':820})
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (page.url,width)
            assert page.evaluate("""() => [...document.querySelectorAll('.run, .source-grid, .report-head, .mapping')]
                .every(e=>e.scrollWidth<=e.clientWidth+1)"""), (page.url,width)

    def preview():
        page.click('#run')
        expect(page.locator('#results')).to_be_visible()
        expect(page.locator('#download-xml')).to_be_disabled()
        layout()

    def vouchers():
        page.check('#reviewed')
        root = ET.fromstring(download('#download-xml'))
        assert root.findtext('HEADER/TALLYREQUEST') == 'Import Data'
        desc = root.find('BODY/IMPORTDATA/REQUESTDESC')
        assert desc.findtext('REPORTNAME') == 'Vouchers'
        assert desc.findtext('STATICVARIABLES/SVCURRENTCOMPANY') == page.input_value('#company')
        found = root.findall('BODY/IMPORTDATA/REQUESTDATA/TALLYMESSAGE/VOUCHER')
        for v in found:
            assert v.attrib['ACTION'] == 'Create' and v.attrib['VCHTYPE']==v.findtext('VOUCHERTYPENAME')
            entries = v.findall('ALLLEDGERENTRIES.LIST')
            assert [e.findtext('ISDEEMEDPOSITIVE') for e in entries]==['Yes','No']
            dr,cr = [Decimal(e.findtext('AMOUNT')) for e in entries]
            assert dr < 0 < cr and dr+cr==0
        return found

    page.goto((ROOT/'tally-export/index.html').as_uri())
    layout()
    blank = workbook('#template').active
    assert blank.max_row==1 and blank['G1'].value=='Counter ledger'
    page.click('#sample')
    expect(page.locator('#counter-field')).to_be_hidden()
    run=page.locator('#run')
    run.scroll_into_view_if_needed()
    box=run.bounding_box()
    page.mouse.move(box['x']+20,box['y']+box['height']-1)
    assert run.evaluate("""async button => {
        const top=button.getBoundingClientRect().top;
        for (let i=0; i<6; i++) {
            await new Promise(requestAnimationFrame);
            if (button.getBoundingClientRect().top!==top) return false;
        }
        return true;
    }"""), 'Preview button moved under the pointer'
    preview()
    sample = vouchers()
    assert len(sample)==5
    assert [v.findtext('VOUCHERTYPENAME') for v in sample[:2]]==['Receipt','Payment']
    assert sample[0].findtext('ALLLEDGERENTRIES.LIST/LEDGERNAME')=='Example Bank'
    assert sample[1].findtext('ALLLEDGERENTRIES.LIST/LEDGERNAME')=='Office rent'
    assert sample[2].findtext('ALLLEDGERENTRIES.LIST/AMOUNT')=='-1150.50'
    expect(page.locator('#metrics')).to_contain_text('₹16,150.50')
    expect(page.locator('#metrics')).to_contain_text('₹43,000.00')
    page.fill('#company','Changed company')
    expect(page.locator('#results')).to_be_hidden()
    expect(page.locator('#reviewed')).not_to_be_checked()

    head='Date,Reference,Narration,Amount,Ledger\n'
    first='31/03/2026,001,=SUM(1),-25.07,Rent & rates\n'
    second='01/04/2026,001,Fee <April> ₹,100.01,Fees\n'
    upload(head+first+second)
    expect(page.locator('#company')).to_have_value('')
    page.fill('#company','A & B <India>')
    page.fill('#bank-ledger','Bank & Co')
    preview()
    expect(page.locator('#totals')).to_contain_text('Review flagged')
    page.fill('#find','Rent')
    edited = vouchers()
    assert len(edited)==2 and edited[0].findtext('DATE')=='20260331'
    assert edited[0].findtext('REFERENCE')=='001'
    assert edited[0].findtext('ALLLEDGERENTRIES.LIST/LEDGERNAME')=='Rent & rates'
    assert edited[1].findtext('NARRATION')=='Fee <April> ₹'
    book = workbook()
    assert book['Vouchers']['I2'].value=='=SUM(1)' and book['Vouchers']['I2'].data_type=='s'
    assert book['Exceptions'].max_row==3
    for line in ['01/04/2026,R2,Fees,10,','01/04/2026,R2,Fees,10,BANK',
                 '31/04/2026,R2,Fees,10,Fees','01/04/2026,R2,Fees,0,Fees']:
        upload(head+first+line,'invalid.csv')
        page.fill('#company','Example')
        page.fill('#bank-ledger','Bank')
        preview()
        expect(page.locator('#xml-actions')).to_be_hidden()
        expect(page.locator('#totals')).to_contain_text('XML blocked')
    upload('Date,Amount\n01/04/2026,125.01\n','unsigned.csv')
    page.fill('#company','Example')
    page.fill('#bank-ledger','Bank')
    page.fill('#counter','Fees')
    page.click('#run')
    expect(page.locator('#confirm-credits')).to_be_visible()
    page.check('#confirm-credits')
    preview()
    assert vouchers()[0].findtext('VOUCHERTYPENAME')=='Receipt'
    page.click('#reset')
    expect(page.locator('#company')).to_have_value('')
    print('Tally XML, counter ledgers, invalid rows, duplicate checks, confirmation and reset OK',flush=True)

    page.goto((ROOT/'annual-financial-summary/index.html').as_uri())
    page.click('#sample')
    page.click('#run')
    layout()
    book = workbook()
    assert list(book['Annual totals'].values)[1]==('2025–2026','2025-04-04','2026-03-31',5,5,43000,16150.5,26849.5,0)
    assert book['Monthly totals'].max_row==13
    assert book['Quarterly totals'].max_row==5
    assert book['Ledger totals'].max_row==4
    assert book['Transactions'].max_row==7
    data = openpyxl.Workbook()
    sheet = data.active
    sheet.append(['Date','Reference','Narration','Debit','Credit','Ledger'])
    sheet.append(['29/02/2024','A','Fees',None,100.01,'Sales'])
    sheet.append(['31/03/2024','B','Goods',10.05,None,'Costs'])
    sheet.append(['01/04/2024','C','Fees',None,25,'Sales'])
    sheet.append(['01/04/2024','C','Fees',None,25,'Sales'])
    sheet.append(['31/04/2024','D','Invalid',None,125,None])
    stream = BytesIO()
    data.save(stream)
    upload(stream.getvalue(),'year.xlsx')
    page.click('#run')
    page.select_option('#filter','exceptions')
    expect(page.locator('#count')).to_contain_text('3 of 5')
    book = workbook()
    years = list(book['Annual totals'].values)
    assert len(years)==3 and years[1][3:]==(2,2,100.01,10.05,89.96,0)
    assert years[2][3:]==(1,2,50,0,50,2)
    assert list(book['Ledger totals'].values)[1:]==[
        ('2023–2024','Sales',1,100.01,0,100.01,0),
        ('2023–2024','Costs',1,0,10.05,-10.05,0),
        ('2024–2025','Sales',2,50,0,50,2)]
    assert list(book['Monthly totals'].values)[12][1:]==('2024-03',1,0,10.05,-10.05,0)
    assert list(book['Quarterly totals'].values)[5][1:]==('Q1',2,50,0,50,2)
    assert book['Exceptions'].max_row==4
    totals = list(csv.reader(StringIO(download('#download-csv').decode('utf-8-sig'))))
    assert totals[3]==[] and totals[1][-2]=='89.96'
    assert ['Source rows','5'] in totals and ['Invalid rows excluded','1'] in totals
    assert any(row and row[0]=='Basis' for row in totals)
    page.select_option('.dates','month')
    expect(page.locator('#results')).to_be_hidden()
    upload('Date,Debit,Credit\ninvalid,5,\n','no-valid.csv')
    page.click('#run')
    expect(page.locator('#download-csv')).to_be_disabled()
    expect(page.locator('#totals')).to_contain_text('No valid transactions')
    assert not errors,errors
    assert page.evaluate('localStorage.length===0')
    print('Annual, quarterly, monthly, ledger, leap year, exceptions, offline and CSV checks OK')


if __name__=='__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
