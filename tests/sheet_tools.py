"""Exercise all three workflows offline using fictional CSV, BIFF8 and XLSX files."""
import csv
import datetime
from io import BytesIO
from pathlib import Path
import subprocess
import openpyxl
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
GSTIN = '33ABCDE1234F1Z5'
ROUTES = ['bank-statement-converter', 'gstr-1-reconciliation', 'gstr-2b-reconciliation']


def source(name, content):
    return dict(name=name, mimeType='application/octet-stream', buffer=content)


def returns_book():
    book = openpyxl.Workbook()
    book.active.title = 'Instructions'
    sheet = book.create_sheet('B2B')
    sheet.append(['Registered supplier invoices'])
    sheet.append(['GSTIN of supplier', 'Invoice details', None, 'Taxable value (₹)', 'Tax amount'])
    sheet.append([None, 'Invoice number', 'Invoice date', None, 'Integrated Tax (₹)', 'Central Tax (₹)', 'State/UT Tax (₹)'])
    for n, amount, tax in [(1, 150, 24), (2, 210, 37.80), (3, 350, 63)]:
        sheet.append([GSTIN, n, datetime.date(2026, 4, 1), amount, tax, 0, 0])
        sheet.cell(sheet.max_row, 2).number_format = '000'
    data = BytesIO()
    book.save(data)
    return data.getvalue()


def legacy():
    return subprocess.check_output(['node', '-e', """
        const X = require('./assets/sheets/xlsx.full.min.js');
        const book = X.utils.book_new();
        X.utils.book_append_sheet(book, X.utils.aoa_to_sheet([
          ['Date','Description','Debit','Credit','Balance'],
          ['01/06/2026','Rent',300,null,1200],['02/06/2026','Income',null,2000,3200]
        ]),'Transactions');
        process.stdout.write(X.write(book,{bookType:'biff8', type:'buffer'}));
    """], cwd=ROOT)


def test(browser):
    page = browser.new_page(viewport={'width':1280,'height':860}, reduced_motion='reduce')
    page.context.set_offline(True)
    page.set_default_timeout(7000)
    errors = []
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('request', lambda req: errors.append(req.url) if not req.url.startswith('file:') else None)

    def width():
        for w in (320,390,950,1280):
            page.set_viewport_size({'width': w, 'height': 860})
            assert page.evaluate("""() => [...document.querySelectorAll('main,.source-grid,.source-panel,.setup,.mapping,.run,.review-controls,.report-head,.paging,#metrics')].every(
                x=>x.scrollWidth<=x.clientWidth+2 && x.getBoundingClientRect().right<=innerWidth+1)"""), (page.url,w)

    def download(button='#download'):
        with page.expect_download() as event:
            page.click(button)
        path = event.value.path()
        if button=='#download':
            return openpyxl.load_workbook(BytesIO(path.read_bytes()),data_only=False)
        with path.open(encoding='utf-8-sig', newline='') as stream:
            return list(csv.reader(stream))

    def put(n,name,data):
        page.set_input_files('#file-'+str(n),source(name,data))
        expect(page.locator('#file-name-'+str(n))).to_have_text(name)

    def run():
        page.click('#run')
        expect(page.locator('#results')).to_be_visible()

    for route in ROUTES:
        page.goto((ROOT/route/'index.html').as_uri())
        width()
        page.hover('#sample')
        assert page.evaluate('document.querySelector("main").scrollWidth <= document.querySelector("main").clientWidth')
        width()
        page.click('#sample')
        width()
        run()
        page.click('#report-details summary')
        expect(page.locator('.audit-table').first).to_be_visible()
        width()
        book = download()
        if route==ROUTES[0]:
            for query in ['25,000.00','25000.00','1500.00','25,000','25000']:
                page.fill('#find',query)
                expect(page.locator('.sheet-wrap tbody tr')).to_have_count(1)
            page.fill('#find','')
        assert 'Exceptions' in book.sheetnames
        assert book['Exceptions'].max_row == (4 if route==ROUTES[0] else 5)
        page.select_option('#filter','exceptions')
        expect(page.locator('.sheet-wrap tbody tr')).to_have_count(book['Exceptions'].max_row-1)
        page.fill('#find','no matching text')
        expect(page.locator('.sheet-wrap tbody tr')).to_have_count(0)
        assert len(download('#download-csv')) == 6
        page.click('#reset')
        expect(page.locator('#results')).to_be_hidden()
        assert not page.locator('tbody').inner_text()
        assert not errors,errors
        print(route, 'samples, filters, exports and layout OK', flush=True)

    page.select_option('#return-type','GSTR-2A')
    purchases = ('GSTIN,Reference,Invoice Date,Taxable Value,IGST,CGST,SGST\n'
                 + ''.join(f'{GSTIN},{n},01-04-2026,{base},{tax},0,0\n'
                           for n,base,tax in [('001',100,18),('001',50,6),('002',210.01,37.8),('004',75,12),('005','oops',0)]))
    put(0,'books.csv',purchases.encode())
    put(1,'statement.xlsx',returns_book())
    expect(page.locator('#config-1 .header-row')).to_have_value('3')
    expect(page.locator('#config-1 .sheet')).to_have_value('B2B')
    page.select_option('#config-0 [data-key=invoice]','1')
    page.check('#config-0 .rollup')
    page.fill('#tolerance','0.01')
    run()
    book=download()
    assert list(book['Comparison'].values)[0][5]=='GSTR-2A taxable'
    assert [r[0] for r in list(book['Comparison'].values)[1:]]==['Matched','Within tolerance','Books only','Return only','Invalid']
    assert book['Comparison']['C2'].value=='001'
    assert book['Comparison']['M2'].value=='2, 3'
    assert book['Monthly totals']['D2'].value==435.01
    assert book['Monthly totals']['E2'].value==710
    assert book['Summary']['B2'].value==5
    assert book['Summary']['B3'].value==1
    page.fill('#tolerance','0')
    expect(page.locator('#results')).to_be_hidden()
    run()
    expect(page.locator('.sheet-wrap tbody tr').nth(1).locator('td').first).to_have_text('Mismatch')
    page.select_option('#return-type','GSTR-2B')
    expect(page.locator('#file-name-0')).to_have_text('books.csv')
    expect(page.locator('#file-name-1')).not_to_contain_text('statement.xlsx')
    expect(page.locator('#run')).to_be_hidden()
    put(0,'partial.csv',(purchases+'33ABCDE1234F1Z5,001,01-04-2026,oops,2,0,0\n').encode())
    put(1,'statement.xlsx',returns_book())
    page.select_option('#config-0 [data-key=invoice]','1')
    page.check('#config-0 .rollup')
    run()
    book=download()
    assert [r[0] for r in book['Comparison'].values if r[2]=='001']==['Incomplete','Invalid']
    assert book['Comparison']['G2'].value is None
    assert any(r[:3]==('GSTR-2B','statement.xlsx','B2B') for r in book['Summary'].values)
    put(0,'uncertain.csv',(purchases+',001,01-04-2026,50,9,0,0\n').encode())
    page.select_option('#config-0 [data-key=invoice]','1')
    page.check('#config-0 .rollup')
    run()
    book=download()
    assert [r[0] for r in book['Exceptions'].values if r[2]=='001']==['Check key','Invalid']
    assert book['Comparison']['G2'].value is None
    page.click('#reset')
    page.click('#sample')
    put(0,'books.csv',purchases.encode())
    expect(page.locator('#config-1 select')).to_have_count(0)
    expect(page.locator('#run')).to_be_hidden()
    print('Multi-level headers, numeric invoice masks, row counts, dates, tolerance and sample isolation OK',flush=True)

    page.goto((ROOT/ROUTES[0]/'index.html').as_uri())
    put(0,'legacy.xls',legacy())
    run()
    assert download()['Transactions']['H3'].value==3200
    masked=openpyxl.Workbook()
    masked.active.append(['Date','Description','Reference','Debit','Balance'])
    masked.active.append(['2026-06-01','Rent',7,12.34,87.66])
    for address in ('C2','D2','E2'):
        masked.active[address].number_format='00000'
    data=BytesIO()
    masked.save(data)
    put(0,'masked.xlsx',data.getvalue())
    run()
    transaction=download()['Transactions']
    assert [transaction[key].value for key in ('E2','F2','H2')]==['00007',12.34,87.66]
    assert download('#download-csv')[1][5]=='12.34'
    statement = ('Bank statement\nTxn Date,Narration,Reference,Amount,Dr/Cr,Closing Balance\n'
                 '02/06/2026,"=1+2",0001,"1,00,000.00",CR,100200\n'
                 '01/06/2026,"Books, paper",0002,100,DR,200\n'
                 '31/04/2026,Invalid,0003,20,CR,300\n')
    put(0,'bank.csv',statement.encode())
    expect(page.locator('.header-row')).to_have_value('2')
    run()
    book = download()
    assert book['Transactions']['D2'].value=='=1+2' and book['Transactions']['D2'].data_type=='s'
    assert book['Transactions']['E2'].value=='0001'
    assert book['Transactions']['I2'].value==0
    assert book['Transactions']['C2'].value=='2026-06-02'
    assert book['Transactions']['D3'].value=='Books, paper'
    assert [r[0] for r in list(book['Exceptions'].values)[1:]]==['Review','Invalid']
    assert 'unchecked after invalid row' in book['Exceptions']['J2'].value
    assert download('#download-csv')[1][3]=="'=1+2"
    page.set_input_files('#file-0',source('bad.xlsx',b'not a workbook'))
    expect(page.locator('#message')).to_contain_text('unchanged')
    expect(page.locator('#results')).to_be_hidden()
    put(0,'long.csv',('Date,Amount\n'+'01-04-2026,100\n'*33).encode())
    page.fill('.header-row','99')
    expect(page.locator('#run')).to_be_hidden()
    page.fill('.header-row','1')
    page.click('#run')
    expect(page.locator('#message')).to_contain_text('Dr / Cr')
    expect(page.locator('#results')).to_be_hidden()
    page.check('#confirm-credits')
    run()
    expect(page.locator('.sheet-wrap tbody tr')).to_have_count(25)
    page.click('#next')
    expect(page.locator('.sheet-wrap tbody tr')).to_have_count(8)
    put(0,'more.csv',b'Date,Amount\n02-04-2026,10\n')
    page.click('#run')
    expect(page.locator('#confirm-credits')).not_to_be_checked()
    expect(page.locator('#run')).to_be_disabled()
    put(0,'signed.csv',b'Date,Amount\n02-04-2026,-10\n')
    run()
    assert not errors, errors
    assert page.evaluate('!localStorage.length && !sessionStorage.length')
    print('XLS, CSV, literal text, rejections, pagination and local-only checks OK')
    page.close()


if __name__=='__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
