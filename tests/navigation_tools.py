"""Exercise shared site navigation in offline Edge, including file:// links."""
from pathlib import Path
from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]


def test(browser):
    page = browser.new_page(reduced_motion='reduce', viewport={'width': 1366, 'height': 850})
    page.context.set_offline(True)
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith(('file:', 'blob:', 'data:')) else None)

    def go(slug):
        page.goto((ROOT/slug/'index.html').as_uri())

    def width(w):
        page.set_viewport_size({'width': w, 'height': 700})
        overflow = page.evaluate("""() => [...document.querySelectorAll(
          '.topbar, #tool-panel, .footer-inner, .company-details, .nav-panel-head, .nav-panel-foot'
        )].filter(e => e.scrollWidth > e.clientWidth+1 || e.getBoundingClientRect().right > innerWidth+1)
        .map(e => e.className || e.id)""")
        assert not overflow, (page.url, w, overflow)

    go('tools')
    panel = page.locator('#tool-panel')
    toggle = page.locator('button.all-tools')
    query = page.locator('#menu-query')
    visible = panel.locator('.nav-items a:visible')
    catalogue = set(page.locator('.tool-grid a').evaluate_all('links=>links.map(a=>a.href)'))
    assert len(catalogue) == 74
    for route in sorted(catalogue | {(ROOT/slug/'index.html').as_uri()
                                     for slug in ('tools', 'privacy', 'terms', 'design-system')}):
        page.goto(route)
        if Path(route).parent.name in {'compress-pdf', 'redact-pdf', 'pdf-ocr', 'unlock-pdf'}:
            for mode in ('dark', 'light'):
                page.click('#theme')
                assert page.evaluate('document.documentElement.dataset.theme') == mode
                assert page.evaluate("sessionStorage.getItem('rp-theme')") == mode
                expect(page.locator('#theme')).to_have_attribute('aria-label', 'Switch to '+('light' if mode=='dark' else 'dark')+' mode')
        expect(toggle).to_have_attribute('aria-expanded', 'false')
        links = panel.locator('.nav-items a')
        expect(links).to_have_count(74)
        if page.locator('body.tax-sheet,body.payroll').count():
            expect(page.locator('.footer-end p span')).to_contain_text('Calculations run in your browser.')
        assert set(links.evaluate_all('links=>links.map(a=>a.href)')) == catalogue
        expect(panel.locator('a[aria-current=page]')).to_have_count(int(route in catalogue))
        expect(page.locator('.company-details')).to_contain_text('Grievance Officer')
        expect(page.locator('footer a[href^="mailto:"]')).to_have_count(1)
        width(320)
        toggle.click()
        expect(panel.locator('h2 button:visible')).to_have_count(10)
        width(320)
        width(1280)
        expect(visible).to_have_count(74)
        page.keyboard.press('Escape')
        expect(toggle).to_be_focused()
    print('Every page links to all 74 tools and keeps company details visible', flush=True)

    go('')
    finder = page.locator('button#tool-finder')
    finder.press('Space')
    expect(query).to_be_focused()
    expect(finder).to_have_attribute('aria-expanded', 'true')
    page.keyboard.press('Escape')
    expect(finder).to_be_focused()
    expect(finder).to_have_attribute('aria-expanded', 'false')
    page.keyboard.press('/')
    expect(query).to_be_focused()
    def filing_search(field,results):
        fees='roc-annual-filing-fee-calculator'
        dates='roc-annual-filing-due-date-calculator'
        mgt='mgt-14-due-date-calculator'
        for term,slugs in [
            ('AGM',[fees,dates,'quorum-calculator','agm-due-date-calculator','meeting-notice-calculator','adt-1-due-date-calculator']),
            ('PT calculator',['professional-tax-calculator']),('PT',['professional-tax-calculator']),
            ('salary TDS',['salary-tds-calculator']),('TDS on salary',['salary-tds-calculator']),
            ('PT Maharashtra',['professional-tax-calculator']),('February PT',['professional-tax-calculator']),
            ('monthly TDS',['salary-tds-calculator']),('marginal relief',['salary-tds-calculator']),
            ('GSTR-9 reconciliation',['gstr-9-annual-return-helper']),('table 8D',['gstr-9-annual-return-helper']),
            ('statement 3a',['gst-refund-calculator']),('refund ceiling',['gst-refund-calculator']),
            ('compress pdf',['compress-pdf']),('reduce pdf size',['compress-pdf']),
            ('redact',['redact-pdf']),('black out',['redact-pdf']),
            ('pdf to text',['pdf-ocr']),('hide text',['redact-pdf']),
            ('add text to PDF',['add-text-to-pdf']),
            ('ocr',['pdf-ocr']),('image to text',['pdf-ocr']),
            ('unlock pdf',['unlock-pdf']),('PW remover',['unlock-pdf']),
            ('section 392',['salary-tds-calculator']),('inverted duty',['gst-refund-calculator']),
            ('gst refund',['gst-refund-calculator']),('gstr9',['gstr-9-annual-return-helper']),
            ('GSTR-9',['gstr-9-annual-return-helper']),
            ('payroll',['professional-tax-calculator','salary-tds-calculator']),('Karnataka',['professional-tax-calculator']),
            ('scrap',['gst-tds-calculator']),('used cooking oil',['gst-tds-calculator']),
            ('lut',['gst-refund-calculator']),('LUT refund',['gst-refund-calculator']),
            ('annual return',['gstr-9-annual-return-helper',fees,dates]),
            ('annual returns',['gstr-9-annual-return-helper',fees,dates]),
            ('salary',['professional-tax-calculator','salary-tds-calculator']),
            ('non-salary',['tds-calculator']),
            ('gst returns',['gstr-9-annual-return-helper','gst-interest-late-fee-calculator','gst-tds-calculator','gst-tcs-calculator']),
            ('gst return',['gstr-9-annual-return-helper','gst-interest-late-fee-calculator','gst-tds-calculator','gst-tcs-calculator']),
            ('gst calculator',['gst-refund-calculator','gst-calculator','gst-tds-calculator','gst-tcs-calculator','gst-place-of-supply',
                               'gst-interest-late-fee-calculator','gst-reverse-charge-calculator',
                               'gst-composition-calculator','e-way-bill-validity-calculator']),
            ('e-way',['e-way-bill-validity-calculator']),
            ('e-way bill',['e-way-bill-validity-calculator']),('ewb',['e-way-bill-validity-calculator']),('ewaybill',['e-way-bill-validity-calculator']),
            ('gst tds',['gst-tds-calculator']),('GSTR-7',['gst-tds-calculator']),
            ('GSTR8',['gst-tcs-calculator']),('GST TCS',['gst-tcs-calculator']),
            ('bill to ship to',['gst-place-of-supply']),('place of supply',['gst-place-of-supply']),('GST POS',['gst-place-of-supply']),
            ('bill-to, ship-to',['gst-place-of-supply']),('bill to / ship to',['gst-place-of-supply']),
            ('GST POS calculator',['gst-place-of-supply']),('TDS under GST',['gst-tds-calculator']),
            ('TCS under GST',['gst-tcs-calculator']),
            ('pos calculator',['gst-place-of-supply']),('section 10',['gst-place-of-supply']),
            ('section 101',['meeting-notice-calculator']),('section 103',['quorum-calculator']),
            ('gst',['gst-refund-calculator','gstr-9-annual-return-helper','gstr-1-reconciliation','gstr-2b-reconciliation','gst-calculator',
                    'gst-interest-late-fee-calculator','gst-reverse-charge-calculator',
                    'gst-composition-calculator','gst-tds-calculator','gst-tcs-calculator',
                    'gst-place-of-supply','e-way-bill-validity-calculator','hsn-sac-search',
                    'duplicate-invoice-finder']),
            ('mgt',[mgt,fees,dates]),('late fees',[fees,'gst-interest-late-fee-calculator']),
            ('MGT-7',[fees,dates]),('mgt 7a',[fees,dates]),('MGT7',[fees,dates]),
            ('MGT-14',[mgt]),('resolution',[mgt,'resolution-voting-calculator']),
            ('late fee',[fees,'gst-interest-late-fee-calculator']),('waiver',[fees]),('circular',[fees]),
            ('05/2026',[fees])]:
            field.fill(term)
            actual=set(results.evaluate_all('links=>links.map(a=>a.href)'))
            assert actual=={(ROOT/slug/'index.html').as_uri() for slug in slugs},(term,actual)
    filing_search(query,visible)
    query.fill('---')
    expect(page.locator('#menu-status')).to_be_empty()
    expect(visible).to_have_count(74)
    query.press('Enter')
    expect(panel).to_be_visible()
    for term, slug in [('pdf to text','pdf-ocr'),('scan compression','compress-pdf'),('redaction','redact-pdf'),('OCR','pdf-ocr'),('pdf password remover','unlock-pdf'),('LUT','gst-refund-calculator'),('salary tds','salary-tds-calculator'),('gstr9','gstr-9-annual-return-helper'),('gst refund','gst-refund-calculator'),('merge','merge-pdf'), ('amortization','emi-calculator'),
                       ('pdf excel','pdf-to-excel'), ('signature resize','signature-resizer'),
                       ('GSTR-1', 'gstr-1-reconciliation'), ('wdv', 'depreciation-calculator'),
                       ('cashflow', 'cash-flow-statement'), ('tallyprime','tally-export'),
                       ('annual financial','annual-financial-summary'), ('hsn sac','hsn-sac-search'),
                       ('gst late fee','gst-interest-late-fee-calculator'), ('rcm','gst-reverse-charge-calculator'),
                       ('cmp08','gst-composition-calculator'), ('cash credit','drawing-power-calculator'),
                       ('tandon','mpbf-calculator'), ('fundflow','fund-flow-statement'),
                       ('credit monitoring','cma-report-generator'), ('ltv','collateral-coverage-calculator'),
                       ('idc','interest-during-construction-calculator'), ('what if','project-sensitivity-analysis'),
                       ('tev','project-viability-scorecard'), ('sa 530','audit-sampling'),
                       ('duplicate invoice','duplicate-invoice-finder'), ('missing voucher','voucher-sequence-gap-checker'),
                       ('aging','receivables-ageing-analysis'), ('random row picker','audit-sampling'),
                       ('accounts payable','duplicate-invoice-finder'), ('invoice numbering','voucher-sequence-gap-checker'),
                       ('sundry debtors','receivables-ageing-analysis'), ('agm due','agm-due-date-calculator'),
                       ('clear days','meeting-notice-calculator'), ('special resolution','resolution-voting-calculator'),
                       ('section 174','quorum-calculator'), ('MGT-7A due','roc-annual-filing-due-date-calculator'),
                       ('section 139','adt-1-due-date-calculator'), ('MGT14','mgt-14-due-date-calculator'), ('AOC-4 fee','roc-annual-filing-fee-calculator'),
                       ('section 96','agm-due-date-calculator'), ('SS2','meeting-notice-calculator'),
                       ('simple majority','resolution-voting-calculator')]:
        query.fill(term)
        expect(visible,term).to_have_count(1)
        assert visible.get_attribute('href') == (ROOT/slug/'index.html').as_uri()
    query.fill('not-a-tool')
    expect(panel.locator('.menu-empty')).to_be_visible()
    query.press('Enter')
    expect(panel).to_be_visible()
    query.fill('split')
    query.press('ArrowDown')
    expect(visible).to_be_focused()
    page.keyboard.press('Enter')
    expect(page).to_have_url((ROOT/'split-pdf/index.html').as_uri())
    page.click('.nav-find')
    query.fill('annexure')
    query.press('Enter')
    expect(page).to_have_url((ROOT/'pdf-bundle-builder/index.html').as_uri())
    page.click('#theme')
    toggle.click()
    for w in (320,375,390,520,740,741,900,1080,1081,1250,1251,1440):
        width(w)
    page.mouse.click(5, 200)
    expect(panel).to_be_hidden()
    width(375)
    toggle.click()
    panel.locator('button[aria-controls=nav-organise]').click()
    expect(visible).to_have_count(10)
    expect(panel.locator('#nav-organise a[href*=unlock-pdf]')).to_be_visible()
    panel.locator('button[aria-controls=nav-tax]').click()
    expect(visible).to_have_count(12)
    expect(panel.locator('#nav-tax a[href*=professional-tax-calculator]')).to_be_visible()
    query.fill('merge')
    expect(visible).to_have_count(1)
    query.fill('')
    expect(visible).to_have_count(12)
    expect(panel.locator('#nav-tax a[href*=professional-tax-calculator]')).to_be_visible()
    panel.locator('.panel-close').click()
    expect(panel).to_be_hidden()
    print('Search, keyboard, responsive groups, theme, screen widths and dismissal OK', flush=True)

    go('tools')
    filing_search(page.locator('#find-tool'),page.locator('.tool-grid a:visible'))
    page.fill('#find-tool','salary')
    page.press('#find-tool','Enter')
    assert page.url in [(ROOT/slug/'index.html').as_uri() for slug in ('professional-tax-calculator','salary-tds-calculator')]
    go('tools')
    page.fill('#find-tool','lut')
    page.press('#find-tool','Enter')
    expect(page).to_have_url((ROOT/'gst-refund-calculator/index.html').as_uri())
    go('tools')
    page.fill('#find-tool',' - ')
    page.press('#find-tool','Enter')
    expect(page.locator('.tool-grid a:visible')).to_have_count(74)
    for term,slug in [('pdf to text','pdf-ocr'),('remove pdf password','unlock-pdf'),('sa-530','audit-sampling'),('sundry-debtors','receivables-ageing-analysis'),
                      ('section-103','quorum-calculator'), ('aoc4 due','roc-annual-filing-due-date-calculator'),
                      ('adt1','adt-1-due-date-calculator'), ('section 117','mgt-14-due-date-calculator'), ('mgt7a fee','roc-annual-filing-fee-calculator')]:
        page.fill('#find-tool',term)
        matches=page.locator('.tool-grid a:visible')
        expect(matches).to_have_count(1)
        assert matches.get_attribute('href') == (ROOT/slug/'index.html').as_uri()
    for key in ('organise','prepare','convert','forms','images','accounts','audit','company','tax','finance'):
        page.fill('#find-tool','no such tool')
        page.click(f'footer a[href$="#{key}"]')
        expect(page.locator('#'+key)).to_be_visible()
        expect(page.locator('#find-tool')).to_have_value('')
    page.click('footer a[href="#top"]')
    expect(toggle).to_be_in_viewport()
    page.fill('#find-tool','GST')
    page.press('#find-tool','/')
    expect(panel).to_be_hidden()
    expect(page.locator('#find-tool')).to_have_value('GST/')
    page.close()
    assert not errors, errors
    print('Footer destinations, category filters and keyboard shortcut isolation OK', flush=True)


def test_touch(browser):
    # Touch screens hide the drag and paste wording but must keep formats and file limits.
    page = browser.new_context(has_touch=True, is_mobile=True, viewport={'width': 390, 'height': 800}).new_page()
    page.context.set_offline(True)
    hints = 0
    for path in sorted(ROOT.glob('*/index.html')):
        if 'id="paste-hint"' not in path.read_text(encoding='utf8'):
            continue
        page.goto(path.as_uri())
        text = page.locator('#paste-hint').inner_text().strip()
        assert text.startswith(('Up to 50 MB and 200 pages', 'PNG, JPG or WebP')), (path, text)
        assert page.locator('#paste-hint').evaluate('e=>e.offsetHeight') >= 14, path
        hints += 1
    assert hints == 24
    page.context.close()
    print('File limits stay visible on touch screens', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge')
        test(browser)
        test_touch(browser)
