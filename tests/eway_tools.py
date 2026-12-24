"""Check EWB date boundaries, keyboard edits, layouts and real CSVs offline."""
import csv
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def run(browser, zone):
    page = browser.new_page(timezone_id=zone, locale='en-US', reduced_motion='reduce')
    page.context.set_offline(True)
    errors = []
    page.on('pageerror', lambda err: errors.append(str(err)))
    page.on('request', lambda req: errors.append(req.url)
            if not req.url.startswith(('file:', 'blob:')) else None)
    page.goto((ROOT / 'e-way-bill-validity-calculator/index.html').as_uri())
    button = page.locator('#download')

    def blocked():
        expect(button).to_be_disabled()
        expect(page.locator('#value')).to_have_text('—')
        expect(page.locator('#problem')).to_be_visible()
        for selector in ('#verdict', '#explanation', '#breakdown'):
            expect(page.locator(selector)).to_be_empty()

    def download(expiry, days):
        with page.expect_download() as saved:
            button.click()
        assert saved.value.suggested_filename == 'e-way-bill-validity.csv'
        with saved.value.path().open(encoding='utf-8-sig', newline='') as stream:
            rows = list(csv.reader(stream))
        data = dict(rows)
        assert len(rows) == len(data)
        assert data['Arrival check'] == page.inner_text('#verdict')
        assert data['Rule'] == page.inner_text('#explanation')
        assert data['Valid through (end of day IST)'] == expiry
        assert data['Validity days'] == str(days)
        assert 'Extensions' in data['Scope']
        return data

    expect(page.locator('.references')).to_contain_text('Notification 31/2019')
    expect(page.locator('#value')).to_have_text('19 Dec 2026')
    assert download('2026-12-19', 3)['Planned arrival (IST)'] == '2026-12-18'
    page.fill('#generated', '2028-02-28')
    blocked()
    page.fill('#arrival', '2028-03-01')
    for kind, step in [('regular',200), ('odc',20), ('ship',20)]:
        page.select_option('#cargo', kind)
        page.fill('#distance', str(step))
        report = download('2028-02-29', 1)
        assert '1 day after' in report['Arrival check']
        assert report['Kilometres per day'] == str(step)
        expect(page.locator('#verdict.mismatch')).to_be_visible()
        page.fill('#distance', str(step+1))
        assert 'last valid day' in download('2028-03-01', 2)['Arrival check']
        expect(page.locator('#verdict.mismatch')).to_have_count(0)
    for theme in range(2):
        page.click('#theme')
        for width in (320, 375, 480, 768, 851, 1024, 1280):
            page.set_viewport_size({'width':width, 'height':800})
            assert page.evaluate("""document.documentElement.scrollWidth <= innerWidth &&
                [...document.querySelectorAll('#inputs,.entry,.summary,#breakdown')].every(
                el => el.scrollWidth <= el.clientWidth+1)"""), (zone, width)
    for bad in ('', '201.5', '1,00', '0', '-20', '1e2'):
        page.fill('#distance', bad)
        blocked()
    page.click('#example')
    page.fill('#arrival', '')
    assert 'Planned arrival (IST)' not in download('2026-12-19', 3)
    page.focus('#arrival')
    page.keyboard.type('12')
    blocked()
    expect(page.locator('#problem')).to_have_text('Complete the planned arrival date or clear it.')
    page.click('h1')
    blocked()
    page.click('#example')
    page.focus('#generated')
    page.keyboard.press('Backspace')
    blocked()
    expect(page.locator('#problem')).to_have_text('Complete the generation date.')
    page.keyboard.press('Tab')
    blocked()
    page.click('#clear')
    blocked()
    page.click('#example')
    download('2026-12-19', 3)
    assert not errors, errors
    assert page.evaluate('localStorage.length === 0')
    page.close()
    print(zone, 'E-way bill CSVs, validation and layouts passed.')


if __name__ == '__main__':
    with sync_playwright() as pw:
        browser = pw.chromium.launch(channel='msedge')
        for zone in ('Asia/Kolkata', 'America/Los_Angeles', 'Pacific/Kiritimati'):
            run(browser, zone)
        browser.close()
