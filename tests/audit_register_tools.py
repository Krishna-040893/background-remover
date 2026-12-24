"""Offline Edge checks of three audit register pages, including real downloads."""
import csv
import datetime as dt
from io import BytesIO, StringIO
from pathlib import Path
import openpyxl
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
DUP='duplicate-invoice-finder'
GAP='voucher-sequence-gap-checker'
AGE='receivables-ageing-analysis'


def run(browser, zone):
    page=browser.new_page(accept_downloads=True,reduced_motion='reduce',timezone_id=zone)
    page.context.set_offline(True)
    page.set_default_timeout(10000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('console',lambda m: errors.append(m.text) if m.type=='error' else None)
    page.on('request',lambda r:errors.append(r.url) if not r.url.startswith(('file:','blob:')) else None)

    def open_tool(slug):
        page.goto((ROOT/slug/'index.html').as_uri())
        expect(page.locator('#sample')).to_be_visible()

    def download(selector='#download'):
        with page.expect_download() as pending:
            page.click(selector)
        f=pending.value
        data=f.path().read_bytes()
        if f.suggested_filename.endswith('.csv'):
            assert data.startswith(b'\xef\xbb\xbf')
            return list(csv.reader(StringIO(data.decode('utf-8-sig'))))
        wb=openpyxl.load_workbook(BytesIO(data))
        for ws in wb:
            assert not any(c.data_type=='f' for row in ws for c in row)
        return {ws.title:list(ws.values) for ws in wb}

    def upload(name,content):
        page.set_input_files('#file-0',dict(name=name,mimeType='application/octet-stream',
            buffer=content.encode('utf8') if isinstance(content,str) else content))
        expect(page.locator('#file-name-0')).to_have_text(name)
        expect(page.locator('#results')).to_be_hidden()

    def check():
        page.click('#run')
        expect(page.locator('#results')).to_be_visible()
        return download()

    def summary(book):
        return {r[0]:r[1] for r in book['Summary'] if r[0]}

    def masked(rows, masks):
        wb=openpyxl.Workbook()
        for row in rows:
            wb.active.append(row)
        for address,size in masks.items():
            wb.active[address].number_format='0'*size
        buf=BytesIO()
        wb.save(buf)
        return buf.getvalue()

    for slug,detail,count in [(DUP,'Repeated groups',6),(GAP,'Gap ranges',7),(AGE,'Customer balances',5)]:
        open_tool(slug)
        assert len(download('#template')['Register'])==1
        page.click('#sample')
        book=check()
        assert len(book['Results'])==count+1
        assert detail in book and 'Sample register.xlsx' in summary(book).values()
        if slug==DUP:
            assert summary(book)['Extra occurrences']==2 and summary(book)['Conflicting groups']==1
            assert [r[0] for r in book['Results'][1:]]==['Matching details']*2+['Conflicting']*2+['Unique']*2
        if slug==GAP:
            assert book[detail][1][4:7]==('PV-0010','PV-0011','2')
            assert summary(book)['Extra occurrences']==1
        if slug==AGE:
            assert summary(book)['Net (INR)']==19500
            assert book[detail][1]==('Lotus Paper',12000,5000,0,0,0,17000,-500,16500)
            assert book['Results'][5][0]=='After cut-off'
            assert book['Results'][5][5:7]==('2026-05-15',700)
        page.select_option('#filter','exceptions')
        page.fill('#find','absentword')
        expect(page.locator('#page')).to_have_text('No matching rows')
        assert len(download('#download-csv'))==count+1
        assert download()['Results']==book['Results']
        page.fill('#find','')
        page.select_option('#filter','all')
        for width in [320,375,610,768,930,1024,1280]:
            page.set_viewport_size({'width':width,'height':750})
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),(slug,width)
        page.click('#reset')
        expect(page.locator('#results')).to_be_hidden()
        expect(page.locator('#sample')).to_be_visible()
        print(slug,'sample, template, filters, CSV, workbook, layout passed',flush=True)

    # Literal PK headers are text. A renamed Excel container is still rejected.
    for slug,content in [(DUP,'PK_ID,Supplier,Invoice\n1,A,001\n2,A,001'),
                         (AGE,'PK,Customer,Invoice,Invoice date,Balance\n1,A,001,2026-04-01,20'),
                         (GAP,'PK,Voucher number\n1,PV-001\n2,PV-003')]:
        open_tool(slug)
        upload('Keys.csv',content)
        if slug==AGE:
            page.fill('#as-of','2026-04-30')
            page.select_option('#basis','invoice')
        result=summary(check())
        assert result['Invalid rows']==0
        if slug==DUP:
            assert result['Repeated groups']==1
        elif slug==AGE:
            assert result['Net (INR)']==20
        else:
            assert result['Missing numbers']=='1'
    for filename,content in [('Empty.csv',b''),('Renamed.csv',masked([['Voucher'],[1]],{})),
                             ('Legacy.csv',bytes.fromhex('d0cf11e0a1b11ae1')+bytes(512)),
                             ('False.xlsx',b'PK,Voucher\n1,1')]:
        page.set_input_files('#file-0',dict(name=filename,mimeType='application/octet-stream',buffer=content))
        expect(page.locator('#message')).to_contain_text('do not match')
        expect(page.locator('#file-name-0')).to_have_text('Keys.csv')
        assert summary(check())['Missing numbers']=='1'

    open_tool(DUP)
    upload('Masks.xlsx',masked([['Supplier','Invoice','Invoice date','Amount'],
        ['A',1234567890123456,'2026-04-01',12.34],['A',12.34,'2026-04-01',50],
        ['A','0012','2026-04-01',50],['A',7,'2026-04-01',-12.34],
        ['A','00007','2026-04-01',-12.34]],{'B2':16,'D2':4,'B3':4,'B5':5,'D5':4}))
    book=check()
    assert [r[0] for r in book['Results'][1:]]==['Invalid','Invalid','Unique','Matching details','Matching details']
    assert book['Results'][1][6]==12.34 and book['Results'][4][4:7]==('00007','2026-04-01',-12.34)
    assert summary(book)['Repeated groups']==1
    assert download('#download-csv')[4][4:7]==['00007','2026-04-01','-12.34']
    page.select_option('#basis','compact')
    wb=openpyxl.Workbook()
    sheet=wb.active
    sheet.append(['Purchases'])
    sheet.append(['Supplier','Invoice number','Invoice date','Invoice amount'])
    sheet.append(['=1+1',7,dt.datetime(2024,2,29),50.25])
    sheet['A3'].data_type='s'
    sheet['B3'].number_format='0000'
    sheet.append(['=1+1','0007','29/02/2024','50.25'])
    sheet['A4'].data_type='s'
    sheet.append(['=1+1','00-07','29/02/2024',50.26])
    sheet['A5'].data_type='s'
    sheet.append(['<i>literal</i>','0007','29/02/2024',50.25])
    sheet2=wb.create_sheet('Second')
    sheet2.append(['Supplier','Vendor','Invoice'])
    sheet2.append(['abc','def','001'])
    buf=BytesIO()
    wb.save(buf)
    upload('Register.xlsx',buf.getvalue())
    expect(page.locator('#basis')).to_have_value('strict')
    expect(page.locator('.header-row')).to_have_value('2')
    result=check()
    assert result['Results'][1][:7]==('Matching details',3,'G1','=1+1','0007','2024-02-29',50.25)
    assert result['Results'][3][0]=='Unique'
    assert download('#download-csv')[1][3]=="'=1+1"
    assert not page.locator('.sheet-wrap i').count()
    page.select_option('#basis','compact')
    expect(page.locator('#results')).to_be_hidden()
    assert check()['Results'][3][0]=='Conflicting'
    page.select_option('.sheet','Second')
    expect(page.locator('#results')).to_be_hidden()
    page.click('#run')
    expect(page.locator('#message')).to_contain_text('Choose a column')
    page.select_option('[data-key=party]','2')
    page.click('#run')
    expect(page.locator('#message')).to_contain_text('only once')
    page.select_option('[data-key=party]','0')
    assert check()['Results'][1][3]=='abc'
    page.fill('.header-row','2')
    expect(page.locator('#results')).to_be_hidden()

    open_tool(GAP)
    upload('Tokens.xlsx',masked([['Voucher'],[12.34],[1234567890123456],[7],[9]],
                                 {'A2':4,'A3':16,'A4':5,'A5':5}))
    book=check()
    assert summary(book)['Invalid rows']==2 and book['Gap ranges'][1][4]=='00008'
    upload('Accents.csv','Voucher,Series\nCafé-001,Main\nCafe\u0301-003,Main\nCafé-001,Main\nCafe\u0301-001,Main')
    book=check()
    assert summary(book)['Series count']==1 and summary(book)['Series']=='B'
    assert summary(book)['Extra occurrences']==2 and summary(book)['Missing numbers']=='1'
    assert book['Gap ranges'][1][4:7]==('Café-002','Café-002','1')
    assert [r[4] for r in download('#download-csv') if r[0]=='Gap']==['Café-002']
    upload('Many.csv','Voucher,Series\n'+'\n'.join(f'001,Book {n}' for n in range(26)))
    assert summary(check())['Series count']==26
    expect(page.locator('#report-details')).to_contain_text('first 25 series')
    upload('Series.csv','Series,Voucher number\nA,PV/25-26/004\nA,PV/25-26/001\nA,PV/25-26/1\nB,PV/25-26/005\nA,bad')
    assert summary(check())['Invalid rows']==5
    expect(page.locator('#report-details')).to_contain_text('No series')
    page.select_option('#basis','last')
    expect(page.locator('#results')).to_be_hidden()
    result=check()
    assert result['Gap ranges'][1][4:7]==('PV/25-26/002','PV/25-26/003','2')
    assert summary(result)['Invalid rows']==1
    page.select_option('#filter','Gap')
    expect(page.locator('.sheet-wrap tbody tr')).to_have_count(1)
    csv_rows=download('#download-csv')
    assert len(csv_rows)==7 and [r[4] for r in csv_rows if r[0]=='Gap']==['PV/25-26/002']
    upload('Ambiguous.csv','Series,Branch,Voucher no\nA,North,V-1\nA,South,V-3')
    page.click('#run')
    expect(page.locator('#message')).to_contain_text('Several columns match')
    page.select_option('[data-key=series]','1')
    assert summary(check())['Missing numbers']=='0'
    page.select_option('[data-key=series]','')
    assert summary(check())['Missing numbers']=='1'
    upload('Lots.csv','Voucher no,Series\n'+'\n'.join(f'V-{n:04},North' for n in range(52)))
    page.select_option('#basis','single')
    assert len(check()['Results'])==53
    page.click('#next')
    expect(page.locator('#page')).to_have_text('26–50')
    page.fill('#find','V-0051')
    expect(page.locator('#page')).to_have_text('1–1')
    assert len(download('#download-csv'))==53

    open_tool(AGE)
    header=['Customer','Invoice','Invoice date','Due date','Balance']
    upload('Balances.xlsx',masked([header,['A',7,dt.datetime(2026,4,1,23,59,59),dt.date(2026,4,30),12.34],
        [12.34,'Ref','2026-04-02','2026-04-30',20],['A',1234567890123456,'2026-04-02','2026-04-30',20]],
        {'B2':5,'E2':4,'A3':4,'B4':16,'E4':8}))
    page.fill('#as-of','2026-04-30')
    book=check()
    assert summary(book)['Invalid rows']==2 and summary(book)['Gross (INR)']==12.34
    assert summary(book)['Rows with ambiguous text dates']==0
    assert book['Results'][1][3:7]==('00007','2026-04-01','2026-04-30',12.34)
    assert book['Results'][3][0]=='Invalid' and book['Results'][3][6]==20
    assert download('#download-csv')[1][6]=='12.34'
    upload('Orders.csv',','.join(header)+'\nA,I-1,03/02/2026,04/01/2026,1000\nA,I-2,02/03/2026,03/04/2026,500')
    expect(page.locator('#as-of')).to_have_value('')
    page.fill('#as-of','2026-04-30')
    for basis in ('due','invoice'):
        page.select_option('#basis',basis)
        for order in ('day','month'):
            page.select_option('.dates',order)
            expect(page.locator('#results')).to_be_hidden()
            book=check()
            warning='Check ambiguous text dates in 2 rows. Using '+order+' first.'
            expect(page.locator('#totals')).to_contain_text(warning)
            assert warning in summary(book)['Review']
            assert summary(book)['Gross (INR)']==(500 if basis=='due' and order=='day' else 1500)
            assert len(book['Exceptions'])==3
            notes=[r[9] for r in book['Results'][1:]]
            assert all('using '+order+' first' in note for note in notes)
            assert [r[9] for r in download('#download-csv')[1:]]==notes
    upload('Dates.csv',','.join(header)+'\nA,Future,01/05/2026,31/04/2026,bad\nA,Later,02/05/2026,15/05/2026,-250.50\nA,Credit,20/04/2026,31/04/2026,-100\nA,Settled,20/04/2026,19/04/2026,0\nA,Positive,01/04/2026,30/04/2026,1000')
    page.fill('#as-of','2026-04-30')
    expect(page.locator('.dates')).to_have_value('day')
    for basis in ('due','invoice'):
        page.select_option('#basis',basis)
        book=check()
        assert summary(book)['Net (INR)']==900
        bad,later,credit,settled,positive=book['Results'][1:]
        assert bad[0]=='Invalid' and 'Invalid due date' in bad[9] and 'After cut-off' in bad[9]
        assert later[0]=='After cut-off' and later[5:7]==('2026-05-15',-250.5)
        assert credit[0]=='Review' and 'Invalid due date' in credit[9]
        assert 'Due date before invoice date' in settled[9]
        assert positive[5]=='2026-04-30'
        assert download('#download-csv')[2][6]=='-250.5'
    print(zone,'signatures, masks, Unicode, date warnings, exclusions and numeric exports passed',flush=True)
    upload('Ageing.csv','Customer,Invoice,Invoice date,Due date,Outstanding\nA,01,02/01/2024,02/29/2024,"1,23,000.01"\nA,02,02/01/2024,03/01/2024,100\nA,03,02/01/2024,,(100.25)\nB,04,02/31/2024,03/01/2024,50')
    page.click('#run')
    expect(page.locator('#message')).to_contain_text('balance date')
    page.fill('#as-of','2024-03-01')
    page.select_option('.dates','month')
    book=check()
    assert summary(book)['Invalid rows']==1
    assert summary(book)['Net (INR)']==122999.76
    assert book['Customer balances'][1][1:3]==(100,123000.01)
    assert book['Results'][1][7:9]==(1,'1–30 days')
    assert download('#download-csv')[1][-2:]==['2024-03-01','Due date']
    page.fill('#as-of','2024-03-02')
    expect(page.locator('#results')).to_be_hidden()
    page.select_option('[data-key=due]','')
    page.click('#run')
    expect(page.locator('#message')).to_contain_text('Map Due date')
    page.select_option('#basis','invoice')
    assert check()['Results'][1][7:9]==(30,'0–30 days')
    # Re-import each template as a legacy XLS, with data in the same order.
    for slug in (DUP, GAP, AGE):
        open_tool(slug)
        page.click('#sample')
        reference=check()
        page.click('#reset')
        octets=page.evaluate("""()=>{
          const wb=XLSX.utils.book_new(), rows=AuditRecords.tools[document.body.dataset.tool].sample;
          XLSX.utils.book_append_sheet(wb,XLSX.utils.aoa_to_sheet(rows),'Register');
          return Array.from(new Uint8Array(XLSX.write(wb,{type:'array',bookType:'biff8'})));
        }""")
        upload('Legacy.xls',bytes(octets))
        if slug==AGE:
            page.fill('#as-of','2026-04-30')
        assert check()['Results']==reference['Results']

    ledger=openpyxl.Workbook()
    ledger.epoch=openpyxl.utils.datetime.CALENDAR_MAC_1904
    sheet=ledger.active
    sheet.append(['Customer','Invoice','Invoice date','Due date','Outstanding'])
    cut=dt.date(2024,4,1)
    for i,days in enumerate((-1,0,1,30,31,60,61,90,91)):
        sheet.append(['A',str(i),dt.date(2023,11,1),cut-dt.timedelta(days=days),i+1])
    buf=BytesIO()
    ledger.save(buf)
    upload('Mac.xlsx',buf.getvalue())
    page.fill('#as-of',cut.isoformat())
    assert check()['Customer balances'][1]==('A',3,7,11,15,9,45,0,45)
    sheet['E2']='=1+1'
    buf=BytesIO()
    ledger.save(buf)
    upload('No-cache.xlsx',buf.getvalue())
    expect(page.locator('#config-0 .error')).to_contain_text('E2')
    expect(page.locator('#actions')).to_be_hidden()
    assert page.evaluate('localStorage.length===0 && sessionStorage.length===0')
    assert not errors, errors
    page.context.close()
    print('CSV, XLS, XLSX, masked IDs, 1904 dates, formula handling, series, pagination and recovery passed.')


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge')
        for zone in ('Asia/Kolkata','America/Los_Angeles'):
            run(browser,zone)
        browser.close()
