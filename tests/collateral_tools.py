"""Offline collateral worksheet, CSV and independent decimal checks."""
import csv
from decimal import Decimal as D, ROUND_HALF_UP
from pathlib import Path
from random import Random

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def check_math(page):
    rng = Random(9)
    cases = []
    for i in range(500):
        def money():
            return str(D(rng.randrange(1, 10**14))/100)
        cases.append(dict(loan=money(), assets=[
            dict(valuation=money(), haircut=str(D(rng.randrange(100001))/1000),
                 claims=money() if rng.randrange(2) else '0') for _ in range(1+i%8)]))
    results = page.evaluate('cases=>cases.map(d=>Calculations.collateral(d).csvRows)', cases)
    for case, rows in zip(cases, results):
        loan = D(case['loan'])
        gross = available = prior = D(0)
        excess = []
        for n, asset in enumerate(case['assets'], 1):
            value, haircut, claims = map(D, (asset['valuation'],asset['haircut'],asset['claims']))
            reduced = round_money(value*(1-haircut/100))
            net = max(D(0), reduced-claims)
            gross += value
            prior += claims
            if claims > reduced:
                excess.append(n)
            available += net
            assert rows[n+2][0] == n
            assert list(map(D, rows[n+2][3:])) == [reduced, claims, net]
        summary = dict(r for r in rows if len(r)==2)
        assert D(summary['Available collateral (INR)']) == available
        assert D(summary['Gross LTV (%)']) == round_money(loan*100/gross)
        assert D(summary['Combined LTV (%)']) == round_money((loan+prior)*100/gross)
        assert D(summary['Total prior claims (INR)']) == prior
        assert [int(r[1].split()[1]) for r in rows if r and r[0]=='Asset warning']==excess
        assert D(summary['Adjusted coverage (x)']) == round_money(available/loan)
        assert D(rows[-3][1]) == abs(available-loan)


def round_money(x):
    return x.quantize(D('0.01'), rounding=ROUND_HALF_UP)


def run(browser):
    p = browser.new_page(accept_downloads=True, reduced_motion='reduce')
    p.context.set_offline(True)
    errors = []
    p.on('pageerror', lambda e: errors.append(str(e)))
    p.on('request', lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)
    p.on('console', lambda m: errors.append(m.text) if m.type=='error' else None)
    p.goto((ROOT/'collateral-coverage-calculator/index.html').as_uri())
    result, download = p.locator('#value'), p.locator('#download')
    assets = p.locator('#assets fieldset')

    def blocked():
        expect(download).to_be_disabled()
        expect(p.locator('#answer')).to_be_hidden()
        expect(p.locator('#ledger')).to_be_hidden()
        expect(p.locator('#problem')).to_be_visible()

    def export():
        with p.expect_download() as event:
            download.click()
        with event.value.path().open(encoding='utf-8-sig', newline='') as f:
            return list(csv.reader(f))

    expect(result).to_have_text('1.25×')
    expect(p.locator('.legend')).to_contain_text('Available 62.5%')
    rows = export()
    assert rows[3] == ['1','4000000.00','25','3000000.00','500000.00','2500000.00']
    assert ['Gross LTV (%)','50.00'] in rows
    assert ['Combined LTV (%)','62.50'] in rows
    assert p.locator('#ledger tbody td').nth(1).text_content()=='25%'
    assert ['Collateral surplus (INR)','500000.00'] in rows
    p.click('#add-asset')
    assets.last.locator('[name=valuation]').fill('10,00,000')
    assets.last.locator('[name=haircut]').fill('0')
    claims = assets.last.locator('[name=claims]')
    claims.fill('3000000')
    claims.press('Tab')
    expect(claims).to_have_value('30,00,000')
    expect(result).to_have_text('1.25×')
    expect(p.locator('#breakdown')).to_contain_text('40.00%')
    expect(p.locator('#breakdown')).to_contain_text('110.00%')
    warning='Asset 2 prior claims exceed its value after haircut by ₹20,00,000.00.'
    expect(p.locator('#explanation')).to_contain_text(warning)
    rows=export()
    assert ['Gross LTV (%)','40.00'] in rows and ['Combined LTV (%)','110.00'] in rows
    assert ['Total prior claims (INR)','3500000.00'] in rows
    assert ['Collateral surplus (INR)','500000.00'] in rows
    assert ['Asset warning',warning+' Excess claims do not reduce other assets.'] in rows
    claims.fill('1000000')
    expect(p.locator('#explanation')).not_to_contain_text('Asset 2')
    assert not any(r and r[0]=='Asset warning' for r in export())
    claims.fill('1000000.01')
    expect(p.locator('#explanation')).to_contain_text('by ₹0.01')
    assets.last.locator('button').click()
    expect(p.locator('#explanation')).not_to_contain_text('Asset 2')
    expect(p.locator('#breakdown')).to_contain_text('62.50%')
    p.fill('[name=haircut]', '40')
    expect(result).to_have_text('0.95×')
    assert ['Collateral shortfall (INR)','100000.00'] in export()
    p.click('#add-asset')
    blocked()
    assets.last.locator('[name=valuation]').fill('2,00,000')
    assets.last.locator('[name=haircut]').fill('101')
    blocked()
    assets.last.locator('[name=haircut]').fill('100.0001')
    blocked()
    expect(p.locator('#problem')).to_contain_text('asset 2')
    assets.last.locator('[name=haircut]').fill('50')
    assets.last.locator('[name=claims]').fill('0.01')
    expect(result).to_have_text('1.00×')
    expect(p.locator('#explanation')).to_contain_text('falls short')
    assert ['Collateral shortfall (INR)','0.01'] in export()
    for _ in range(6):
        p.click('#add-asset')
        assets.last.locator('[name=valuation]').fill('500')
        assets.last.locator('[name=haircut]').fill('100')
    expect(p.locator('#add-asset')).to_be_disabled()
    expect(p.locator('#ledger tbody tr')).to_have_count(8)
    assets.nth(1).locator('button').click()
    expect(p.locator('#add-asset')).to_be_enabled()
    expect(assets.last.locator('legend')).to_have_text('Asset 7')
    assert export()[4] == ['2','500.00','100','0.00','0.00','0.00']
    p.click('#theme')
    for width in (320,390,540,768,851,1024,1280):
        p.set_viewport_size({'width':width,'height':800})
        assert p.evaluate('document.documentElement.scrollWidth <= innerWidth'), width
        expect(p.locator('#download')).to_be_enabled()
    p.click('#clear')
    blocked()
    expect(assets).to_have_count(1)
    expect(p.locator('[name=claims]')).to_have_value('0')
    p.click('#example')
    expect(result).to_have_text('1.25×')
    p.fill('#loan','1,2')
    blocked()
    p.fill('#loan','20,00,000')
    expect(result).to_have_text('1.25×')
    check_math(p)
    assert not errors, errors
    print('Collateral CSV, asset editing, responsive layouts and 500 Decimal cases passed')


if __name__ == '__main__':
    with sync_playwright() as pw:
        run(pw.chromium.launch(channel='msedge'))
