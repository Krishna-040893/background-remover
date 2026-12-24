"""Offline payroll interaction checks and independent monthly salary cases."""
import csv
from pathlib import Path
from random import Random
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def expected(state, band, month, pay):
    if state == 'TS':
        return 200 if pay > 20000 else 150 if pay > 15000 else 0
    if state == 'GJ':
        return 200 if pay > 12000 else 0
    if state == 'KA' and pay < 25000:
        return 0
    if state == 'MH':
        if band == 'men' and pay <= 10000:
            return 175 if pay > 7500 else 0
        if band == 'women' and pay <= 25000:
            return 0
    return 300 if month == 2 else 200


def check_schedules(page):
    rng = Random(1401)
    cases, forecasts = [], []
    for state, band in [('KA',''), ('TS',''), ('GJ',''), ('MH','men'), ('MH','women')]:
        for _ in range(200):
            case = dict(state=state, band=band, period='Feb 2027', salary=rng.randrange(40000))
            amounts = []
            for i in range(12):
                if rng.randrange(2):
                    case[f'pay{i}'] = rng.randrange(40000)
                pay = case.get(f'pay{i}', case['salary'])
                amounts.append(100 * expected(state, band, (i+3)%12+1, pay))
            cases.append(case)
            forecasts.append(amounts)
    assert page.evaluate("""cases=>cases.map(item=>
        ProfessionalTax.professionalTax(item).schedule.map(row=>row[3]))""", cases) == forecasts


def test(browser):
    page = browser.new_page(locale='en-IN', timezone_id='Asia/Kolkata', reduced_motion='reduce')
    errors = []
    page.context.set_offline(True)
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith(('file:', 'blob:')) else None)
    page.goto((ROOT/'professional-tax-calculator/index.html').as_uri())
    check_schedules(page)

    def blocked():
        for selector in ('#answer','#ledger'):
            expect(page.locator(selector)).to_be_hidden()
        expect(page.locator('#problem')).to_be_visible()
        expect(page.locator('#download')).to_be_disabled()

    def exported(value, total):
        expect(page.locator('#value')).to_have_text(f'₹{value}.00')
        with page.expect_download() as event:
            page.click('#download')
        path = event.value.path()
        assert path.read_bytes().startswith(b'\xef\xbb\xbf')
        with path.open(encoding='utf-8-sig',newline='') as f:
            rows = list(csv.reader(f))
        summary, schedule = dict(rows[:8]), rows[10:]
        assert len(schedule) == 12 and schedule[0][0]=='Apr 2026' and schedule[-1][0]=='Mar 2027'
        assert summary['Rule'] == page.locator('#explanation').inner_text()
        assert int(summary['Selected PT (INR)']) == value
        assert int(summary['Annual PT (INR)']) == total == sum(int(r[3]) for r in schedule)
        assert summary['Selected month'] == page.locator('#ledger tr[aria-current] th').inner_text()
        for cells, row in zip(page.locator('#ledger tbody tr').all(), schedule, strict=True):
            assert [s.replace('₹','').replace(',','').removesuffix('.00') for s in
                    cells.locator('th,td').all_inner_texts()] == [s.replace('₹','').replace(',','') for s in row]
        return summary, schedule

    exported(300,2500)
    expect(page.locator('#band')).to_be_hidden()
    page.select_option('#state','MH')
    blocked()
    page.select_option('#band','men')
    page.fill('#salary','10000')
    page.click('#changes summary')
    page.fill('#pay11','10001')
    rule = exported(175,2125)[0]['Rule']
    assert '₹175' in rule and '₹300' not in rule
    page.fill('#pay11','')
    page.click('#changes summary')
    page.fill('#salary','25000')
    page.select_option('#band','women')
    assert 'zero-tax' in exported(0,0)[0]['Rule']
    page.fill('#salary','25001')
    page.click('#changes summary')
    page.fill('#pay10','25000')
    page.fill('#pay0','0')
    page.fill('#pay11','35000')
    page.click('#changes summary')
    expect(page.locator('#change-count')).to_contain_text('3 entered')
    exported(0,2000)
    page.select_option('#period','Mar 2027')
    summary, schedule = exported(200,2000)
    assert 'Women' in summary['Payroll schedule'] and schedule[11][1]=='35000'
    page.click('#changes summary')
    for bad in ['1,2','-500','1.25','1e5']:
        page.fill('#pay0',bad)
        blocked()
    page.fill('#pay0','')
    exported(200,2200)
    page.select_option('#band','men')
    page.fill('#salary','7501')
    exported(200,2250)  # Ten months at 175, February at 300, March at 200
    page.select_option('#state','TS')
    expect(page.locator('#band')).to_be_hidden()
    page.fill('#salary','20000')
    exported(200,1900)
    page.select_option('#state','GJ')
    expect(page.locator('#gujarat')).to_be_visible()
    assert 'designated authority' in exported(200,2400)[0]['Rule']
    page.select_option('#state','MH')
    blocked()
    expect(page.locator('#band')).to_have_value('')
    page.select_option('#band','women')
    page.fill('#salary','999999999999')
    for _ in range(2):
        page.click('#theme')
        for w in (320,375,480,768,851,1024,1280):
            page.set_viewport_size({'width':w,'height':800})
            assert page.evaluate("""document.documentElement.scrollWidth <= innerWidth &&
                [...document.querySelectorAll('#inputs,.entry,.summary,#breakdown,#changes')].every(
                  el => el.scrollWidth <= el.clientWidth + 1)"""), w
    page.click('#clear')
    blocked()
    expect(page.locator('#state')).to_be_focused()
    assert page.input_value('#period') == page.input_value('#pay10') == page.input_value('#salary') == ''
    page.click('#example')
    exported(300,2500)
    page.eval_on_selector('#pay11', "el=>el.value='invalid'")
    page.click('#download')
    blocked()
    assert not errors, errors
    print('1,000 schedules, salary edits, validation, reopened CSVs and responsive payroll layouts passed.')


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
