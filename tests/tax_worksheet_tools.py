"""Independent arithmetic and offline workbook checks for Phase 14."""
from fractions import Fraction
from pathlib import Path
from random import Random

from openpyxl import load_workbook
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def cross_check(page):
    rng = Random(1402)
    salary, tax, refunds, caps, annual, differences = [], [], [], [], [], []
    for i in range(1000):
        gross = rng.randint(1, 5000000)
        salary.append(dict(gross=gross, newRelief=0, oldRelief=0, runs=1, withheld=0, regime='new'))
        pair = []
        for modern in (True, False):
            income = max(0, gross-(75000 if modern else 50000)+5)//10*10
            if modern:
                # Each successive band adds five percentage points to the marginal rate.
                base = sum(max(0, income-cut) for cut in range(400000, 2400001, 400000))
                charge = min(Fraction(base,20), max(0, income-1200000))
            elif income <= 500000:
                charge = 0
            else:
                charge = 12500 + Fraction(income-500000,5) + Fraction(max(0,income-1000000),10)
            pair.append(int((charge*Fraction(104,100)+5)//10)*10)
        tax.append(pair)

        total = rng.randint(1, 10**13)
        sales = rng.randint(1, total)
        combined = rng.randint(1, 10**13)
        credit, output = rng.randint(0, combined), rng.randint(0, sales//3)
        closing, filing = rng.randint(0, 10**13), rng.randint(0, 10**13)
        def money(n):
            return f'{n//100}.{n%100:02d}'
        refunds.append(dict(route='inverted' if i%2 else 'export', total=money(total), supply=money(sales),
                            credit=money(credit), all=money(combined), output=money(output),
                            closing=money(closing), current=money(filing)))
        result = Fraction(sales*credit,total)
        if i%2:
            result -= Fraction(credit*output,combined)
        caps.append(min(filing, closing, max(0, int(result+Fraction(1,2)))))

        record = dict(books=100, draft=98, plus=3, minus=rng.choice([1,2]))
        gaps = [100-(98+3-record['minus'])]
        for j in range(4):
            x,y,z = [rng.choice([0,0,1,-1]) for _ in range(3)]
            for key,v in dict(itc=100+x, six=100, a=100, b=95-y, c=5,
                              due=100, cash=40, used=60-z).items():
                record[key+str(j)] = v
            gaps += [x,y,z]
        annual.append(record)
        differences.append([v for v in gaps if v])
    assert page.evaluate("""xs=>xs.map(d=>TaxWorksheets.salaryTds(d).sheets.Comparison.at(-1).slice(1))""",salary) == tax
    assert page.evaluate("""xs=>xs.map(d=>Math.round(TaxWorksheets.gstRefund(d).sheets.Summary[2][1]*100))""",refunds) == caps
    assert page.evaluate("""xs=>xs.map(d=>TaxWorksheets.annualReturn(d).sheets.Review.slice(1).map(r=>r[1]).filter(Boolean))""",annual) == differences
    print('2,000 salary comparisons, 1,000 exact refund checks and 1,000 annual reconciliations passed.',flush=True)


def test(browser):
    p = browser.new_page(locale='en-IN', timezone_id='Asia/Kolkata', reduced_motion='reduce')
    p.context.set_offline(True)
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: errors.append(r.url) if not r.url.startswith(('file:', 'blob:')) else None)

    def blocked(empty=False):
        expect(p.locator('#answer')).to_be_hidden()
        expect(p.locator('#download')).to_be_disabled()
        expect(p.locator('#sheet-start' if empty else '#problem')).to_be_visible()
        expect(p.locator('#schedules details')).to_have_count(0)

    def fill(**values):
        for key,value in values.items():
            p.fill('#'+key,str(value))

    def open_page(slug):
        p.goto((ROOT/slug/'index.html').as_uri())
        blocked(empty=True)
        expect(p.locator('#example')).to_have_text('Load example')
        assert not p.evaluate("""[...document.querySelectorAll('#inputs input')].some(
            input=>input.value && input.value!=='0')""")

    def download(value, example=False):
        expect(p.locator('#value')).to_have_text(value)
        assert p.locator('#sample-notice').is_visible() == example
        assert ('example' in p.locator('#download').inner_text().lower()) == example
        assert ('Example' in p.locator('#report h2').inner_text()) == example
        with p.expect_download(timeout=5000) as event:
            p.click('#download')
        assert event.value.suggested_filename.endswith('-example.xlsx') == example
        with event.value.path().open('rb') as stream:
            workbook = load_workbook(stream)
        assert (workbook['Summary']['A1'].value=='EXAMPLE') == example
        assert workbook.sheetnames == ['Summary'] + p.locator('#schedules summary').all_text_contents()
        for sheet in workbook:
            assert not any(c.data_type=='f' for row in sheet for c in row)
        return {sheet.title:list(sheet.values) for sheet in workbook}

    def layouts():
        for _ in range(2):
            p.click('#theme')
            for width in (320,375,480,768,851,1024,1280):
                p.set_viewport_size(dict(width=width,height=800))
                assert p.evaluate("""document.documentElement.scrollWidth<=innerWidth &&
                [...document.querySelectorAll('.entry,#inputs,.summary,#breakdown,#report')].every(
                  e=>e.scrollWidth<=e.clientWidth+1)"""), (width,p.url)

    open_page('salary-tds-calculator')
    cross_check(p)
    layouts()
    fill(gross=100000)
    assert dict(download('₹0.00')['Summary'])['Annual tax (INR)']==0
    p.click('#clear')
    blocked(empty=True)
    p.click('#example')
    data=download('₹8,125.00',True)
    assert data['Comparison'][-1] == ('Annual tax',97500,210600)
    assert data['Pay runs'][-1] == (12,8125,0)
    assert p.input_value('#oldRelief')=='0' and p.input_value('#gross')==''
    p.select_option('#regime','old')
    blocked(empty=True)
    fill(gross=1000000)
    assert dict(download('₹8,883.00')['Summary'])['Annual tax (INR)']==106600
    fill(oldRelief=150000)
    assert dict(download('₹6,283.00')['Summary'])['Annual tax (INR)']==75400
    fill(gross=1500000,withheld='210000.50')
    p.select_option('#runs','3')
    assert download('₹199.00')['Pay runs'][-1] == (3,201.5,0)
    p.click('#example')
    expect(p.locator('#sample-notice strong')).to_contain_text('New regime')
    assert p.input_value('#regime')=='old'
    download('₹8,125.00',True)
    p.click('#resume')
    assert download('₹199.00')['Pay runs'][-1] == (3,201.5,0)
    p.select_option('#regime','new')
    assert dict(download('₹0.00')['Summary'])['Excess (INR)']==112500.5
    fill(gross='5000000.01')
    blocked()
    fill(gross=1285000,withheld=0)
    assert dict(download('₹3,466.00')['Summary'])['Annual tax (INR)']==10400
    p.select_option('#regime','old')
    p.click('#clear')
    blocked(empty=True)
    assert p.input_value('#regime')=='old' and p.input_value('#runs')=='3'
    assert p.input_value('#oldRelief')=='0'
    p.select_option('#regime','new')
    fill(gross=1500000,withheld='100.50')
    data=download('₹32,466.00')
    assert data['Pay runs'][-1]==(3,32467.5,0)
    assert 'paise' in dict(data['Summary'])['Planning note']
    p.select_option('#runs','12')
    fill(gross=1275010,withheld=0)
    assert download('₹0.00')['Pay runs'][-1]==(12,10,0)
    expect(p.locator('#explanation')).to_contain_text('less than ₹1')
    layouts()

    open_page('gst-refund-calculator')
    p.click('#example')
    data=download('₹85,000.00',True)
    assert dict(data['Calculation'])['Rule 89(4)']==90000
    assert 'offset' not in str(data).lower()
    assert 'Tax offset' not in p.locator('#schedules').text_content()
    layouts()
    p.select_option('#route','inverted')
    blocked(empty=True)
    assert all(p.input_value('#'+key)=='' for key in ['supply','credit','total','closing','current','all','output'])
    fill(supply=500000,credit=400000,all=500000,output=50000)
    blocked()
    fill(total=1000000,closing=200000)
    blocked()
    fill(current=200000)
    data=download('₹1,60,000.00')
    assert dict(data['Calculation'])['Tax offset']==40000
    assert 'offset' in dict(data['Summary'])['Calculation']
    p.select_option('#route','export')
    blocked()
    expect(p.locator('#inversion')).to_be_hidden()
    assert p.input_value('#supply')==p.input_value('#credit')==''
    fill(supply=500000,credit=150000)
    assert 'offset' not in str(download('₹75,000.00')).lower()
    p.select_option('#route','inverted')
    download('₹1,60,000.00')
    p.click('#clear')
    assert p.input_value('#route')=='inverted'
    blocked(empty=True)
    p.select_option('#route','export')
    blocked(empty=True)
    p.select_option('#route','inverted')
    fill(total=1000000,supply=600000,credit=120000,all=150000,output=30000,closing=48000,current=48000)
    assert 'Filing ledger' in p.locator('#breakdown').inner_text()
    assert dict(download('₹48,000.00')['Calculation'])['Tax offset']==24000
    fill(all='119999.99')
    blocked()
    p.click('#example')
    expect(p.locator('#sample-notice strong')).to_contain_text('Exports')
    assert p.input_value('#route')=='inverted'
    download('₹85,000.00',True)
    p.click('#resume')
    blocked()
    fill(all=150000)
    layouts()

    open_page('gstr-9-annual-return-helper')
    for sample in (False,True):
        if sample:
            p.click('#example')
            data=download('1 of 13',True)
            assert data['Review'][1][:2]==('IGST · 8D',2000)
            assert data['Turnover'][-1][1]==0
            assert '-₹0.00' not in p.locator('#breakdown').inner_text()
        fill(books=100000,draft=100000,plus=0,minus=0,itc0=10000,six0=10000,
             a0=10000,b0=10000,c0=0,due0=18000,cash0=8000,used0=10000)
        blocked()
        for i in range(1,4):
            expect(p.locator('.tax-head small').nth(i)).to_have_text('8 blank')
        p.click('#fill-zero')
        data=download('0 of 13')
        assert data['Turnover'][1][1]==100000
        assert data['Tax payments (INR)'][1][1:]==(18000,8000,10000,0)
        for tab in ('ITC (INR)','Tax payments (INR)'):
            assert all(v==0 for row in data[tab][2:] for v in row[1:])
        p.click('#clear')
        blocked(empty=True)
    p.fill('#books','5000')
    p.click('#example')
    p.click('#fill-zero')
    assert p.input_value('#books')=='5,000'
    p.fill('#draft','5000')
    assert download('0 of 13')['Review'][1][1]==0
    p.fill('#due0','0.01')
    p.locator('.tax-head summary').nth(1).click()
    p.fill('#cash1','0.01')
    expect(p.locator('.tax-head small').nth(1)).to_have_text('1 of 3 differ')
    data=download('2 of 13')
    assert [row[1] for row in data['Review'][1:]]==[0.01,-0.01]
    p.fill('#cash1','-1')
    blocked()
    p.fill('#cash1','0')
    layouts()
    p.eval_on_selector('#a3',"el=>el.value='invalid'")
    p.click('#download')
    blocked()
    assert not errors, errors
    print('Blank starts, isolated examples, Excel downloads, route changes, resets, stale results and layouts passed.')


if __name__=='__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
