"""Offline browser checks and independent Decimal comparison of actual downloads."""
import csv
from decimal import Decimal as D, ROUND_HALF_UP
from pathlib import Path
from urllib.parse import urlsplit
from xml.etree import ElementTree
from html.parser import HTMLParser
import json

from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
ROUTES = ['gst-calculator', 'tds-calculator', 'emi-calculator', 'dscr-calculator',
          'break-even-calculator', 'financial-ratios', 'irr-npv-calculator',
          'depreciation-calculator', 'cash-flow-statement', 'drawing-power-calculator']


class Links(HTMLParser):
    def handle_starttag(self, tag, attrs):
        props = dict(attrs)
        if tag == 'link' and props.get('rel') == 'canonical':
            self.canonical = props['href']
        for key in ['src', 'href']:
            url = urlsplit(props.get(key, ''))
            if url.scheme or not url.path:
                continue
            dest = (self.folder / url.path).resolve()
            if dest.is_dir():
                dest /= 'index.html'
            assert dest.is_file(), (self.folder, url.path)


def check_links():
    sitemap = [element.text for element in ElementTree.parse(ROOT/'sitemap.xml').iter() if element.tag.endswith('loc')]
    redirects = {entry['destination'] for entry in json.loads((ROOT/'vercel.json').read_text())['redirects']}
    assert len(sitemap) == len(set(sitemap))
    for html in ROOT.rglob('index.html'):
        parser = Links()
        parser.folder = html.parent
        parser.feed(html.read_text(encoding='utf-8'))
        if html.parent.name != 'design-system':
            path = html.relative_to(ROOT).as_posix().removesuffix('index.html')
            assert parser.canonical == 'https://removepaper.com/' + path
            assert parser.canonical in sitemap and parser.canonical in redirects
    print('Site links, canonicals and redirects OK', flush=True)


def compare_schedule(rows, principal=1000000, annual='0.09', term=60):
    # Compute the instalment with a separate decimal annuity formula.
    money = lambda x: x.quantize(D('.01'), rounding=ROUND_HALF_UP)
    balance = D(principal)
    monthly = D(annual)/12
    factor = (1+monthly)**term
    emi = money(balance*factor*monthly/(factor-1))
    assert len(rows) == term+1
    for month, row in enumerate(rows[1:], 1):
        interest = money(balance*monthly)
        due = emi if month < term else balance+interest
        capital = due-interest
        assert list(map(D,row[:6])) == [month,balance,due,capital,interest,balance-capital]
        balance -= capital
    assert balance == 0


def test(browser):
    page = browser.new_page(viewport={'width': 1280, 'height': 880})
    page.set_default_timeout(7000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('console', lambda m: errors.append(m.text) if m.type == 'error' else None)
    page.on('request', lambda req: errors.append(req.url) if not req.url.startswith('file:') else None)
    page.context.set_offline(True)
    page.goto((ROOT/'tools/index.html').as_uri())
    page.fill('#find-tool','amortization')
    expect(page.locator('.tool-grid a:visible')).to_have_count(1)
    page.press('#find-tool','Enter')
    expect(page.locator('h1')).to_contain_text('EMI')
    for route in ROUTES:
        page.goto((ROOT/route/'index.html').as_uri())
        expect(page.locator('#answer')).to_be_visible()
        page.click('#theme')
        for width in (320,390,768,860,1280):
            page.set_viewport_size({'width':width, 'height':850})
            assert page.evaluate("""() => [...document.querySelectorAll('main,.calculator-grid,.summary,.entry,#inputs,.topbar,.control')].every(
               x => x.scrollWidth <= x.clientWidth + 2 && x.getBoundingClientRect().right <= innerWidth+1)"""),(route,width)
        with page.expect_download() as event:
            page.click('#download')
        with event.value.path().open(encoding='utf-8-sig', newline='') as stream:
            rows = list(csv.reader(stream))
        assert len(rows)>3
        result = page.locator('#value')
        if route == 'emi-calculator':
            compare_schedule(rows)
            for amount, annual, term in [(300000,42,360),(500000,24,600)]:
                page.fill('#principal',str(amount))
                page.fill('#rate',str(annual))
                page.fill('#term',str(term))
                expect(page.locator('#metric')).to_contain_text('Final payment')
                with page.expect_download() as event:
                    page.click('#download')
                with event.value.path().open(encoding='utf-8-sig', newline='') as stream:
                    adjusted = list(csv.reader(stream))
                    compare_schedule(adjusted,amount,D(annual)/100,term)
                    assert adjusted[0][6]=='Final payment adjustment'
                    assert 'Check the last payment' in adjusted[-1][6]
            page.fill('#rate','0')
            page.fill('#principal','1,20,000')
            page.fill('#term','12')
            expect(result).to_have_text('₹10,000.00')
            expect(page.locator('#ledger tbody tr')).to_have_count(12)
        elif route == 'gst-calculator':
            assert ['Total GST','₹1,800.00'] in rows
            page.select_option('#price','exclusive')
            page.fill('#amount','1000')
            page.fill('#rate','5')
            page.select_option('#supply','inter')
            expect(result).to_have_text('₹1,050.00')
            expect(page.locator('#breakdown')).to_contain_text('IGST')
        elif route == 'tds-calculator':
            expect(result).to_have_text('₹6,000.00')
            page.select_option('#category','individual')
            page.fill('#amount','15000')
            page.fill('#previous','90000')
            page.fill('#withheld','900')
            expect(result).to_have_text('₹150.00')
            page.select_option('#category','equipment')
            expect(page.locator('#previous')).to_have_value('0')
            expect(page.locator('#period')).to_contain_text('month')
            expect(result).to_have_text('₹0.00')
        elif route == 'dscr-calculator':
            page.click('#add-loan')
            page.locator('.loan [name=principal]').last.fill('300000')
            expect(result).to_have_text('1.00×')
            page.click('.loan button')
            expect(result).to_have_text('1.25×')
            page.fill('#cash','(₹1500000)')
            expect(result).to_have_text('-1.25×')
        elif route == 'break-even-calculator':
            expect(result).to_have_text('500 units')
            page.fill('#variable','500')
            expect(page.locator('#answer')).to_be_hidden()
        elif route == 'financial-ratios':
            page.fill('#profit','-160000')
            expect(page.locator('#breakdown')).to_contain_text('-10.00%')
        elif route == 'depreciation-calculator':
            expect(result).to_have_text('₹90,000.00')
            expect(page.locator('#rate')).to_be_hidden()
            assert rows[-1] == ['5','140000.00','90000.00','450000.00','50000.00']
            page.select_option('#method','wdv')
            expect(page.locator('#rate')).to_be_visible()
            expect(result).to_have_text('₹1,25,000.00')
            page.fill('#rate','17.555')
            page.fill('#years','20')
            with page.expect_download() as event:
                page.click('#download')
            with event.value.path().open(encoding='utf-8-sig', newline='') as stream:
                schedule = list(csv.reader(stream))
            assert ['Annual rate (%)','17.555'] in schedule
            balance = D(500000)
            for year,row in enumerate(schedule[-20:],1):
                charge = min(balance-D(50000),(balance*D('0.17555')).quantize(D('.01'),rounding=ROUND_HALF_UP))
                balance -= charge
                assert list(map(D,row)) == [year,balance+charge,charge,D(500000)-balance,balance]
            assert balance == D(50000)
            page.fill('#rate','101')
            expect(page.locator('#download')).to_be_disabled()
            expect(page.locator('#ledger')).to_be_hidden()
            page.select_option('#method','slm')
            expect(page.locator('#download')).to_be_enabled()
            page.fill('#residual','500001')
            expect(page.locator('#download')).to_be_disabled()
        elif route == 'drawing-power-calculator':
            expect(result).to_have_text('₹18,00,000.00')
            report = dict(rows)
            assert report['Stock statement date']=='2026-11-30'
            assert report['Stock after margin (INR)']=='1200000.00'
            assert report['Debts after margin (INR)']=='600000.00'
            assert report['Available to draw (INR)']=='250000.00'
            assert rows[0]==['RemovePaper','Drawing power calculator']
            for date,warning in [('2000-01-01','days old'),('9999-12-31','Future')]:
                page.fill('#asOf',date)
                expect(page.locator('#date-warning')).to_contain_text(warning)
                with page.expect_download() as event:
                    page.click('#download')
                with event.value.path().open(encoding='utf-8-sig', newline='') as stream:
                    dated = dict(csv.reader(stream))
                assert dated['Stock statement date']==date
                assert dated['Date warning']==page.locator('#date-warning').text_content()
            page.click('#example')
            page.fill('#limit','15,00,000')
            expect(page.locator('#breakdown')).to_contain_text('₹50,000.00')
            expect(page.locator('#explanation')).to_contain_text('Outstanding exceeds')
            page.fill('#debtMargin','39.375')
            page.fill('#debts','1200000.51')
            with page.expect_download() as event:
                page.click('#download')
            with event.value.path().open(encoding='utf-8-sig', newline='') as stream:
                report = dict(csv.reader(stream))
            debts=(D('1000000.51')*D('.60625')).quantize(D('.01'),rounding=ROUND_HALF_UP)
            assert D(report['Drawing power (INR)'])==1200000+debts
            assert report['Available to draw (INR)']=='0.00'
            assert report['Excess outstanding (INR)']=='50000.00'
            for field,invalid in [('asOf',''),('debts','1,2'),('creditors','2200000.01'),
                                  ('overdue','1200000.01'),('stockMargin','100.001'),('used','-1')]:
                page.fill('#'+field,invalid)
                expect(page.locator('#answer')).to_be_hidden()
                expect(page.locator('#download')).to_be_disabled()
                page.click('#example')
                expect(result).to_have_text('₹18,00,000.00')
        elif route == 'cash-flow-statement':
            expect(result).to_have_text('₹2,50,000.00')
            assert rows[4] == ['Total','765000.00','635000.00','130000.00']
            assert ['Calculated closing cash','250000.00'] in rows
            page.fill('#observed','250000')
            expect(page.locator('#explanation')).to_contain_text('balances match')
            page.fill('#observed','2,50,000.01')
            expect(page.locator('#explanation')).to_contain_text('₹0.01 below')
            with page.expect_download() as event:
                page.click('#download')
            with event.value.path().open(encoding='utf-8-sig', newline='') as stream:
                assert ['Calculated less recorded','-0.01'] in list(csv.reader(stream))
            page.fill('#opening','-0.50')
            page.locator('#operatingIn').focus()
            expect(result).to_have_text('₹1,29,999.50')
            page.fill('#investingOut','-1')
            expect(page.locator('#download')).to_be_disabled()
        else:
            assert D(rows[-1][-1]) == D('54197.12')
            page.fill('#flows','-100\n110')
            expect(result).to_have_text('₹0.00')
            expect(page.locator('#breakdown')).to_contain_text('10.00%')
            page.fill('#flows','-100000\n'+'200\n'*119)
            for width in [320,390,1280]:
                page.set_viewport_size({'width':width,'height':850})
                bars=page.locator('.flow-chart span')
                expect(bars).to_have_count(120)
                assert bars.evaluate_all('items=>items.every(el=>el.getBoundingClientRect().width>=1)')
                assert page.locator('.flow-chart i').evaluate_all('items=>items.every(el=>el.getBoundingClientRect().height>=2)')
                assert page.locator('.flow-chart').evaluate('el=>parseFloat(getComputedStyle(el).columnGap)>=1 && el.scrollWidth<=el.clientWidth+1')
        page.click('#clear')
        expect(page.locator('#answer')).to_be_hidden()
        expect(page.locator('#download')).to_be_disabled()
        page.click('#example')
        expect(page.locator('#answer')).to_be_visible()
        assert page.evaluate('localStorage.length === 0 && Object.keys(sessionStorage).every(k => k === "rp-theme")')
        assert not errors,errors
        print(route, 'OK', flush=True)
    page.close()


if __name__ == '__main__':
    check_links()
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
