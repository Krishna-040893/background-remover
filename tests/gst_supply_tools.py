"""Independent paise calculations and offline GST form / CSV checks."""
import csv
import random
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
UT = {'AN', 'CH', 'DN', 'LA', 'LD'}


def test(browser):
    page = browser.new_page(locale='en-IN', timezone_id='Asia/Kolkata', reduced_motion='reduce')
    page.context.set_offline(True)
    errors = []
    page.on('pageerror',lambda err: errors.append(str(err)))
    page.on('request',lambda r: errors.append(r.url) if not r.url.startswith(('file:', 'blob:')) else None)

    def open_tool(slug):
        page.goto((ROOT/slug/'index.html').as_uri())
        expect(page.locator('#answer')).to_be_visible()
        page.click('#clear')
        if slug == 'gst-tds-calculator':
            expect(page.locator('#coverage')).to_be_focused()
            expect(page.locator('#coverage')).to_have_value('unknown')
        blocked()
        page.click('#example')
        expect(page.locator('#answer')).to_be_visible()
        assert page.locator('#supplier option').count() == 37

    def blocked():
        expect(page.locator('#problem')).to_be_visible()
        expect(page.locator('#answer')).to_be_hidden()
        expect(page.locator('#download')).to_be_disabled()

    def layout():
        for _ in range(2):
            page.click('#theme')
            for w in (320,375,480,768,851,1024,1280):
                page.set_viewport_size({'width':w,'height':800})
                assert page.evaluate("""document.documentElement.scrollWidth <= innerWidth &&
                  [...document.querySelectorAll('#inputs,.entry,.summary,#breakdown')].every(
                  el => el.scrollWidth <= el.clientWidth + 1)"""), (page.url,w)

    def export():
        with page.expect_download() as event:
            page.click('#download')
        path = event.value.path()
        assert path.read_bytes().startswith(b'\xef\xbb\xbf')
        with path.open(encoding='utf-8-sig',newline='') as fh:
            rows = list(csv.reader(fh))
        data = dict(rows)
        assert len(rows) == len(data) and data['Scope']
        assert data.get('Check',data.get('Reason')) == page.inner_text('#explanation')
        if data['RemovePaper'] == 'GST place of supply':
            assert data['Place of supply'] == page.inner_text('#value')
        else:
            assert data[data['RemovePaper']+' (INR)'] == page.inner_text('#value').replace('₹','').replace(',','')
        return data

    sel = page.select_option
    fill = page.fill
    open_tool('gst-tds-calculator')
    expect(page.locator('.method')).to_contain_text('Section 51(1)(d)')
    expect(page.locator('.method a[href*="tds-registration-advisory"]')).to_have_count(1)
    assert export()['SGST (INR)'] == '800.00'
    sel('#deductor','MH')
    assert 'Three different' not in export()['Check']
    sel('#place','KA')
    report = export()
    assert report['GST TDS (INR)'] == '0.00'
    assert all(word in report['Check'] for word in ('CBIC SOP 4(g)', 'Section 51(1)', 'GSTR-7'))
    expect(page.locator('#explanation.adjusted')).to_be_visible()
    sel('#deductor','TN')
    assert 'GSTR-7' not in export()['Check']
    page.click('#example')
    for contract,expected in [('2,49,999.99','0.00'),('2,50,000','0.00'),('250000.01','1600.00')]:
        fill('#contract',contract)
        data = export()
        assert data['GST TDS (INR)'] == expected
        assert data['Combined rate (%)'] == ('0' if expected == '0.00' else '2')
    sel('#supplier','KA')
    assert export()['IGST (INR)'] == '1600.00'
    sel('#place','KA')
    assert export()['GST TDS (INR)'] == '0.00'
    sel('#deductor','KA')
    fill('#payment','0.50')
    assert export()['GST TDS (INR)'] == '0.02'
    sel('#coverage','excluded')
    assert export()['GST TDS (INR)'] == '0.00'
    sel('#coverage','unknown')
    blocked()
    sel('#coverage','covered')
    for bad in ('250000.02','-1','1,22','1.009','0',''):
        fill('#payment',bad)
        blocked()
    page.click('#example')
    page.focus('#contract')
    page.press('#contract','Home')
    page.press('#contract','1')
    assert export()['Taxable contract (INR)'] == '1500000.00'
    layout()
    open_tool('gst-tcs-calculator')
    assert export()['GST TCS (INR)'] == '2300.00'
    for invalid in ('','2024-07'):
        fill('#month',invalid)
        blocked()
    fill('#month','2024-08')
    sel('#place','DL')
    assert export()['IGST (INR)'] == '2300.00'
    fill('#returns','510000')
    report = export()
    assert 'Do not carry excess returns forward' in report['Check']
    assert report['Excess returns (INR)'] == '10000.00' and report['GST TCS (INR)'] == '0.00'
    sel('#supplier','LA')
    sel('#place','LA')
    fill('#sales','2')
    fill('#returns','0')
    assert export()['UTGST (INR)'] == '0.01'
    for invalid in ('-1','1.111','1e2',''):
        fill('#returns',invalid)
        blocked()
    page.click('#example')
    layout()
    # Check the actual functions in the page against independent half-up arithmetic.
    randomizer = random.Random(1301)
    codes = page.locator('#supplier option').evaluate_all('options=>options.slice(1).map(o=>o.value)')
    cases = []
    expected = []
    for kind in ('gstTds','gstTcs'):
        for i in range(1000):
            supplier = randomizer.choice(codes)
            place = supplier if i%2 else randomizer.choice(codes)
            base = Decimal(randomizer.randrange(1,10**14))/100
            data = dict(place=place,supplier=supplier)
            if kind == 'gstTds':
                deductor = randomizer.choice([place,supplier,randomizer.choice(codes)])
                data.update(contract='999999999999.99',payment=str(base),deductor=deductor,coverage='covered')
                if deductor not in (place,supplier):
                    base = Decimal(0)
                rate = Decimal('0.02')
            else:
                returned = Decimal(randomizer.randrange(10**13))/100
                data.update(sales=str(base),returns=str(returned),month='2026-11')
                base = max(Decimal(0),base-returned)
                rate = Decimal('0.005')
            heads = ['IGST'] if place != supplier else ['CGST','UTGST' if place in UT else 'SGST']
            part = (base*rate/len(heads)).quantize(Decimal('.01'),rounding=ROUND_HALF_UP)
            cases.append([kind,data])
            expected.append({head+' (INR)':str(part) for head in heads})
    actual = page.evaluate("""cases=>cases.map(([kind,data])=>Object.fromEntries(
        GSTSupply[kind](data).csvRows.filter(([key])=>/^(CGST|IGST|SGST|UTGST) /.test(key))))""",cases)
    assert actual == expected
    print('2,000 Decimal checks, GST TDS and TCS forms, boundaries and CSVs passed.',flush=True)
    open_tool('gst-place-of-supply')
    assert export()['Place of supply'] == 'Karnataka'
    page.click('#clear')
    sel('#category','movement')
    sel('#supplier','TN')
    assert page.input_value('#registration') == ''
    expect(page.locator('#location')).to_be_hidden()
    blocked()
    sel('#registration','unregistered')
    blocked()
    sel('#location','absent')
    result = export()
    assert result['Place of supply'] == 'Tamil Nadu'
    assert '1 October 2023' in result['Scope']
    expect(page.locator('.calc-note')).to_contain_text('1 October 2023')
    assert page.locator('.references a').first.get_attribute('href').endswith('#page=9')
    # Different transactions can share Section 10(1)(ca). Recheck the invoice.
    for category in ('stationary','movement'):
        sel('#category',category)
        blocked()
        assert page.input_value('#location') == ''
        assert page.locator('#location option[value=absent]').count() == 1
        sel('#location','DL')
        assert export()['Tax heads'] == 'IGST'
    sel('#category','')
    blocked()
    sel('#category','movement')
    blocked()
    sel('#location','absent')
    assert export()['Tax heads'] == 'CGST + SGST'
    sel('#category','property')
    blocked()
    expect(page.locator('#registration')).to_be_hidden()
    assert not page.locator('#location option[value=absent]').count()
    sel('#supplier','DN')
    sel('#location','DN')
    assert export()['Tax heads'] == 'CGST + UTGST'
    layout()
    rules = dict(movement=('10(1)(a)','10(1)(ca)'),stationary=('10(1)(c)','10(1)(ca)'),
                 third=('10(1)(b)',),assembly=('10(1)(d)',),loaded=('10(1)(e)',),
                 general=('12(2)(a)','12(2)(b)'),property=('12(3)',),performed=('12(4)',),
                 training=('12(5)(a)','12(5)(b)'),admission=('12(6)',),event=('12(7)(i)','12(7)(ii)'),
                 freight=('12(8)(a)','12(8)(b)'),passenger=('12(9)(a)','12(9)(b)'),
                 onboard=('12(10)',),insurance=('12(13)(a)','12(13)(b)'))
    for key,sections in rules.items():
        sel('#category',key)
        for i,section in enumerate(sections):
            if len(sections)==2:
                sel('#registration','unregistered' if i else 'registered')
            blocked()
            sel('#location','DL')
            result = export()
            subclause = '(i)' if section == '12(2)(b)' else ''
            assert result['Rule'].endswith('Section '+section+subclause)
            assert ('1 October 2023' in result['Scope']) == (section == '10(1)(ca)')
            assert result['Place of supply']=='Delhi' and result['Tax heads']=='IGST'
            if section in ('12(2)(b)','10(1)(ca)'):
                sel('#location','absent')
                fallback = export()
                assert fallback['Tax heads']=='CGST + UTGST'
                if section == '12(2)(b)':
                    assert fallback['Rule'].endswith('12(2)(b)(ii)')
                    help_text = page.inner_text('#location-help').lower()
                    assert 'on record' in help_text and 'invoice' not in help_text
                else:
                    expect(page.locator('#location-help')).to_contain_text('state name on the invoice')
    page.click('#clear')
    blocked()
    page.click('#example')
    assert export()['Place of supply']=='Karnataka'
    assert not errors, errors
    assert page.evaluate('localStorage.length===0')
    print('15 transaction categories, place-of-supply rules, recovery and layouts passed.')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge')
        test(browser)
        browser.close()
