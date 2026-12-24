"""Verify imports and downloaded files offline with synthetic statements."""
import csv
from datetime import date, datetime
from io import BytesIO, StringIO
from pathlib import Path
from xml.etree import ElementTree as ET
from zipfile import ZipFile

import openpyxl
from openpyxl.utils.datetime import CALENDAR_MAC_1904
from playwright.sync_api import sync_playwright, expect


ROOT = Path(__file__).resolve().parents[1]
BANK, TALLY, ANNUAL = 'bank-statement-converter', 'tally-export', 'annual-financial-summary'


def excel(book):
    buf = BytesIO()
    book.save(buf)
    return buf.getvalue()


def session(browser, timezone):
    page = browser.new_page(timezone_id=timezone, reduced_motion='reduce')
    page.context.set_offline(True)
    page.set_default_timeout(4500)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)
    return page, errors


def upload(page, data):
    binary = isinstance(data,bytes)
    name = 'book.xlsx' if binary else 'bank.csv'
    page.set_input_files('#file-0',dict(name=name,mimeType='application/octet-stream',
        buffer=data if binary else data.encode('utf8')))
    expect(page.locator('#file-name-0')).to_have_text(name)
    expect(page.locator('#message')).not_to_contain_text('Reading spreadsheet')
    expect(page.locator('#results')).to_be_hidden()


def download(page,button='#download'):
    with page.expect_download() as event:
        page.click(button)
    return event.value.path().read_bytes()


def workbook(page):
    return openpyxl.load_workbook(BytesIO(download(page)))


def vouchers(page):
    page.check('#reviewed')
    return ET.fromstring(download(page,'#download-xml')).findall('.//VOUCHER')


def preview(page,tool):
    if tool==TALLY:
        page.fill('#company','Example')
        page.fill('#bank-ledger','Bank')
        if page.locator('#counter-field').is_visible():
            page.fill('#counter','Office rent')
    page.click('#run')
    expect(page.locator('#results')).to_be_visible()


def check_reports(browser):
    page,errors = session(browser,'Asia/Kolkata')
    opening = ('Date,Narration,Debit,Credit,Balance\n'
               '01/04/2025,Opening balance,,12000,12000\n'
               '02/04/2025,Rent,500,,11500\n')
    ledger = page.locator('[data-key=ledger]')
    for tool in [BANK,ANNUAL,TALLY]:
        page.goto((ROOT/tool/'index.html').as_uri())
        upload(page,opening)
        preview(page,tool)
        book = workbook(page)
        assert book['Exceptions']['A2'].value=='Invalid'
        assert 'Opening balance' in book['Exceptions']['J2'].value
        if tool==TALLY:
            expect(page.locator('#xml-actions')).to_be_hidden()
            assert book['Vouchers']['D2'].value in ('',None)
        else:
            assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==-500
            if tool==ANNUAL:
                assert list(book['Annual totals'].values)[1][4:8]==(1,0,500,-500)
        upload(page,opening.replace(',,12000,12000',',0,0,12000'))
        preview(page,tool)
        if tool==TALLY:
            assert [v.findtext('VOUCHERTYPENAME') for v in vouchers(page)]==['Payment']
        assert workbook(page)['Exceptions'].max_row==1
        upload(page,'Date,Narration,Transaction,,Balance\n,,Debit,Credit,\n04/04/2025,Rent,50,,500\n')
        expect(page.locator('.header-row')).to_have_value('2')
        preview(page,tool)
        assert workbook(page)['Exceptions'].max_row==1
        upload(page,'Date,Amount,Dr / Cr\n04/04/25,-500,\n05/04/25,500,CR\n')
        preview(page,tool)
        assert 'Missing Dr / Cr' in workbook(page)['Exceptions']['J2'].value
        if tool==TALLY:
            expect(page.locator('#xml-actions')).to_be_hidden()
        if tool==BANK:
            continue

        for cols,values,index in [('Category,Counter ledger','NEFT,Office rent','5'),
                                  ('Counter_Ledger,Category','Office rent,NEFT','4'),
                                  ('Category,Tally-ledger','NEFT,Office rent','5')]:
            upload(page,f'Date,Description,Debit,Credit,{cols}\n30/06/2025,Rent,7500,,{values}\n')
            expect(ledger).to_have_value(index)
            preview(page,tool)
            if tool==TALLY:
                assert vouchers(page)[0].findtext('.//LEDGERNAME')=='Office rent'
            else:
                assert workbook(page)['Ledger totals']['B2'].value=='Office rent'
        upload(page,'Date,Debit,Ledger,Ledger name\n01/05/25,90,One,Two\n')
        expect(ledger).to_have_value('choose')
        expect(page.locator('#run')).to_be_disabled()
        ledger.select_option('3')
        preview(page,tool)
        if tool==TALLY:
            assert vouchers(page)[0].findtext('.//LEDGERNAME')=='Two'
        else:
            assert workbook(page)['Ledger totals']['B2'].value=='Two'
        ledger.select_option('')
        expect(page.locator('#results')).to_be_hidden()
        expect(page.locator('#run')).to_be_enabled()
        if tool==TALLY:
            expect(page.locator('#counter-field')).to_be_visible()
            expect(page.locator('#reviewed')).not_to_be_checked()
        else:
            upload(page,'Date,Debit,Credit,Ledger\n01/04/25,100,,Café\n02/04/25,10,,Cafe\u0301\n31/04/25,,99999,X\n,,5000,Y\n')
            preview(page,tool)
            report = workbook(page)
            assert report['Ledger totals'].max_row==2
            totals=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
            assert totals[1][4:8]==['2','0','110','-110'] and totals[2]==[]
            assert ['Source rows','4'] in totals and ['Invalid rows excluded','2'] in totals
            assert any(r and r[0]=='Basis' and 'Opening balances excluded' in r[1] for r in totals)
    print('Opening amounts, direction checks, ledger priority, manual choice, NFC and CSV exclusions passed',flush=True)

    newest = ('Date,Narration,Reference,Debit,Credit,Balance,Counter ledger\n'
              '31/03/2026,Rent,P-105,7500,,38849.50,Rent\n'
              '10/10/2025,Fee,R-104,,18000,46349.50,Fees\n'
              '04/04/2025,Fee,R-101,,25000,28349.50,Fees\n'
              '01/04/2025,Balance B/F,,,,3349.50,\n')
    upload(page,newest)
    preview(page,TALLY)
    assert [v.findtext('DATE') for v in vouchers(page)]==['20250404','20251010','20260331']
    book=workbook(page)
    assert book['Vouchers']['B2'].value==2 and book['Vouchers']['C2'].value=='2026-03-31'
    info=dict(book['Summary'].iter_rows(max_col=2,values_only=True))
    assert info['Balance pairs checked']==3 and info['Source order']=='Newest first'
    assert info['Voucher dates']=='2025-04-04 to 2026-03-31'
    upload(page,'Date,Reference,Amount,Balance\n04/04/2025,R-2,-100,900\n04/04/2025,R-1,200,1000\n')
    preview(page,TALLY)
    expect(page.locator('#totals')).to_contain_text('same-day')
    page.select_option('#order','newest')
    preview(page,TALLY)
    assert [v.findtext('REFERENCE') for v in vouchers(page)]==['R-1','R-2']
    assert workbook(page)['Exceptions'].max_row==1
    upload(page,'Date,Reference,Debit\n31/03/25,-,1\n01/04/25,-,2\n02/04/25,NA,3\n03/04/25,NA,4\n04/04/25,0,5\n05/04/25,0,6\n')
    preview(page,TALLY)
    expect(page.locator('#totals')).to_contain_text('Multiple financial years')
    expect(page.locator('#totals')).to_contain_text('ambiguous text dates')
    assert workbook(page)['Exceptions'].max_row==1
    assert [v.findtext('REFERENCE') for v in vouchers(page)][-2:]==['0','0']

    book = openpyxl.Workbook()
    book.active.title='HDFC'
    for sheet in [book.active,book.create_sheet('ICICI')]:
        sheet.append(['Date','Amount'])
        sheet.append(['31/03/25',-500])
    upload(page,excel(book))
    preview(page,TALLY)
    page.check('#reviewed')
    page.select_option('.sheet','ICICI')
    for field in ['#bank-ledger','#counter']:
        expect(page.locator(field)).to_have_value('')
    expect(page.locator('#reviewed')).not_to_be_checked()
    expect(page.locator('#download-xml')).to_be_disabled()
    expect(page.locator('#results')).to_be_hidden()
    print('Tally chronology, review order, dates, multiple years, references and worksheet reset passed',flush=True)

    book = openpyxl.Workbook()
    book.active.append(['Date','Debit','Reference'])
    book.active.append(['01/04/2025',100,'=1-1'])
    data=excel(book)
    upload(page,data)
    expect(page.locator('#config-0')).to_contain_text('Cell C2')
    expect(page.locator('#config-0')).to_contain_text('uncalculated formula')
    expect(page.locator('#actions')).to_be_hidden()
    # The same formula with a cached numeric zero must remain usable.
    cached=BytesIO()
    with ZipFile(BytesIO(data)) as src,ZipFile(cached,'w') as dst:
        for name in src.namelist():
            raw=src.read(name)
            if name=='xl/worksheets/sheet1.xml':
                raw=raw.replace(b'</f><v></v>',b'</f><v>0</v>')
            dst.writestr(name,raw)
    upload(page,cached.getvalue())
    preview(page,TALLY)
    assert vouchers(page)[0].findtext('REFERENCE')=='0'
    # The bundled reader represents both uncached Boolean results and cached
    # FALSE as false. Preserve the latter, but flag both cases for review.
    for cache in [b'',b'<v>0</v>',b'<v>1</v>']:
        binary=BytesIO()
        with ZipFile(BytesIO(data)) as src,ZipFile(binary,'w') as dst:
            for name in src.namelist():
                raw=src.read(name)
                if name=='xl/worksheets/sheet1.xml':
                    raw=raw.replace(b'<c r="C2"><f>1-1</f><v></v>',b'<c r="C2" t="b"><f>1=2</f>'+cache)
                dst.writestr(name,raw)
        upload(page,binary.getvalue())
        preview(page,TALLY)
        row=list(workbook(page)['Vouchers'].values)[1]
        if cache==b'<v>1</v>':
            assert row[0]=='Ready' and row[7]=='true'
        else:
            assert row[0]=='Review' and row[7]=='false' and 'FALSE formula result in C2' in row[9]
    assert not errors, errors
    page.context.close()
    print('Uncalculated formula and cached zero checks passed',flush=True)


def check_boundaries(browser):
    page,errors = session(browser,'Asia/Kolkata')
    head = 'Date,Narration,Debit,Credit,Balance\n'
    rent = '02/04/2025,Rent,500,,11500\n'
    opening = '01/04/2025,B/F,,,12000\n'
    closing = '31/03/2026,To Balance c/f,,,11500\n'
    for tool in [BANK,ANNUAL,TALLY]:
        page.goto((ROOT/tool/'index.html').as_uri())
        for data in [head+'01/04/2025,B/F,,12000,12000\n'+rent,
                     head+rent+'01/04/2025,By Balance B/F,,12000,12000\n',
                     head+opening+rent+'31/03/2026,To Balance c/f,11500,,0\n']:
            upload(page,data)
            preview(page,tool)
            book=workbook(page)
            invalid=[r for r in book['Exceptions'].values if r[0]=='Invalid']
            assert len(invalid)==1 and 'transaction amount' in invalid[0][9]
            if tool==TALLY:
                expect(page.locator('#xml-actions')).to_be_hidden()
                assert invalid[0][3] in ('',None)
            else:
                assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==-500
                if tool==ANNUAL:
                    csv_rows=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
                    assert csv_rows[1][4:8]==['1','0','500','-500']
                    assert ['Invalid rows excluded','1'] in csv_rows
        upload(page,head+closing+rent+opening)
        preview(page,tool)
        book=workbook(page)
        summary=dict(book['Summary'].iter_rows(max_col=2,values_only=True))
        assert summary['Closing rows skipped']==summary['Opening rows skipped']==1
        assert summary['Balance pairs checked']==2
        assert book['Exceptions'].max_row==1
        if tool==TALLY:
            xml=vouchers(page)
            assert len(xml)==1 and xml[0].findtext('VOUCHERTYPENAME')=='Payment'
            assert xml[0].findtext('.//AMOUNT')=='-500.00'
        if tool==ANNUAL:
            assert list(book['Annual totals'].values)[1][4:8]==(1,0,500,-500)

        directions='Date,Narration,Amount,Dr / Cr,Counter ledger\n'
        for data in ['01/04/2025,Rent,500,-,Rent\n02/04/2025,Utility,200,-,Utility\n',
                     '01/04/2025,Rent,-500,/,Rent\n02/04/2025,Utility,200,?,Utility\n']:
            upload(page,directions+data)
            preview(page,tool)
            book=workbook(page)
            assert [r[0] for r in list(book['Exceptions'].values)[1:]]==['Invalid','Invalid']
            if tool==TALLY:
                expect(page.locator('#xml-actions')).to_be_hidden()
            elif tool==ANNUAL:
                assert book['Annual totals'].max_row==1
                expect(page.locator('#download-csv')).to_be_disabled()
            else:
                assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==0
        upload(page,directions+'01/04/25,Rent,500 DR,-,Rent\n02/04/25,Utility,200,DR,Utility\n')
        preview(page,tool)
        book=workbook(page)
        if tool==TALLY:
            assert [v.findtext('VOUCHERTYPENAME') for v in vouchers(page)]==['Payment','Payment']
        else:
            assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==-700
        upload(page,'Date,Narration,Amount,Indicator,Balance\n,,,DR,\n02/04/2025,Rent,200,DR,11300\n')
        expect(page.locator('.header-row')).to_have_value('1')
        if tool==BANK:
            continue

        ledger=page.locator('[data-key=ledger]')
        for column in ['Party ledger','Counter ledger (Tally)','Contra ledger','Counter A/c','GL Account','Tally A/c','Expense Account']:
            upload(page,f'Date,Category,Narration,Debit,Credit,{column}\n30/06/25,NEFT,Office rent,7500,,Office rent\n')
            expect(ledger).to_have_value('choose')
            expect(page.locator('#run')).to_be_disabled()
            ledger.select_option('5')
            preview(page,tool)
            if tool==TALLY:
                assert vouchers(page)[0].findtext('.//LEDGERNAME')=='Office rent'
            else:
                assert workbook(page)['Ledger totals']['B2'].value=='Office rent'
        upload(page,'Date,Description,Credit,Balance,Counter ledger\n01/04/25,Capital introduced,50000,50000,Opening Balance Equity\n')
        preview(page,tool)
        expect(page.locator('#download')).to_be_disabled()
        page.select_option('#row-decisions select','keep')
        if tool==TALLY:
            assert [e.text for e in vouchers(page)[0].findall('.//LEDGERNAME')]==['Bank','Opening Balance Equity']
        else:
            assert workbook(page)['Ledger totals']['B2'].value=='Opening Balance Equity'

        book=openpyxl.Workbook()
        book.active.append(['Date','Debit','Counter ledger'])
        book.active.append(['01/04/25',100,'="Office"&" rent"'])
        missing=BytesIO()
        with ZipFile(BytesIO(excel(book))) as src,ZipFile(missing,'w') as dst:
            for name in src.namelist():
                data=src.read(name)
                if name=='xl/worksheets/sheet1.xml':
                    data=data.replace(b'<c r="C2">',b'<c r="C2" t="str">').replace(b'</f><v></v>',b'</f>')
                dst.writestr(name,data)
        upload(page,missing.getvalue())
        preview(page,tool)
        row=list(workbook(page)['Exceptions'].values)[1]
        assert 'Blank formula result in C2' in row[9],row
        if tool==TALLY:
            expect(page.locator('#xml-actions')).to_be_hidden()
        else:
            assert row[0]=='Review'
    assert not errors,errors
    page.context.close()
    print('Balance markers, punctuation, inline directions, header and ledger ambiguity and blank formula results passed',flush=True)


def check_classification(browser):
    page,errors=session(browser,'Asia/Kolkata')
    head='Date,Narration,Debit,Credit,Balance\n'
    rent='01/04/25,Opening balance,,,12000\n02/04/25,Rent,500,,11500\n'
    for tool in [BANK,ANNUAL,TALLY]:
        page.goto((ROOT/tool/'index.html').as_uri())
        for end in ['Closing balance (Rs.),11500,,0','Balance carried over,11500,,0','Total,500,,']:
            upload(page,head+rent+'31/03/26,'+end+'\n')
            preview(page,tool)
            book=workbook(page)
            assert book['Exceptions']['A2'].value=='Invalid' and book['Exceptions']['B2'].value==4
            if tool==TALLY:
                expect(page.locator('#xml-actions')).to_be_hidden()
            else:
                assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==-500
        upload(page,head+'01/04/25,Opening balance,,,10000\n02/04/25,CD 101 Cash Deposit at Branch,,50000,60000\n'
               '03/04/25,Balance 50% payment to vendor,10000,,50000\n04/04/25,BD 450123 Bank Draft Issuance,5000,,45000\n'
               '05/04/25,Office rent,500,,44500\n')
        preview(page,tool)
        book=workbook(page)
        assert book['Exceptions'].max_row==1
        assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Balance pairs checked']==4
        if tool==TALLY:
            assert [v.findtext('.//AMOUNT') for v in vouchers(page)]==['-50000.00','-10000.00','-5000.00','-500.00']
        elif tool==ANNUAL:
            totals=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
            assert totals[1][4:8]==['4','50000','15500','34500']
        else:
            assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==34500
        upload(page,head+rent+'31/03/26,Final payment,11500,,0\n')
        preview(page,tool)
        choice=page.locator('#row-decisions select')
        expect(choice).to_have_value('')
        for button in ['#download','#download-csv']:
            expect(page.locator(button)).to_be_disabled()
        if tool==TALLY:
            expect(page.locator('#xml-actions')).to_be_hidden()
        page.set_viewport_size(dict(width=320,height=740))
        assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
        page.set_viewport_size(dict(width=1280,height=840))
        choice.select_option('keep')
        book=workbook(page)
        if tool==TALLY:
            assert len(vouchers(page))==2
        else:
            assert dict(book['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==-12000
        choice.select_option('exclude')
        book=workbook(page)
        info=dict(book['Summary'].iter_rows(max_col=2,values_only=True))
        assert info['Summary rows excluded by user']==1 and info['Invalid rows']==0
        assert book['Vouchers' if tool==TALLY else 'Transactions']['A4'].value=='Excluded'
        if tool==TALLY:
            expect(page.locator('#reviewed')).not_to_be_checked()
            assert [v.findtext('.//AMOUNT') for v in vouchers(page)]==['-500.00']
        else:
            assert info['Net movement']==-500
            csv_rows=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
            if tool==ANNUAL:
                assert ['Summary rows excluded by user','1'] in csv_rows and csv_rows[1][7]=='-500'
            else:
                assert csv_rows[-1][0]=='Excluded'
        page.select_option('#order','oldest')
        expect(page.locator('#results')).to_be_hidden()
        page.click('#run')
        expect(choice).to_have_value('')
        # Excluding the only debit must reactivate the unsigned-credit gate.
        upload(page,'Date,Narration,Amount,Balance\n01/04/25,Receipt,100,300\n02/04/25,Final,-300,0\n')
        preview(page,tool)
        choice.select_option('exclude')
        expect(page.locator('#confirm-credits')).to_be_visible()
        expect(page.locator('#results')).to_be_hidden()
        expect(page.locator('#undo-exclusion')).to_have_text('Undo change')
        page.click('#undo-exclusion')
        expect(choice).to_have_value('')
        expect(page.locator('#confirm-credits')).to_be_hidden()
        choice.select_option('exclude')
        page.check('#confirm-credits')
        page.click('#run')
        expect(choice).to_have_value('exclude')
        if tool==TALLY:
            assert [v.findtext('VOUCHERTYPENAME') for v in vouchers(page)]==['Receipt']
        else:
            assert dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==100
        upload(page,'Date,Narration,Amount,,Balance\n,,Dr,Cr,\n04/04/25,Rent,50,,500\n05/04/25,Fee,,70,570\n')
        expect(page.locator('.header-row')).to_have_value('2')
        preview(page,tool)
        if tool==TALLY:
            assert [v.findtext('VOUCHERTYPENAME') for v in vouchers(page)]==['Payment','Receipt']
        else:
            assert dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==20
        upload(page,'Date,Narration,Txn Value,Indicator,Balance\n,,500,DR,\n02/04/25,Rent,200,DR,11300\n')
        expect(page.locator('.header-row')).to_have_value('1')
        upload(page,'Date,Narration,Amount,Dr / Cr\n01/04/25,Adjustment,+500,DR\n')
        preview(page,tool)
        assert 'Conflicting sign' in workbook(page)['Exceptions']['J2'].value
        if tool==TALLY:
            expect(page.locator('#xml-actions')).to_be_hidden()
        if tool!=BANK:
            for pair,values,index in [('Ledger,Counter ledger (Tally)','Bank,Office rent','4'),
                                      ('Party ledger,Ledger','Office rent,Bank','3')]:
                upload(page,f'Date,Narration,Debit,{pair}\n01/04/25,Rent,500,{values}\n')
                expect(page.locator('#run')).to_be_disabled()
                page.select_option('[data-key=ledger]',index)
                preview(page,tool)
                if tool==TALLY:
                    assert vouchers(page)[0].findtext('.//LEDGERNAME')=='Office rent'
                else:
                    assert workbook(page)['Ledger totals']['B2'].value=='Office rent'
    assert not errors,errors
    page.context.close()
    print('Balance and total exclusions, genuine postings, row decisions, split headers, signs and ledger choices passed',flush=True)


def check_reconciliation(browser):
    page, errors=session(browser,'Asia/Kolkata')
    header='Date,Narration,Reference,Debit,Credit,Balance\n'
    opening='01/04/2025,Opening balance,,,,12000'
    rent='02/04/2025,Rent,R1,500,,11500'
    may='02/05/2025,Rent,R2,500,,11000'
    closing='31/03/2026,Closing balance,,,,11000'
    hint=page.locator('#row-decisions select')
    xml=page.locator('#xml-actions')
    for tool in [BANK,ANNUAL,TALLY]:
        page.goto((ROOT/tool/'index.html').as_uri())
        def load(rows,reverse=False,head=header):
            upload(page,head+'\n'.join(rows[::-1] if reverse else rows)+'\n')
            preview(page,tool)

        for reverse in (False,True):
            for rows,net,invalid in [
                ([opening,rent,'30/04/25,Total for April,,500,,',may,closing],-1000,1),
                ([opening,rent,'15/04/25,,Balance c/f to next page,11500,,0','16/04/25,Internet,P-2,1000,,10500'],-1500,1),
                ([opening,rent,'31/03/26,,To Balance c/f,11500,,0','31/03/26,Total,,12000,,'],-500,2)
            ]:
                load(rows,reverse)
                book=workbook(page)
                info=dict(book['Summary'].iter_rows(max_col=2,values_only=True))
                assert info['Invalid rows']==invalid,info
                if tool==TALLY:
                    expect(xml).to_be_hidden()
                    assert info['Payments (INR)']==-net and info['XML available']=='No'
                else:
                    assert info['Net movement']==net
                exported=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
                if tool==ANNUAL:
                    assert exported[1][7]==str(net)
                    for name in ['Quarterly totals','Monthly totals','Ledger totals']:
                        assert sum(r[-2] for r in list(book[name].values)[1:])==net
                else:
                    assert sum(r[0]=='Invalid' for r in exported[1:])==invalid

            load([opening,rent,'30/04/25,Transfer,F1,500,,',may,closing],reverse)
            expect(page.locator('#totals')).to_contain_text('source rows 3–5')
            info=dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))
            assert info['Balance pairs checked']==3 and info['Running balance differences']==1
            assert info['Closing difference (INR)']==500 and info['Expected closing balance (INR)']==10500
            if tool==TALLY:
                expect(xml).to_be_hidden()
                assert info['XML available']=='No'
            elif tool==ANNUAL:
                csv_rows=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
                assert ['Closing difference (INR)','500'] in csv_rows

            load([opening,rent,'30/04/25,Subtotal for branch A,,500,,',may,closing],reverse)
            expect(hint).to_have_value('')
            expect(page.locator('#download')).to_be_disabled()
            expect(page.locator('#download-csv')).to_be_disabled()
            hint.select_option('keep')
            expect(page.locator('#totals')).to_contain_text('Closing difference')
            if tool==TALLY:
                expect(xml).to_be_hidden()
            hint.select_option('exclude')
            book=workbook(page)
            info=dict(book['Summary'].iter_rows(max_col=2,values_only=True))
            assert info['Summary rows excluded by user']==1 and info['Closing difference (INR)']==0
            assert info['Running balance differences']==0 and info['Invalid rows']==0
            row=list(book['Vouchers' if tool==TALLY else 'Transactions'].values)[3]
            assert row[:2]==('Excluded',4)
            if tool==TALLY:
                assert [v.findtext('REFERENCE') for v in vouchers(page)]==['R1','R2']
                hint.select_option('keep')
                expect(xml).to_be_hidden()
                expect(page.locator('#reviewed')).not_to_be_checked()
            else:
                assert info['Net movement']==-1000

            load([opening,rent.replace('Rent','Total Energies Fuel').replace('11500',''),may,closing],reverse)
            hint.select_option('keep')
            info=dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))
            assert info['Running balance differences']==info['Closing difference (INR)']==0
            assert info['Balance pairs checked']==2
            if tool==TALLY:
                assert [v.findtext('REFERENCE') for v in vouchers(page)]==['R1','R2']

        # Even when the closing balance agrees, conflicting intermediate
        # balances must prevent Tally import.
        load([opening,rent.replace('11500','11499.99'),may,closing])
        info=dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))
        assert info['Closing difference (INR)']==0 and info['Running balance differences']==2
        if tool==TALLY:
            expect(xml).to_be_hidden()
            assert info['XML available']=='No'
        upload(page,'Bank statement,,,,,\n1. S.No,Date,Narration,Debit,Credit,Balance\n1,02/04/25,Rent,500,,11500\n')
        expect(page.locator('.header-row')).to_have_value('2')
        preview(page,tool)
        assert workbook(page)['Exceptions'].max_row==1
        load(['01/04/25,Cash deposit at branch,C/D,,50000,62000','02/04/25,Rent,FWD,500,,61500'],
             head=header.replace('Reference','Txn Code'))
        if tool==TALLY:
            assert [v.findtext('VOUCHERTYPENAME') for v in vouchers(page)]==['Receipt','Payment']
        else:
            assert dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))['Net movement']==49500
    assert not errors,errors
    page.context.close()
    print('Interior totals, carry-overs, balance spans, closing checks, XML gate and genuine movements passed',flush=True)


def check_page_pairs(browser):
    page,errors=session(browser,'Asia/Kolkata')
    header='Date,Narration,Reference,Debit,Credit,Balance'
    start='01/04/25,Opening balance,,,,12000'
    rent='02/04/25,Rent,P-1,500,,11500'
    internet='16/04/25,Internet,P-2,1000,,10500'
    close='31/03/26,Closing balance,,,,10500'
    choices=page.locator('#row-decisions select')
    xml=page.locator('#xml-actions')
    def totals(book):
        return dict(book['Summary'].iter_rows(max_col=2,values_only=True))

    for tool in [BANK,ANNUAL,TALLY]:
        page.goto((ROOT/tool/'index.html').as_uri())
        sheet='Vouchers' if tool==TALLY else 'Transactions'
        for reverse in (False,True):
            def statement(a,b,column=1):
                out=['15/04/25','Page transfer' if column==6 else '','','11500','','0','']
                incoming=['15/04/25',out[1],'','','11500','11500','']
                out[column],incoming[column]=a,b
                rows=[start+',',rent+',',','.join(out),','.join(incoming),internet+',',close+',']
                upload(page,'\n'.join([header+',Statement text']+(rows[::-1] if reverse else rows))+'\n')
                preview(page,tool)

            for a,b,column in [('Balance carried to next page','Balance brought from previous page',1),
                        ('Balance c/f to page 2','Balance b/f from page 1',1),
                        ('Balance C/F to next sheet','Balance B/F from previous sheet',1),
                        ('Balance C/F to P. 2','Balance B/F from P. 1',2),
                        ('Balance as on 15-Apr-2025 c/f','Balance as on 15-Apr-2025 b/f',1),
                        ('Balance on 15/04/2025 carried over','Balance on 15/04/2025 brought over',2),
                        ('Closing balance carried to next page','Opening balance brought from previous page',6),
                        ('Balance c/f (Page 2)','Balance b/f (Page 1)',6)]:
                statement(a,b,column)
                expect(choices).to_have_count(1)
                for text in [a,b,'Row 4','Row 5']:
                    expect(page.locator('#row-decisions')).to_contain_text(text)
                expect(page.locator('#download')).to_be_disabled()
                expect(page.locator('#download-csv')).to_be_disabled()
                if tool==TALLY:
                    expect(xml).to_be_hidden()
                page.set_viewport_size(dict(width=320,height=740))
                assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                page.set_viewport_size(dict(width=1280,height=840))
                choices.select_option('exclude')
                book=workbook(page)
                info=totals(book)
                assert info['Summary rows excluded by user']==2 and info['Invalid rows']==0
                assert info['Movements without a balance comparison']==0
                assert info['Closing difference (INR)']==0 and info['Balance pairs checked']==3
                assert [r[1] for r in book[sheet].values if r[0]=='Excluded']==[4,5]
                data=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
                if tool==ANNUAL:
                    assert data[1][4:8]==['2','0','1500','-1500']
                    for tab in ['Annual totals','Quarterly totals','Monthly totals','Ledger totals']:
                        values=list(book[tab].values)[1:]
                        assert sum(r[-4] for r in values)==0 and sum(r[-3] for r in values)==1500
                else:
                    assert [r[1] for r in data if r[0]=='Excluded']==['4','5']
                if tool==TALLY:
                    assert info['Payments (INR)']==1500 and info['Receipts (INR)']==0
                    assert [(v.findtext('REFERENCE'),v.findtext('VOUCHERTYPENAME'),v.findtext('.//AMOUNT'))
                            for v in vouchers(page)]==[('P-1','Payment','-500.00'),('P-2','Payment','-1000.00')]
                else:
                    assert info['Debit']==1500 and info['Credit']==0
                choices.select_option('keep')
                if tool==TALLY:
                    expect(page.locator('#reviewed')).not_to_be_checked()
                kept=totals(workbook(page))
                assert kept['Summary rows excluded by user']==0
                if tool==TALLY:
                    assert kept['Payments (INR)']==13000 and kept['Receipts (INR)']==11500
                    assert len(vouchers(page))==4
                choices.select_option('')
                expect(page.locator('#download')).to_be_disabled()
                if tool==TALLY:
                    expect(xml).to_be_hidden()
            statement('Deposit paid','Deposit refunded')
            expect(choices).to_have_count(0)
            info=totals(workbook(page))
            if tool==TALLY:
                assert len(vouchers(page))==4
                assert info['Payments (INR)']==13000 and info['Receipts (INR)']==11500
            else:
                assert info['Debit']==13000 and info['Credit']==11500

            labels=['Page 1 total','Q1 Total','Period summary','Q1 FY26 total','FY 2025-26 total',
                    'Week 1 total','H1 total','Half-yearly total','Sheet 1 total']
            rows=['01/04/25,Rent,500,']+[f'02/04/25,{name},500,' for name in labels]+['05/04/25,Internet,1000,']
            upload(page,'Date,Narration,Debit,Credit\n'+'\n'.join(rows[::-1] if reverse else rows)+'\n')
            preview(page,tool)
            info=totals(workbook(page))
            assert info['Invalid rows']==len(labels) and info['Movements without a balance comparison']==2
            if tool==TALLY:
                expect(xml).to_be_hidden()
                assert info['Payments (INR)']==1500
            else:
                assert info['Net movement']==-1500
            if tool==ANNUAL:
                data=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
                assert data[1][4:8]==['2','0','1500','-1500']

            rows=[start,rent,internet,'19/04/25,Q1 FY26 total,,1500,,']
            upload(page,'\n'.join([header]+(rows[::-1] if reverse else rows))+'\n')
            preview(page,tool)
            info=totals(workbook(page))
            assert info['Invalid rows']==1 and info['Statement net movement (INR)']==-1500
            if tool==TALLY:
                expect(xml).to_be_hidden()

            rows=['02/04/25,Rent,P-1,500,','15/04/25,Page transfer,Q1 FY26 total,500,','16/04/25,Internet,P-2,1000,']
            upload(page,'Date,Narration,Reference,Debit,Credit\n'+'\n'.join(rows[::-1] if reverse else rows)+'\n')
            preview(page,tool)
            info=totals(workbook(page))
            assert info['Invalid rows']==1 and info['Statement net movement (INR)']==-1500
            if tool==TALLY:
                expect(xml).to_be_hidden()

            rows=['01/04/25,,FX-1,,50000,62000,Forward',rent.replace('11500','61500')+',NEFT']
            upload(page,'\n'.join([header+',Mode']+(rows[::-1] if reverse else rows))+'\n')
            preview(page,tool)
            expect(choices).to_have_count(1)
            expect(page.locator('#row-decisions')).to_contain_text('FX-1')
            expect(page.locator('#download')).to_be_disabled()
            if tool==TALLY:
                expect(xml).to_be_hidden()
            choices.select_option('keep')
            info=totals(workbook(page))
            assert info['Invalid rows']==0 and info['Statement net movement (INR)']==49500
            if tool==TALLY:
                assert [v.findtext('REFERENCE') for v in vouchers(page)]==['FX-1','P-1']

        upload(page,'\n'.join([header,rent,internet,'18/04/25,Phone,P-3,100,,'])+'\n')
        preview(page,tool)
        page.select_option('#filter','unchecked')
        expect(page.locator('.sheet-wrap tbody tr')).to_have_count(2)
        book=workbook(page)
        assert totals(book)['Movements without a balance comparison']==2
        rows=list(book[sheet].values)
        col=rows[0].index('Balance check')
        assert [r[col] for r in rows[1:]]==['Not checked','Compared','Not checked']
        assert 'No later balance' in rows[-1][9]
        data=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
        if tool==ANNUAL:
            assert ['Movements without a balance comparison','2'] in data
        else:
            assert data[-1][col]=='Not checked'
        if tool==TALLY:
            assert len(vouchers(page))==3

        for serial in ['1. S.No','1. Sr. No.']:
            upload(page,f',Date,Narration,Transaction,,Balance\n{serial},,,Debit,Credit,\n1,02/04/25,Rent,500,,11500\n')
            expect(page.locator('.header-row')).to_have_value('2')
            preview(page,tool)
            assert totals(workbook(page))['Invalid rows']==0
        upload(page,'Date,Narration,Debit,Credit,Balance,Mode\n01/04/25,Forex settlement,,50000,62000,Forward\n'
                    '02/04/25,Rent,500,,61500,NEFT\n')
        preview(page,tool)
        info=totals(workbook(page))
        if tool==TALLY:
            assert len(vouchers(page))==2 and info['Eligible voucher net (INR)']==49500
            upload(page,header+',Counter ledger\n'+start+',\n'+rent+',Office rent\n'+internet+',\n'+close+',\n')
            preview(page,tool)
            info=totals(workbook(page))
            assert info['Statement net movement (INR)']==-1500 and info['Eligible voucher net (INR)']==-500
            expect(xml).to_be_hidden()
        else:
            assert info['Net movement']==49500
    assert not errors,errors
    page.context.close()
    print('Paired page markers, refunds, gross totals, unchecked movements, headers and voucher scope passed',flush=True)


def check_offsetting(browser):
    page,errors=session(browser,'Asia/Kolkata')
    header='Date,Narration,Reference,Debit,Credit,Balance,Statement text'
    cross=['30/03/2025,Opening balance,,,,20000,','31/03/2025,March rent,P-1,1000,,19000,',
           '31/03/2025,31/03/2025 Closing balance,,19000,,0,',
           '01/04/2025,01/04/2025 Opening balance,,,19000,19000,',
           '02/04/2025,April rent,P-2,500,,18500,','03/04/2025,Closing balance,,,,18500,']
    year_end=[cross]
    for prefix in ['{} ', '{} - ', '{}: ', '({}) - ', '[{}] - ']:
        year_end.append([r.replace('31/03/2025 Closing balance',prefix.format('31/03/2025')+'Closing')
                          .replace('01/04/2025 Opening balance',prefix.format('01/04/2025')+'Opening') for r in cross])
    partial='Date,Narration,Reference,Debit,Credit'
    def without_balances(a,b):
        return ['02/04/25,Rent,P-1,500,',f'15/04/25,{a},,11500,',
                f'15/04/25,{b},,,11500','16/04/25,Internet,P-2,1000,']
    def with_markers(a,b,column):
        out=['15/04/25','Page transfer','','11500','','0','']
        inc=['15/04/25','Page transfer','','','11500','11500','']
        out[column],inc[column]=a,b
        return ['01/04/25,Opening balance,,,,12000,','02/04/25,Rent,P-1,500,,11500,',
                ','.join(out),','.join(inc),'16/04/25,Internet,P-2,1000,,10500,','30/04/25,Closing balance,,,,10500,']
    choices=page.locator('#row-decisions select')
    def blocked():
        expect(page.locator('#download')).to_be_disabled()
        expect(page.locator('#download-csv')).to_be_disabled()
        if tool==TALLY:
            expect(page.locator('#xml-actions')).to_be_hidden()
    for tool in [BANK,ANNUAL,TALLY]:
        page.goto((ROOT/tool/'index.html').as_uri())
        for reverse in (False,True):
            def load(head,rows):
                upload(page,'\n'.join([head]+(rows[::-1] if reverse else rows))+'\n')
                preview(page,tool)
            for head,rows in [
                *((header,case) for case in year_end),
                (partial,without_balances('Balance c/f - Co-op Bank','Balance b/f - Co-op Bank')),
                (partial,without_balances('Balance c/f to P. 2','Balance forward from P. 1')),
                (header,with_markers('C/F','B/F',2)),
                (header,with_markers('15/04/25 C/F','15/04/25 B/F',6)),
                (header,with_markers('15-Apr-2025 C.F.','15-Apr-2025 B.F.',1)),
                (header,with_markers('P. 1 Closing balance','P. 2 Opening balance',6)),
                (partial,without_balances('Balance c/f - Co-op Bank','Unlabelled'))
            ]:
                load(head,rows)
                singles='Unlabelled' in rows[2]
                expect(choices).to_have_count(2 if singles else 1)
                blocked()
                if singles:
                    expect(page.locator('#row-decisions')).to_contain_text('opposite amount')
                    choices.first.select_option('exclude')
                    blocked()
                    choices.last.select_option('exclude')
                else:
                    expect(choices).to_contain_text('Exclude both rows')
                    choices.select_option('exclude')
                book=workbook(page)
                info=dict(book['Summary'].iter_rows(max_col=2,values_only=True))
                assert info['Invalid rows']==0 and info['Summary rows excluded by user']==2
                assert info['Statement net movement (INR)']==-1500
                if head==header:
                    assert info['Running balance differences']==info['Closing difference (INR)']==0
                if rows in year_end:
                    sheet=list(book['Vouchers' if tool==TALLY else 'Transactions'].values)
                    col=sheet[0].index('Narration' if tool==TALLY else 'Description')
                    labels=[r.split(',')[1] for r in rows[2:4]]
                    assert [r[col] for r in sheet if r[0]=='Excluded']==(labels[::-1] if reverse else labels)
                data=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
                if tool==ANNUAL:
                    expected=[-1000,-500] if rows in year_end else [-1500]
                    assert [r[7] for r in list(book['Annual totals'].values)[1:]]==expected
                    assert [int(r[7]) for r in data[1:len(expected)+1]]==expected
                    for tab in ['Annual totals','Quarterly totals','Monthly totals','Ledger totals']:
                        amounts=list(book[tab].values)[1:]
                        assert sum(r[-4] for r in amounts)==0 and sum(r[-3] for r in amounts)==1500
                else:
                    assert sum(r[0]=='Excluded' for r in data)==2
                if tool==TALLY:
                    exported=vouchers(page)
                    assert all(v.get('VCHTYPE')=='Payment' for v in exported)
                    actual=[(v.findtext('REFERENCE'),v.findtext('DATE'),v.findtext('.//AMOUNT')) for v in exported]
                    assert actual==([('P-1','20250331','-1000.00'),('P-2','20250402','-500.00')] if rows in year_end else
                                    [('P-1','20250402','-500.00'),('P-2','20250416','-1000.00')])
                    choices.first.select_option('')
                    blocked()
                    expect(page.locator('#reviewed')).not_to_be_checked()
                else:
                    assert info['Debit']==1500 and info['Credit']==0
            for a,b in [('31/03/2025 - Closing fee','01/04/2025: Opening ceremony'),
                        ('[31/03/2025] - Closing fee','(01/04/2025) - Opening ceremony')]:
                load(partial,without_balances(a,b))
                expect(choices).to_have_count(0)
                info=dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))
                assert info['Invalid rows']==0
                if tool==TALLY:
                    assert len(vouchers(page))==4
                else:
                    assert info['Debit']==13000 and info['Credit']==11500
            ordinary=with_markers('C/D','B/D',6)
            ordinary[2]='15/04/25,Balance payment to ABC Co.,P-3,11500,,0,C/D'
            ordinary[3]='15/04/25,Refund from ABC Co-op,R-3,,11500,11500,B/D'
            load(header,ordinary)
            expect(choices).to_have_count(0)
            if tool==TALLY:
                assert [v.findtext('REFERENCE') for v in vouchers(page)]==['P-1','P-3','R-3','P-2']
            else:
                info=dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))
                assert info['Debit']==13000 and info['Credit']==11500
    assert not errors,errors
    page.context.close()
    print('Year boundary, abbreviated carry markers, partial matches and genuine refunds passed',flush=True)


def check_separate_review(browser):
    page,errors=session(browser,'Asia/Kolkata')
    panel=page.locator('#row-decisions')
    choices=panel.locator('select')
    header='Date,Narration,Reference,Debit,Credit'
    rent='02/04/25,Rent,P-1,500,'
    out='15/04/25,Balance c/f,,11500,'
    refund='15/04/25,Refund from B.D. Traders,R-1,,11500'
    inc='15/04/25,Balance b/f,,,11500'
    internet='16/04/25,Internet,P-2,1000,'

    def blocked():
        expect(page.locator('#download')).to_be_disabled()
        expect(page.locator('#download-csv')).to_be_disabled()
        if tool==TALLY:
            expect(page.locator('#xml-actions')).to_be_hidden()
            expect(page.locator('#reviewed')).not_to_be_checked()
            expect(page.locator('#download-xml')).to_be_disabled()

    for tool in [BANK,ANNUAL,TALLY]:
        page.goto((ROOT/tool/'index.html').as_uri())
        for reverse in [False,True]:
            def load(rows,head=header):
                upload(page,'\n'.join([head]+(rows[::-1] if reverse else rows))+'\n')
                preview(page,tool)
            # The last case deliberately adds a strong but misleading clue
            # to the refund. A guessed pair must always be reversible.
            for case,middle in [('partial',[out,refund]),('full',[out,refund,inc]),
                                ('split',[out,refund.replace('Traders','Traders (B/F)')])]:
                load([rent,*middle,internet])
                blocked()
                if case=='split':
                    expect(choices).to_have_count(1)
                    expect(panel).to_contain_text('R-1')
                    choices.select_option('keep')
                    if tool==TALLY:
                        page.check('#reviewed')
                    choices.select_option('split')
                    blocked()
                    page.set_viewport_size(dict(width=320,height=740))
                    assert page.evaluate('document.documentElement.scrollWidth<=innerWidth')
                    page.set_viewport_size(dict(width=1280,height=840))
                    controls=panel.locator('.split-row')
                else:
                    controls=panel.locator('label')
                expect(controls).to_have_count(len(middle))
                for i in range(len(middle)):
                    blocked()
                    label=controls.nth(i)
                    expect(label.locator('select')).to_have_value('')
                    label.locator('select').select_option('keep' if 'Traders' in label.inner_text() else 'exclude')
                book=workbook(page)
                info=dict(book['Summary'].iter_rows(max_col=2,values_only=True))
                assert info['Invalid rows']==0 and info['Summary rows excluded by user']==len(middle)-1
                assert info['Statement net movement (INR)']==10000
                sheet='Vouchers' if tool==TALLY else 'Transactions'
                rows=list(book[sheet].values)
                assert [r[0] for r in rows[1:] if r[rows[0].index('Reference')]=='R-1']==['Review']
                data=list(csv.reader(StringIO(download(page,'#download-csv').decode('utf-8-sig'))))
                if tool==ANNUAL:
                    assert data[1][4:8]==['3','11500','1500','10000']
                    for name in ['Annual totals','Quarterly totals','Monthly totals','Ledger totals']:
                        amounts=list(book[name].values)[1:]
                        assert [sum(r[i] for r in amounts) for i in (-4,-3,-2)]==[11500,1500,10000]
                else:
                    assert sum(r[0]=='Excluded' for r in data)==len(middle)-1
                if tool==TALLY:
                    assert [(v.findtext('REFERENCE'),v.get('VCHTYPE'),
                             v.findtext('.//AMOUNT')) for v in vouchers(page)]==[
                        ('P-1','Payment','-500.00'),('R-1','Receipt','-11500.00'),('P-2','Payment','-1000.00')]
                else:
                    assert info['Debit']==1500 and info['Credit']==11500
                if case=='split':
                    controls.first.locator('select').select_option('')
                    blocked()
                    choices.first.select_option('exclude')
                    expect(choices).to_have_count(1)
                    if tool==TALLY:
                        assert len(vouchers(page))==2
                    choices.select_option('split')
                    blocked()
                    assert choices.evaluate_all('els=>els.map(el=>el.value)')==['split','','']
                    page.select_option('#order','newest' if reverse else 'oldest')
                    page.click('#run')
                    expect(choices).to_have_value('')
                    page.select_option('#order','auto')
            load([rent,'15/04/25,Page transfer,C/F,11500,','15/04/25,Page 1 total,,12000,',
                  '15/04/25,Page transfer,B/F,,11500',internet])
            expect(choices).to_have_count(2)
            choices.first.select_option('exclude')
            blocked()
            choices.last.select_option('exclude')
            info=dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))
            assert info['Invalid rows']==1 and info['Summary rows excluded by user']==2
            if tool==TALLY:
                expect(page.locator('#xml-actions')).to_be_hidden()
            else:
                assert info['Debit']==1500 and info['Credit']==0
            load(['02/04/25,B.O.B. Loan EMI,P-1,500,','03/04/25,C.O.D. Courier Charges,P-2,300,',
                  '04/04/25,U.C.O. Bank Transfer,P-3,200,'])
            expect(choices).to_have_count(0)
            assert dict(workbook(page)['Summary'].iter_rows(max_col=2,values_only=True))['Statement net movement (INR)']==-1000
    assert not errors,errors
    page.context.close()
    print('Independent row choices, genuine refunds, approval resets and interrupted markers passed',flush=True)


def check_dates(browser):
    for timezone in ['Asia/Kolkata','America/Los_Angeles','Pacific/Auckland']:
        page,errors = session(browser,timezone)
        page.goto((ROOT/ANNUAL/'index.html').as_uri())
        for iso,mac in [(True,False),(False,False),(False,True)]:
            book=openpyxl.Workbook(iso_dates=iso)
            if mac:
                book.epoch=openpyxl.utils.datetime.CALENDAR_MAC_1904
            sheet=book.active
            sheet.append(['Date','Debit'])
            sheet.append([datetime(2025,3,31,23,59,59,999000),123])
            sheet.append([date(2025,4,1),456])
            if iso:
                sheet['A2'].number_format=sheet['A3'].number_format='General'
            upload(page,excel(book))
            preview(page,ANNUAL)
            result=workbook(page)
            dates=[row[2] for row in list(result['Transactions'].values)[1:]]
            assert dates==['2025-03-31','2025-04-01'],(timezone,iso,mac,dates)
            assert result['Annual totals'].max_row==3
        assert not errors,errors
        page.context.close()
    print('Excel ISO, serial and Mac 1904 dates passed in three time zones')


def check_pages(browser):
    """PDF to Excel writes one sheet per page. No page may be dropped quietly."""
    head = ['Date','Narration','Ref No','Withdrawal','Deposit','Balance']
    def book(extra=None,names='Page {}'):
        out,balance,expected = openpyxl.Workbook(),1000,[]
        out.remove(out.active)
        for n in range(3):
            sheet = out.create_sheet(names.format(n+1))
            sheet.append(['EXAMPLE BANK'])
            # Column breaks are estimated per page, so page 2 has a spare column.
            shift = (lambda r: r[:2]+['']+r[2:]) if n==1 else (lambda r: r)
            sheet.append(shift(head))
            for i in range(4):
                debit,credit = (0,500+n*10+i) if i%2 else (100+n*10+i,0)
                balance += credit-debit
                expected.append((debit,credit))
                sheet.append(shift([f'{i+1:02d}/0{n+4}/2026',f'Entry {n}-{i}',f'R{n}{i}',f'{debit:.2f}' if debit else '',f'{credit:.2f}' if credit else '',f'{balance:.2f}']))
            sheet.append(['','',f'Page {n+1} of 3'])
        if extra:
            for row in (sheet := out.create_sheet(extra[0],extra[2])) and extra[1]:
                sheet.append(row)
        return excel(out),expected
    page,errors = session(browser,'Asia/Kolkata')
    notice = page.locator('.sheet-notice')
    for tool in (BANK,ANNUAL,TALLY):
        page.goto((ROOT/tool/'index.html').as_uri())
        data,expected = book()
        paid,received = (sum(x) for x in zip(*expected))
        upload(page,data)
        expect(notice).to_contain_text('Page 1 is 1–7, Page 2 is 8–12, Page 3 is 13–17')
        preview(page,tool)
        metrics = page.locator('#metrics')
        expect(metrics).to_contain_text('12')
        expect(metrics).to_contain_text(f'₹{paid:,.2f}')
        expect(metrics).to_contain_text(f'₹{received:,.2f}')
        expect(page.locator('#totals')).to_contain_text('11 balance pairs checked')
        if tool==TALLY:
            assert len(vouchers(page))==12
        summary = [r[:2] for r in workbook(page)['Summary'].values]
        assert any('Rows are numbered across 3 sheets' in str(v) for r in summary for v in r),summary
        # One page on its own says what is missing, on the page and in the report.
        page.select_option('.sheet','Page 2')
        expect(notice).to_contain_text('Only Page 2 is used. 2 other sheets have data and are not included: Page 1, Page 3.')
        preview(page,tool)
        expect(page.locator('#totals')).to_contain_text('Only Page 2 is used')
        # A cover page and a later page with other headings are named.
        upload(page,book(('Page 9',[['Dear customer'],['Thank you for banking with us'],['Branch','Pune']],0))[0])
        expect(notice).to_contain_text('1 other sheet has data and is not included: Page 9')
        preview(page,tool)
        expect(page.locator('#totals')).to_contain_text('Page 9')
        expect(metrics).to_contain_text(f'₹{paid:,.2f}')
        # Even a single row without headings is named.
        upload(page,book(('Page 9',[['01/07/2026','Late entry','','75','','']],3))[0])
        expect(notice).to_contain_text('not included: Page 9')
        # Rows above the repeated headings are kept, however the amount is written.
        for amount in ('75','75.5','1,075'):
            upload(page,book(('Page 9',[['EXAMPLE BANK'],['July 2026'],['01/07/2026','Late entry','',amount,'',''],head,['02/07/2026','Next','','5','','']],3))[0])
            expect(notice).to_contain_text('Page 9 is 18–19. 1 other line above repeated headings left out.')
            preview(page,tool)
            expect(metrics).to_contain_text(f'₹{paid+5+float(amount.replace(",","")):,.2f}')
        # A payee or reference that starts with PG is not a page number.
        for text,ref in (('PG RENT APR 26','R1'),('Page Industries 2201','R2'),('Rent','PG/021'),('Rent','PG 45')):
            upload(page,book(('Page 9',[['EXAMPLE BANK'],['01/07/2026',text,ref,'75','',''],['May 2026'],head,['02/07/2026','Next','','5','','']],3))[0])
            expect(notice).to_contain_text('Page 9 is 18–19. 1 other line above')
            preview(page,tool)
            expect(metrics).to_contain_text(f'₹{paid+80:,.2f}')
        # A page number beside or above the headings changes on every page.
        for spot in (2,6):
            numbered = openpyxl.load_workbook(BytesIO(book()[0]))
            for n,sheet in enumerate(numbered):
                sheet.insert_rows(2)
                sheet.cell(2,1,'Account 5010' if n<2 else 'Printed on')
                if n==2:
                    sheet.cell(2,3,'23/12/2026')
                sheet.cell(2,spot + (n==1) + (spot==6),f'Page {n+1} of 3')
            upload(page,excel(numbered))
            expect(notice).to_contain_text('Page 3 is 14–18. 1 other line above')
            preview(page,tool)
            expect(metrics).to_contain_text(f'₹{paid:,.2f}')
            if tool==TALLY:
                assert len(vouchers(page))==12
        # A covering letter first.
        upload(page,book(('Page 0',[['Dear customer'],['Statement enclosed']],0))[0])
        expect(notice).to_contain_text('not included: Page 0')
        preview(page,tool)
        expect(metrics).to_contain_text(f'₹{paid:,.2f}')
        # Ordinary workbooks still start with one sheet, such as one account each.
        upload(page,book(names='Account {}')[0])
        expect(notice).to_contain_text('Only Account 1 is used')
        page.select_option('.sheet',label='All sheets with the same headings')
        expect(notice).to_contain_text('Account 3 is 13–17')
        preview(page,tool)
        expect(metrics).to_contain_text(f'₹{paid:,.2f}')
    # Dr / Cr without a heading stays one column, wherever each page puts it.
    page.goto((ROOT/TALLY/'index.html').as_uri())
    marks = openpyxl.Workbook()
    for n,sheet in enumerate((marks.active,marks.create_sheet())):
        sheet.title = f'Page {n+1}'
        gap = ['']*n
        sheet.append(['Date','Narration',*gap,'Amount','','Balance'])
        for i in range(3):
            sheet.append([f'0{i+1+n*3}/04/2026',f'Entry {n}{i}',*gap,'100.00','Dr' if i else 'Cr',''])
    upload(page,excel(marks))
    page.locator('select[data-key=direction]').select_option('3')
    preview(page,TALLY)
    assert len(vouchers(page))==6
    page.goto((ROOT/'duplicate-invoice-finder'/'index.html').as_uri())
    register = openpyxl.Workbook()
    for n,sheet in enumerate((register.active,register.create_sheet())):
        sheet.title = f'Page {n+1}'
        sheet.append(['Supplier','Invoice Number','Invoice Date','Amount'])
        sheet.append(['Example Traders','INV-7','05/04/2026',1180])
        sheet.append(['Other Traders',f'X-{n}','06/04/2026',50])
    upload(page,excel(register))
    expect(notice).to_contain_text('Page 2 is 4–5')
    letter = register.create_sheet('Page 0',0)
    letter.append(['Please find the register enclosed'])
    upload(page,excel(register))
    expect(notice).to_contain_text('Page 2 is 4–5')
    expect(notice).to_contain_text('not included: Page 0')
    page.click('#run')
    expect(page.locator('#totals')).to_contain_text('not included: Page 0')
    assert not errors,errors
    page.context.close()
    print('Every page of a PDF workbook is combined or named')


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge')
        check_separate_review(browser)
        check_offsetting(browser)
        check_page_pairs(browser)
        check_reconciliation(browser)
        check_classification(browser)
        check_boundaries(browser)
        check_pages(browser)
        check_reports(browser)
        check_dates(browser)
        browser.close()
