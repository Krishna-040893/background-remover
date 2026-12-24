"""Offline inputs, calculation gates and reopened financial workbooks."""
from io import BytesIO
from pathlib import Path
from decimal import Decimal as D, ROUND_HALF_UP
from random import Random

from openpyxl import load_workbook
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def run(browser):
    p = browser.new_page(accept_downloads=True, reduced_motion='reduce')
    p.context.set_offline(True)
    p.set_default_timeout(7000)
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)
    p.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)

    def blocked(text):
        expect(p.locator('#problem')).to_contain_text(text)
        expect(p.locator('#answer')).to_be_hidden()
        expect(p.locator('#report')).to_be_hidden()
        expect(p.locator('#download')).to_be_disabled()

    def get_book():
        with p.expect_download() as event:
            p.click('#download')
        assert event.value.suggested_filename.endswith('.xlsx')
        book = load_workbook(BytesIO(event.value.path().read_bytes()))
        assert len(book.sheetnames) == p.locator('#schedules table').count()+1
        assert not any(cell.data_type == 'f' for ws in book for row in ws for cell in row)
        if 'Ratios' in book:
            for row in list(book['Ratios'].rows)[1:]:
                for cell in row[1:]:
                    if cell.value != 'N/A':
                        assert cell.data_type=='n'
                        assert cell.number_format==('0.00%' if row[0].value=='Net profit margin' else '0.00"×"')
            review = [v for k,v in book['Summary'].values if k.startswith('Review')]
            assert '\n'.join(review)==p.locator('#explanation').text_content()
            for row in book['Summary'].rows:
                if row[0].value=='Proposed WC limit (INR)' and row[1].value==1600000:
                    assert '","00","000.00' in row[1].number_format
        return {ws.title: {r[0]: r[1:] for r in list(ws.values)[1:]} for ws in book}

    def open_tool(slug):
        p.goto((ROOT/slug/'index.html').as_uri())
        assert not errors, errors
        assert p.is_visible('#answer'), p.inner_text('#problem')
        p.click('#clear')
        blocked('Enter')
        p.click('#example')
        expect(p.locator('#download')).to_be_enabled()
        p.click('#theme')
        p.evaluate("document.querySelectorAll('#report details').forEach(d=>d.open=true)")
        for width in (320, 390, 540, 768, 860, 1061, 1280):
            p.set_viewport_size({'width':width,'height':850})
            bad = p.evaluate("""() => [...document.querySelectorAll(
              'main,.calculator-grid,.entry,.summary,#inputs,.control,#schedules,.cma-row')].filter(
              e=>e.scrollWidth>e.clientWidth+2 || e.getBoundingClientRect().right>innerWidth+1)
              .map(e=>[e.id||e.className,e.scrollWidth,e.clientWidth])""")
            assert not bad, (slug,width,bad)
        return get_book()

    book = open_tool('mpbf-calculator')
    assert book['Comparison'] == {'I':(2250000,750000,150000),'II':(2000000,1000000,-100000),
                                  'III':(1400000,1600000,-700000)}
    p.select_option('#method','III')
    p.fill('#core','4000000.01')
    blocked('cannot exceed')
    p.fill('#core','0')
    p.fill('#assets','1,2')
    blocked('current assets')
    p.fill('#assets','0.02')
    p.fill('#other','0')
    assert get_book()['Comparison']['III'][0] == 0.02
    p.fill('#other','10')
    assert get_book()['Comparison']['II'] == (0,-9.98,-2100000)
    rng = Random(812)
    inputs = []
    for _ in range(500):
        total = rng.randrange(10**12)
        inputs.append([str(D(x)/100) for x in (total,rng.randrange(10**12),rng.randrange(total+1))])
    results = p.evaluate("""items=>items.map(([assets,other,core])=>WorkingCapital.mpbf(
      {assets,other,core,method:'I',asOf:'2025-03-31',request:'0'}).sheets.Comparison.slice(1).map(row=>row[1]))""",inputs)
    for values,result in zip(inputs,results):
        a,o,c = map(D,values)
        n = D('0.75')
        assert list(map(lambda x:D(str(x)),result)) == [max(D(0),v).quantize(D('.01'),ROUND_HALF_UP)
                                                        for v in ((a-o)*n,a*n-o,(a-c)*n-o)]
    print('MPBF workbook, boundaries and 500 Decimal comparisons passed',flush=True)

    book = open_tool('fund-flow-statement')
    assert book['Summary']['Arithmetic check']==('Reconciled',)
    assert book['Fund flow']['Arithmetic check'][0]=='Reconciled'
    assert book['Fund flow']['Sources less applications (INR)'][0]==0
    assert book['Working capital']['Net working capital']==(1100000,1400000,300000)
    assert book['Fund flow']['Total']==(950000,950000)
    p.fill('#start','2026-03-31')
    blocked('after')
    p.fill('#start','2025-03-31')
    p.fill('#paid','50000.01')
    expect(p.locator('#explanation')).to_contain_text('Unreconciled')
    book = get_book()
    s = book['Summary']
    assert s['Difference']==(-0.01,) and s['Arithmetic check']==('Unreconciled',)
    assert book['Fund flow']['Arithmetic check'][0]=='Unreconciled'
    assert book['Fund flow']['Sources less applications (INR)'][0]==-0.01
    assert book['Fund flow']['Total']==(950000,950000.01)
    expect(p.locator('#schedules')).to_contain_text('Unreconciled')
    p.fill('#profit','(500000)')
    p.fill('#gain','-20000')
    p.fill('#endAssets','1500000')
    book = get_book()
    assert book['Fund flow']['Funds used in operations']==(0,380000)
    assert book['Fund flow']['Change in working capital']==(700000,0)
    assert book['Summary']['Difference']==(139999.99,)
    print('Fund flow balances, signed losses and one-paisa mismatch passed',flush=True)

    book = open_tool('cma-report-generator')
    assert len(book)==8
    assert book['II Operations']['Profit after tax']==(600000,825000,1050000)
    assert book['III Balance sheet']['Total assets']==(4400000,5300000,6300000)
    assert book['IV Working capital']['Net working capital']==(600000,800000,1000000)
    v = book['V Bank finance']
    subtotal = 'Liabilities excluding WC bank debt'
    result = 'Form V MPBF · Method II'
    assert book['IV Working capital']['Remaining current liabilities']==(200000,200000,200000)
    assert v[subtotal]==book['IV Working capital'][subtotal]==(800000,900000,1000000)
    assert v['Method II ceiling']==(1000000,1275000,1550000)
    assert v['Minimum NWC · Method II']==(600000,725000,850000)
    assert v['Gap less net working capital']==v[result]==(1000000,1200000,1400000)
    assert v['NWC shortfall · Method II']==(0,0,0)
    s = book['Summary']
    assert s['Projected Form V MPBF (INR)']==(1400000,)
    assert s['Proposed WC limit (INR)']==(1600000,)
    assert s['Projection year end']==('31 March 2028',)
    assert all(x in s['Periods'][0] for x in ('2025–2026','2026–2027','2027–2028'))
    expect(p.locator('#value')).to_have_text('₹14,00,000.00')
    expect(p.locator('#explanation')).to_contain_text('₹2,00,000.00')
    assert book['VI Fund flow']['Change in net working capital']==(200000,200000)
    assert book['VI Fund flow']['Net worth change less profit after tax']==(-225000,-350000)
    assert book['Ratios']['Net profit margin']==(0.12,0.1375,0.15)
    expect(p.locator('#schedules')).to_contain_text('13.75%')
    # A long review must scroll inside the sticky panel on short desktops.
    p.set_viewport_size({'width':1024,'height':768})
    for key,value in dict(cc1=1300000,term1=1300000,nonFund1=350000,bank0=1500000,
                          equity0=1100000,bank1=2500000,equity1=900000,due2=2200000,
                          bank2=1750000,equity2=550000).items():
        p.fill('#'+key,str(value))
    expect(p.locator('#answer')).to_be_visible()
    assert p.locator('#results').evaluate("""panel=>{
      panel.scrollIntoView();
      panel.scrollTop=panel.scrollHeight;
      const rect=panel.getBoundingClientRect(), btn=panel.querySelector('#download').getBoundingClientRect();
      return panel.scrollTop>0 && rect.height<=innerHeight-32 && btn.bottom<=rect.bottom && btn.top>=rect.top;
    }""")
    p.click('#example')
    # Generate balanced projections with paise, including negative net worth
    # and a negative raw Method II ceiling. Use a separate decimal calculation.
    projections = [(D('0.02'), D(0), D('0.01')), (D(0), D(0), D(0))]
    projections.extend(tuple(D(rng.randrange(10**10))/100 for _ in range(3)) for _ in range(498))
    results = p.evaluate("""items=>{
      const base = Object.fromEntries(new FormData(document.querySelector('#inputs')));
      return items.map(([ca,ocl,bank,equity])=>{
        const data = {...base,stock2:ca,creditors2:ocl,bank2:bank,equity2:equity,
          fixed2:0,debtors2:0,cash2:0,other2:0,due2:0,maturities2:0,debt2:0};
        const {sheets} = WorkingCapital.cma(data);
        return Object.fromEntries(sheets['V Bank finance'].slice(1).map(r=>[r[0],r[3]]));
      })
    }""",[[str(a),str(o),str(b),str(a-o-b)] for a,o,b in projections])
    for (a,o,b),report in zip(projections,results):
        financed = (a*D('.75')).quantize(D('.01'),ROUND_HALF_UP)
        ceiling = max(0,financed-o)
        assert D(str(report['Minimum NWC · Method II']))==a-financed
        assert D(str(report['NWC shortfall · Method II']))==max(0,o+b-financed)
        assert D(str(report['Method II ceiling']))==ceiling
        assert D(str(report['Gap less net working capital']))==b
        assert D(str(report[result]))==min(b,ceiling)
    print('500 balanced CMA projections matched Decimal Form V checks',flush=True)
    p.fill('#cc2','1500000')
    assert '₹1,00,000.00' in get_book()['Summary']['Review'][0]
    p.fill('#cc2','1400000')
    assert not p.locator('#explanation.adjusted').count()
    p.fill('#cc1','900000')
    assert 'Form I outstanding' in get_book()['Summary']['Review'][0]
    for i,borrowed,worth,excess,period,warning in [
        (0,1500000,1100000,500000,'Actual 2025–2026','₹5,00,000.00'),
        (1,2500000,900000,1225000,'Estimate 2026–2027','₹12,25,000.00'),
        (2,1750000,2550000,200000,'Projection 2027–2028','₹2,00,000.00')]:
        p.click('#example')
        p.fill('#cc2',str(1400000 if i<2 else 1750000))
        p.fill('#bank'+str(i),str(borrowed))
        p.fill('#equity'+str(i),str(worth))
        expect(p.locator('#explanation.adjusted')).to_contain_text(period)
        expect(p.locator('#explanation')).to_contain_text(warning)
        b = get_book()
        assert b['Summary']['Balance sheets']==('3 balanced',)
        assert b['V Bank finance']['NWC shortfall · Method II'][i]==excess
        assert b['V Bank finance']['Method II less borrowing'][i]==-excess
        assert b['V Bank finance'][result][i]==borrowed-excess
        if i==2:
            expect(p.locator('#value')).to_have_text('₹15,50,000.00')
        else:
            expect(p.locator('#explanation')).to_contain_text('existing limit')
    p.click('#example')
    p.fill('#due2','2200000')
    p.fill('#equity2','900000')
    negative = get_book()['V Bank finance']
    assert negative['Method II ceiling'][2]==negative[result][2]==0
    assert negative['NWC shortfall · Method II'][2]==1850000
    p.click('#example')
    p.fill('#maturities0','100000')
    p.fill('#debt0','900000')
    p.fill('#sales0','20000')
    p.fill('#expenses0','19799')
    for field in ('dep0','tax0','interest0'):
        p.fill('#'+field,'0')
    changed = get_book()
    assert changed['Ratios']['Total debt / net worth'][0]==1.25
    assert changed['Ratios']['Current ratio'][0]==1.26
    assert changed['Ratios']['Net profit margin'][0]==0.0101
    assert changed['V Bank finance']['Method II ceiling'][0]==900000
    assert changed['V Bank finance'][subtotal][0]==changed['IV Working capital'][subtotal][0]==900000
    p.click('#example')
    for i,label in enumerate(('Actual','Estimate','Projection')):
        p.fill('#cash'+str(i),'200000.01')
        blocked(label)
        expect(p.locator('#problem')).to_contain_text('0.01')
        p.fill('#cash'+str(i),'200000')
    p.fill('#year','9998')
    blocked('actual year')
    p.fill('#year','02026')
    blocked('actual year')
    p.fill('#year',' 2024 ')
    expect(p.locator('#periods')).to_contain_text('Projection to March 2026')
    p.fill('#borrower','Example\x07Industries')
    assert get_book()['Summary']['Borrower']==('Example Industries',)
    p.fill('#borrower','=1+2')
    p.fill('#sales0','0')
    p.fill('#cc2','1300000')
    expect(p.locator('#explanation')).to_contain_text('Projected borrowing exceeds')
    expect(p.locator('#schedules')).to_contain_text('Projection 2025–2026')
    book = get_book()
    assert book['Summary']['Borrower']==('=1+2',)
    assert book['Ratios']['Net profit margin'][0]=='N/A'
    assert book['II Operations']['Profit after tax'][0]==-4400000
    assert not errors, errors
    print('CMA drafts, 3 balance gates, ratio guards, literal text and offline layouts passed')


if __name__ == '__main__':
    with sync_playwright() as pw:
        run(pw.chromium.launch(channel='msedge'))
