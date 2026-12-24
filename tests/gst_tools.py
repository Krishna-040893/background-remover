"""Exercise the GST calculators from local files, including reopened exports."""
import csv
from decimal import Decimal, ROUND_HALF_UP
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def test(browser):
    page = browser.new_page(reduced_motion='reduce', timezone_id='America/Los_Angeles')
    page.context.set_offline(True)
    page.set_default_timeout(4000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)
    value = page.locator('#value')
    download = page.locator('#download')

    def read():
        with page.expect_download() as result:
            download.click()
        with result.value.path().open(encoding='utf-8-sig', newline='') as stream:
            return list(csv.reader(stream))

    def layout():
        for width in [320,390,400,740,851,1280]:
            page.set_viewport_size({'width':width,'height':860})
            page.evaluate('document.fonts.ready')
            overflow = page.evaluate("""() => [...document.querySelectorAll(
                'main,.calculator-grid,.entry,.summary,.control,fieldset,.gst-pair,#inputs'
            )].filter(el=>el.scrollWidth > el.clientWidth+1 || el.getBoundingClientRect().right>innerWidth+1)
              .map(el=>[el.className,el.scrollWidth,el.clientWidth])""")
            assert not overflow, (page.url,width,overflow)

    def blocked():
        expect(page.locator('#problem')).to_be_visible()
        expect(page.locator('#answer')).to_be_hidden()
        expect(download).to_be_disabled()

    def visit(slug,example):
        page.goto((ROOT/f'gst-{slug}-calculator/index.html').as_uri())
        expect(value).to_have_text(example)
        layout()
        page.click('#clear')
        blocked()
        page.click('#example')
        expect(value).to_have_text(example)
        assert page.evaluate('localStorage.length === 0 && !location.search')
        assert not errors, errors

    visit('interest-late-fee','₹680.00')
    expect(page.locator('#breakdown')).to_contain_text('20 May 2026')
    expect(page.locator('#breakdown')).to_contain_text('30 May 2026')
    rows = read()
    assert ['IGST','40000.00','3500.00','36500.00','180.00'] in rows
    assert ['Daily fee (INR)','50.00'] in rows and ['Interest base (INR)','36500.00'] in rows
    # Tabbing past a formatted amount must preserve automatic grouping on the next edit.
    page.focus('#prior')
    page.focus('#due')
    page.focus('#prior')
    page.press('#prior','Home')
    page.keyboard.insert_text('1')
    expect(page.locator('#prior')).to_have_value('18500000')
    page.focus('#due')
    expect(page.locator('#prior')).to_have_value('1,85,00,000')
    assert ['Fee cap (INR)','5000.00'] in read()
    page.press('#prior','Control+a')
    page.keyboard.insert_text('1,2')
    page.focus('#due')
    page.focus('#prior')
    blocked()
    expect(page.locator('#prior')).to_have_value('1,2')
    page.click('#example')
    for form in ('1','3b'):
        page.select_option('#formType',form)
        page.fill('#filed','2029-05-21')
        expect(page.locator('#date-warning')).to_contain_text('three-year')
        assert any(row and row[0]=='Date warning' and 'exception' in row[1] for row in read())
        page.fill('#filed','2029-05-20')
        expect(page.locator('#date-warning')).to_be_hidden()
        page.fill('#filed','2026-05-19')
        expect(page.locator('#date-warning')).to_contain_text('precedes')
        expect(value).to_have_text('₹0.00')
        assert any(row and row[0]=='Date warning' and 'precedes' in row[1] for row in read())
    page.click('#example')
    page.fill('#due','2026-03-01')
    page.fill('#filed','2026-03-16')
    page.fill('#igst','1,23,456.78')
    page.fill('#igstMin','500')
    expected = (Decimal('122956.78')*15*Decimal('.18')/365).quantize(Decimal('.01'), rounding=ROUND_HALF_UP)
    assert ['Interest (INR)',str(expected)] in read()
    page.fill('#cgst','-1')
    blocked()
    page.select_option('#formType','1')
    expect(page.locator('#cash-inputs')).to_be_hidden()
    expect(value).to_have_text('₹750.00')
    assert not any(row and row[0] in ('Interest (INR)','IGST') for row in read())
    page.select_option('#status','nil')
    expect(page.locator('#prior')).to_be_disabled()
    expect(value).to_have_text('₹300.00')
    page.select_option('#formType','3b')
    blocked()
    page.fill('#cgst','0')
    page.fill('#filed','2026-03-01')
    expect(value).to_have_text('₹0.00')
    page.fill('#due','')
    blocked()
    print('Date arithmetic, cash offsets, nil and regular return changes passed.',flush=True)

    visit('reverse-charge','₹4,500.00')
    page.select_option('#region','ut')
    page.click('#add-supply')
    blocked()
    second = page.locator('.supply').nth(1)
    second.locator('[name=amount]').fill('5000')
    second.locator('[name=rate]').fill('5')
    second.locator('select').select_option('inter')
    expect(value).to_have_text('₹4,750.00')
    layout()
    rows = read()
    assert rows[0][5]=='UTGST (INR)'
    assert rows[2] == ['2','Inter-state','5','5000.00','0.00','0.00','250.00','250.00']
    assert rows[3][3:] == ['30000.00','2250.00','2250.00','250.00','4750.00']
    for _ in range(10):
        page.click('#add-supply')
    expect(page.locator('#add-supply')).to_be_disabled()
    for row in page.locator('.supply').all():
        row.locator('[name=amount]').fill('55.45')
        row.locator('[name=rate]').fill('5')
        row.locator('select').select_option('local')
    for region in ('state','ut'):
        page.select_option('#region',region)
        expect(value).to_have_text('₹33.36')
        rows = read()
        assert all(row[-4:] == ['1.39','1.39','0.00','2.78'] for row in rows[1:13])
        assert rows[13][-4:] == ['16.68','16.68','0.00','33.36']
        assert 'per supply' in rows[-1][1]
    second.locator('button').click()
    expect(page.locator('#add-supply')).to_be_enabled()
    expect(second.locator('legend')).to_have_text('Supply 2')
    page.click('#example')
    expect(page.locator('.supply')).to_have_count(1)
    expect(value).to_have_text('₹4,500.00')
    print('Mixed RCM rates, split components, 12-line limit and reset passed.',flush=True)

    visit('composition','₹8,000.00')
    prior = page.locator('#prior')
    for _ in range(2):
        prior.focus()
        prior.press('Tab')
    prior.focus()
    prior.press('Home')
    prior.press('1')
    expect(prior).to_have_value('14500000')
    page.focus('#base')
    expect(prior).to_have_value('1,45,00,000')
    assert ['Previous FY turnover (INR)','14500000.00'] in read()
    prior.press('Control+a')
    prior.press('1')
    expect(prior).to_have_value('1')
    page.click('#example')
    page.select_option('#band','lower')
    page.fill('#base','800001')
    expect(value).to_have_text('₹8,000.02')
    rows = read()
    assert ['CGST (INR)','4000.01'] in rows and ['SGST (INR)','4000.01'] in rows
    assert 'quarterly base' in rows[-1][1]
    page.select_option('#region','ut')
    blocked()
    page.select_option('#band','lowerOther')
    rows = read()
    assert ['Registration tax','CGST + UTGST'] in rows
    assert ['Annual limit (INR)','7500000.00'] in rows
    assert any(row[0]=='Limit source' and 'same PAN' in row[1] for row in rows)
    page.select_option('#scheme','services')
    assert ['Limit source','Section 10(2A)'] in read()
    page.click('#example')
    page.select_option('#scheme','restaurant')
    expect(value).to_have_text('₹40,000.00')
    page.fill('#prior','75,00,000.01')
    page.select_option('#band','lower')
    blocked()
    page.select_option('#scheme','services')
    expect(page.locator('#band')).to_be_hidden()
    expect(page.locator('#band-help')).to_be_hidden()
    page.fill('#prior','5000000')
    page.fill('#ytd','5000000.01')
    blocked()
    page.fill('#ytd','5000000')
    expect(value).to_have_text('₹48,000.00')
    rows = read()
    assert ['Annual limit (INR)','5000000.00'] in rows
    assert ['Remaining turnover (INR)','0.00'] in rows
    assert ['Quarterly levy (INR)','48000.00'] in rows
    assert ['SGST (INR)','24000.00'] in rows
    page.fill('#base','5000001')
    blocked()
    assert not errors, errors
    print('Composition category, cap, quarterly base and CSV checks passed.')


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
