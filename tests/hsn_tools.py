"""Exercise the offline GST directory, with no external requests."""
from pathlib import Path
import re

from playwright.sync_api import expect, sync_playwright

ROOT = Path(__file__).resolve().parents[1]
URL = (ROOT/'hsn-sac-search/index.html').as_uri()


def test(browser):
    page = browser.new_page(reduced_motion='reduce')
    page.context.set_offline(True)
    errors = []
    page.on('pageerror', lambda error: errors.append(str(error)))
    page.on('request', lambda req: errors.append(req.url) if not req.url.startswith('file:') else None)
    page.goto(URL)
    field, kind = page.locator('#lookup'), page.locator('#kind')
    codes = page.locator('#matches-list strong')
    expect(page.locator('#count')).to_have_text('1–12 of 22,609 codes')
    assert page.evaluate("""() => Object.values(window.gstDirectory).every(rows =>
        rows.every(([code, label], i) => /^(?:[0-9]{2}){1,4}$/.test(code) && label.trim() &&
          (!i || code > rows[i-1][0])))""")
    for width in (320,390,740,768,1280):
        page.set_viewport_size({'width':width, 'height':850})
        page.evaluate('document.fonts.ready')
        for query in ('', 'coffee', '998222', '099999999'):
            field.fill(query)
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (width,query)
    expect(page.locator('#empty')).to_be_visible()
    expect(page.locator('#next')).to_be_hidden()
    # Every entry missing its intermediate headings must retain the exact
    # source description without inheriting an unrelated two-digit chapter.
    hsn = dict(page.evaluate('window.gstDirectory.HSN'))
    missing = [code for code in hsn if len(code) > 4 and code[:4] not in hsn
               and (len(code) == 6 or code[:6] not in hsn)]
    assert {'909301','802901','75122099'} <= set(missing)
    for code in missing:
        label = hsn[code]
        field.fill(code)
        expect(codes.first).to_have_text(code)
        description = page.locator('#matches-list li').first.locator('div').nth(1)
        assert description.evaluate('el => el.firstChild.textContent') == label, code
        expect(description.locator('small')).to_have_text([
            'Parent headings unavailable in the source workbook. Verify this entry on the GST portal.'])
        # Check the index too. A chapter-only word must not find this row.
        chapter_words = re.findall(r'[a-z]{4,}', hsn.get(code[:2], '').lower())
        extra = next((word for word in chapter_words if word not in label.lower()), None)
        if extra:
            field.fill(f'{code} {extra}')
            assert code not in codes.all_text_contents(), (code,extra)
    for query in ('cumin optical','silk guts','live trees scampi','betel nuts tin'):
        field.fill(query)
        expect(codes).to_have_count(0)
    print(f'Checked source descriptions and missing-heading notices for {len(missing)} entries.')
    field.fill('tea')
    expect(codes.first).to_have_text('0902')
    first_page = set(codes.all_text_contents())
    assert {'09021010','09023010'} <= first_page, first_page
    assert not first_page & {'37061063','37069063','440342','440723'}
    for query,code in [('car','8703'),('3 phase','85015110'),('85% cotton','520411'),
                       ('cotton 85%','520411'),('coffee grade','09011111')]:
        field.fill(query)
        assert code in codes.all_text_contents(), query
    for query,code in [('1-methyl','29021920'),('60% fe','26011111'),('2-d','85238060'),
                       ('auditing 998221','998221'),('bookkeeping 998222','998222'),
                       ('0901 coffee','0901'),('coffee 09 01','0901'),('coffee 0901','0901'),
                       ('steel 7208','7208'),('7208 steel','7208'),('09.02','0902')]:
        field.fill(query)
        expect(codes.first).to_have_text(code)
    field.fill('60% fe')
    assert all(code.startswith('2601') for code in codes.all_text_contents())
    field.fill('tea 09')
    assert '0902' in codes.all_text_contents()
    for word,code in [('audit','998221'),('bookkeep','998222'),('roast','0901')]:
        for query in (f'{word} {code}', f'{code} {word}'):
            field.fill(query)
            expect(codes.first).to_have_text(code)
    field.fill('roast 09 01')
    expect(codes.first).to_have_text('0901')
    field.fill('transport 996')
    expect(codes.first).to_have_text('9964')  # Whole word ahead of "transportation" in 996336.
    for word,prefix,code in [('plat','75','7506'),('nick','75','75'),('60% fe','2601','26011111'),
                             ('85% cotton','5204','520411'),('85 per cent cotton','52 04','520411')]:
        for query in (f'{word} {prefix}',f'{prefix} {word}'):
            field.fill(query)
            expect(codes.first).to_have_text(code)
    field.fill('1 2 oil')
    assert '9801' in codes.all_text_contents() and '12' not in codes.all_text_contents()
    for query in ('100% cotton','100 per cent cotton','100 percent cotton'):
        field.fill(query)
        expect(page.locator('#empty')).to_contain_text('percentage')
    for query in ('101','1012100'):
        field.fill(query)
        expect(page.locator('#empty')).to_contain_text('leading zero')
        expect(page.locator('#empty')).to_contain_text('0'+query)
        expect(field).to_have_value(query)
    kind.select_option('SAC')
    expect(page.locator('#empty')).not_to_contain_text('leading zero')
    kind.select_option('')
    field.fill('accounting')
    assert '998222' in codes.all_text_contents()
    field.fill('HSN 09 01')
    expect(codes.first).to_have_text('0901')
    assert all(code.startswith('0901') for code in codes.all_text_contents())
    page.click('#next')
    expect(codes.first).not_to_have_text('0901')
    page.click('#prev')
    expect(codes.first).to_have_text('0901')
    field.fill('09011111')
    expect(codes).to_have_count(1)
    expect(page.locator('#matches-list')).to_contain_text('COFFEE')
    field.fill('coffee grade')
    assert '09011111' in codes.all_text_contents()
    kind.select_option('SAC')
    expect(page.locator('#empty')).to_be_visible()
    field.fill('BookKEEPING accounting')
    expect(codes.first).to_have_text('998222')
    kind.select_option('HSN')
    field.fill('998222')
    expect(codes).to_have_count(0)
    page.click('#reset')
    expect(kind).to_have_value('')
    expect(field).to_be_focused()
    page.get_by_role('button', name='998221', exact=True).click()
    expect(codes).to_have_text('998221')
    expect(page.locator('#matches-list')).to_contain_text('Financial auditing services')
    page.evaluate("""() => Object.defineProperty(navigator, 'clipboard', {
        configurable: true, value:{writeText:async code => {window.copied = code;}}
    })""")
    field.fill('09011111')
    page.get_by_role('button', name='Copy HSN 09011111').click()
    assert page.evaluate('window.copied') == '09011111'
    page.evaluate("delete navigator.clipboard; Object.defineProperty(navigator,'clipboard',{value:null})")
    field.fill('SAC 998222')
    page.get_by_role('button', name='Copy SAC 998222').click()
    assert page.evaluate('getSelection().toString()') == '998222'
    field.fill('0901')
    buttons = page.locator('#matches-list button')
    buttons.first.click()
    buttons.nth(1).click()
    expect(buttons.first).to_have_text('Copy')
    expect(buttons.nth(1)).to_have_text('Selected')
    assert page.evaluate('getSelection().toString()') == codes.nth(1).inner_text()
    assert page.url == URL and not errors, errors
    page.route('**/assets/hsn-sac.js', lambda route: route.abort())
    page.reload()
    expect(page.locator('#load-error')).to_be_visible()
    expect(field).to_be_hidden()
    assert not errors, errors
    print('Offline directory, search, filters, pagination, mobile layout, copy paths and missing asset passed.')


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
