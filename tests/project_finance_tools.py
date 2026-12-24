"""Offline Edge tests for the three project workbooks and their calculation models."""
from decimal import Decimal as D, ROUND_HALF_UP
from fractions import Fraction
from io import BytesIO
from pathlib import Path
from random import Random

from openpyxl import load_workbook
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def cents(x):
    return x.quantize(D('0.01'), rounding=ROUND_HALF_UP)


def check_interest(page, rng):
    cases = []
    for i in range(400):
        months = rng.randint(1, 120)
        cases.append(dict(months=months, opening=str(D(rng.randint(1, 10**8))/100),
                          apr=str(D(rng.randint(0, 30000))/1000),
                          payment=['cash','roll'][i%2], timing=['start','end'][i//2%2],
                          draws=[dict(month=rng.randint(1,months),draw=str(D(rng.randint(1,10**8))/100))
                                 for _ in range(rng.randint(1,8))]))
    # Read only the balance, charges and comparison to limit browser transfer size.
    results = page.evaluate("""ds=>ds.map(d=>{
      const r=ProjectFinance.idc(d).sheets;
      return [r['Monthly schedule'].slice(1).map(row=>[row[4],row[7]]),
              Object.fromEntries(r.Summary)['Extra interest vs paying monthly (INR)']];
    })""", cases)
    for d, (months,extra) in zip(cases, results, strict=True):
        debt = principal = D(d['opening'])
        difference = D(0)
        assert len(months)==d['months']
        for m, (interest,closing) in enumerate(months,1):
            draw = sum(D(x['draw']) for x in d['draws'] if x['month']==m)
            start = draw if d['timing']=='start' else 0
            charge = cents((debt+start)*D(d['apr'])/1200)
            difference += charge-cents((principal+start)*D(d['apr'])/1200)
            debt += draw + (charge if d['payment']=='roll' else 0)
            principal += draw
            assert D(str(interest))==charge and D(str(closing))==debt
        assert D(str(extra)) == difference
    print('400 monthly interest schedules and financing differences passed', flush=True)


def check_grid(page, rng):
    cases = [dict(years=rng.randint(1,50), initial=rng.randint(1,10**7), step=rng.randint(1,50),
                  terminal=rng.randint(-10**6,10**6), discount=str(D(rng.randint(0,20000))/1000),
                  sales=str(D(rng.randint(1,10**8))/100), cost=str(D(rng.randint(0,10**8))/100))
             for _ in range(100)]
    cases[0]['discount']='0'
    grids = page.evaluate("""ds=>ds.map(d=>ProjectFinance.sensitivity(d).sheets['NPV grid (INR)'])""", cases)
    for d,grid in zip(cases,grids,strict=True):
        # Sum discounted annual flows explicitly, without the app's annuity formula.
        discount = 1+Fraction(d['discount'])/100
        factors = [1/discount**year for year in range(1,d['years']+1)]
        assert len(grid)==6 and all(len(r)==6 for r in grid)
        for i,row in enumerate(grid[1:],-2):
            receipts = cents(D(d['sales'])*(100+i*d['step'])/100)
            for j,value in enumerate(row[1:],-2):
                costs = cents(D(d['cost'])*(100+j*d['step'])/100)
                annual = int((receipts-costs)*100)
                pv = sum(annual*f for f in factors)+100*d['terminal']*factors[-1]-100*d['initial']
                expected = int(abs(pv)+Fraction(1,2)) * (-1 if pv<0 else 1)
                assert D(str(value))*100==expected
    print('2,500 NPV cells matched exact annual discounting', flush=True)


def run(browser):
    p = browser.new_page(accept_downloads=True,reduced_motion='reduce')
    p.context.set_offline(True)
    p.set_default_timeout(7000)
    errors = []
    p.on('pageerror',lambda e:errors.append(str(e)))
    p.on('console',lambda m:errors.append(m.text) if m.type=='error' else None)
    p.on('request',lambda r:errors.append(r.url) if not r.url.startswith('file:') else None)
    rng = Random(901)

    def blocked():
        expect(p.locator('#problem')).to_be_visible()
        expect(p.locator('#download')).to_be_disabled()
        expect(p.locator('#answer')).to_be_hidden()
        expect(p.locator('#report')).to_be_hidden()

    def book():
        with p.expect_download() as event:
            p.click('#download')
        w = load_workbook(BytesIO(event.value.path().read_bytes()))
        assert len(w.sheetnames)==3
        assert not any(cell.data_type=='f' for sheet in w for row in sheet for cell in row)
        def numeric(cell,fmt):
            assert cell.data_type=='n' and cell.number_format==fmt, (cell,cell.value,cell.number_format)
        metrics = {k.value:v for k,v in w['Summary'].rows}
        if 'Monthly schedule' in w:
            numeric(metrics['Months'],'0')
            for cell in w['Monthly schedule']['A'][1:] + w['Draws']['B'][1:]:
                numeric(cell,'0')
            assert w['Monthly schedule']['E2'].number_format.startswith('#,##0.00')
        if 'Selected cash flows' in w:
            for cell in w['Selected cash flows']['A'][1:]:
                numeric(cell,'0')
        if 'Scorecard' in w:
            numeric(metrics['Target'],'0')
            numeric(metrics['Minimum rating'],'0')
            numeric(metrics['Weighted score out of 100'],'0.0')
            for _,weight,rating,points,_ in list(w['Scorecard'].rows)[1:]:
                numeric(weight,'0"%"')
                numeric(rating,'0')
                numeric(points,'0.0')
            assert all(cell.data_type=='s' for cell in w['Review notes']['B'][1:])
        return {sheet.title:list(sheet.values) for sheet in w}

    def open_tool(slug):
        p.goto((ROOT/slug/'index.html').as_uri())
        expect(p.locator('#answer')).to_be_visible()
        p.click('#clear')
        blocked()
        p.click('#example')
        p.click('#theme')
        p.evaluate("document.querySelectorAll('#schedules details').forEach(d=>d.open=true)")
        for width in (320,390,540,768,851,1024,1280):
            p.set_viewport_size(dict(width=width,height=800))
            assert p.evaluate("""()=>document.documentElement.scrollWidth<=innerWidth &&
              [...document.querySelectorAll('.calculator-grid,.entry,.summary,#inputs,.control')].every(
              el=>el.scrollWidth<=el.clientWidth+2)"""),(slug,width)
        return book()

    w = open_tool('interest-during-construction-calculator')
    assert dict(w['Summary'])['Total interest (INR)']==75000
    assert w['Monthly schedule'][4]==(4,1000000,500000,1500000,15000,15000,0,1500000)
    expect(p.locator('table[aria-label="Draws"] tbody td').first).to_have_text('4')
    p.select_option('#timing','end')
    assert dict(book()['Summary'])['Total interest (INR)']==70000
    p.select_option('#payment','roll')
    p.click('#add-draw')
    blocked()
    p.locator('[name=month]').last.fill('4')
    p.locator('[name=draw]').last.fill('2,00,000')
    w = book()
    assert len(w['Draws'])==3 and w['Monthly schedule'][4][2]==700000
    assert w['Monthly schedule'][4][3]==1030301
    assert w['Monthly schedule'][4][5:]==(0,10303.01,1740604.01)
    p.fill('#months','3')
    blocked()
    p.fill('#months','6')
    expect(p.locator('table[aria-label="Draws"]')).to_be_visible()
    p.click('#draws button')
    expect(p.locator('#draws fieldset')).to_have_count(1)
    p.fill('#apr','0')
    expect(p.locator('#value')).to_have_text('₹0.00')
    p.fill('#apr','12.0001')
    blocked()
    p.click('#example')
    check_interest(p,rng)

    w = open_tool('project-sensitivity-analysis')
    assert dict(w['Summary'])['Selected NPV (INR)']==137236.03
    assert w['NPV grid (INR)'][3][3]==137236.03
    expect(p.locator('.scenario-grid button')).to_have_count(25)
    expect(p.locator('#step')).to_have_attribute('inputmode','numeric')
    p.locator('[data-scenario="7"]').press('Enter')
    expect(p.locator('[data-scenario="7"]')).to_be_focused()
    assert 'NPV -₹2,03,934.78' in p.locator('[data-scenario="7"]').get_attribute('aria-label')
    w = book()
    assert dict(w['Summary'])['Selected NPV (INR)']==w['NPV grid (INR)'][2][3]<0
    assert w['Selected cash flows'][2]==(1,0,810000,600000,0,210000)
    assert dict(w['Summary'])['Selected annual net cash flow (INR)']==210000
    p.fill('#terminal','(100000)')
    p.fill('#discount','0')
    w = book()
    assert w['Selected cash flows'][-1][-2:]==(-100000,110000)
    assert dict(w['Summary'])['Selected NPV (INR)']==-50000
    p.fill('#step','51')
    blocked()
    p.fill('#step','10')
    expect(p.locator('table[aria-label="Selected cash flows"]')).to_be_visible()
    expect(p.locator('[data-scenario="7"]')).to_have_attribute('aria-pressed','true')
    p.fill('#years','1')
    assert dict(book()['Summary'])['Project life']=='1 year'
    p.click('#example')
    expect(p.locator('[data-scenario="12"]')).to_have_attribute('aria-pressed','true')
    p.set_viewport_size(dict(width=320,height=700))
    p.locator('[data-scenario="24"]').click()
    expect(p.locator('[data-scenario="24"]')).to_be_in_viewport()
    check_grid(p,rng)

    w = open_tool('project-viability-scorecard')
    summary = dict(w['Summary'])
    assert summary['Weighted score out of 100']==71 and summary['Score check']=='Score target met'
    assert summary['Criteria below minimum']=='Approvals and risks'
    assert summary['Overall review']=='Score target met · 1 area below minimum'
    expect(p.locator('#breakdown')).to_contain_text(summary['Overall review'])
    expect(p.locator('[id^=weight][inputmode=numeric]')).to_have_count(5)
    assert p.locator('table[aria-label="Scorecard"] tbody tr').first.locator('td').all_text_contents()==[
        '25%','4','20.0','Meets minimum']
    assert [row[3] for row in w['Scorecard'][1:]]==[20,16,9,20,6]
    def check_notes(expected):
        assert p.locator('[id^=note]').evaluate_all('fields=>fields.map(f=>f.value)')==expected
        shown=[x or 'No note entered' for x in expected]
        assert p.locator('.review-notes tbody td').all_text_contents()==shown
        assert [v for k,v in book()['Review notes'][1:]]==shown

    # No input event follows blur. Check both the immediate and recomputed workbook.
    notes=['001234','2026','000000','-50000.50','0098765']
    for i,value in enumerate(notes):
        field=p.locator('#note'+str(i))
        field.fill(value)
        field.press('Tab')
        expect(field).to_have_value(value)
        if i==0:
            check_notes([value,'','','',''])
    check_notes(notes)
    p.fill('#target','72')
    check_notes(notes)
    p.press('#note0','End')
    p.keyboard.type(' ref')
    notes[0]+=' ref'
    check_notes(notes)
    p.fill('#note3','permit\ufffeA\uffff2026')
    notes[3]='permit A 2026'
    check_notes(notes)
    p.click('#example')
    check_notes(['']*5)
    p.fill('#weight0','24')
    blocked()
    p.fill('#weight0','25')
    expect(p.locator('.review-notes')).to_be_visible()
    p.select_option('#rating4','3')
    p.fill('#note0','=1+2')
    p.fill('#note1','<b>Vendor quotation</b>')
    p.fill('#target','75')
    w = book()
    assert dict(w['Summary'])['Score check']=='Below score target'
    assert dict(w['Summary'])['Overall review']=='Below score target · All minimum ratings met'
    assert dict(w['Summary'])['Criteria below minimum']=='None'
    assert dict(w['Review notes'])['Market demand']=='=1+2'
    assert p.locator('#schedules b').count()==0
    p.fill('#target','74')
    assert dict(book()['Summary'])['Score check']=='Score target met'
    p.fill('#floor','6')
    blocked()
    p.click('#example')
    p.select_option('#rating0','')
    blocked()
    expect(p.locator('#problem')).to_have_text('Select a rating for Market demand.')
    p.click('#clear')
    expect(p.locator('#note0')).to_have_value('')
    assert not errors,errors
    print('Reopened Excel files, interaction, error recovery and layout checks passed')


if __name__=='__main__':
    with sync_playwright() as pw:
        run(pw.chromium.launch(channel='msedge'))
