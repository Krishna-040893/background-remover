"""Run the calculator offline in Edge and reopen actual quorum CSV downloads."""
import csv
from io import StringIO
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]


def run(browser):
    page=browser.new_page(reduced_motion='reduce')
    page.context.set_offline(True)
    page.set_default_timeout(7000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda r:errors.append(r.url) if not r.url.startswith(('file:','blob:')) else None)
    page.goto((ROOT/'quorum-calculator/index.html').as_uri())

    def download():
        with page.expect_download() as export:
            page.click('#download')
        assert export.value.suggested_filename=='meeting-quorum.csv'
        data=export.value.path().read_bytes()
        assert data.startswith(b'\xef\xbb\xbf')
        result=dict(csv.reader(StringIO(data.decode('utf-8-sig'))))
        assert result['Attendance check']==page.inner_text('#verdict')
        assert result['Companies Act, 2013']==page.inner_text('#explanation')
        return result

    def blocked():
        expect(page.locator('#problem')).to_be_visible()
        expect(page.locator('#download')).to_be_disabled()
        expect(page.locator('#value')).to_have_text('—')
        expect(page.locator('#breakdown dd')).to_have_count(0)
        expect(page.locator('#attendance')).to_be_hidden()

    def layout():
        for w in (320,375,480,768,851,1024,1280):
            page.set_viewport_size({'width':w,'height':750})
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),w
            assert page.evaluate("""() => [...document.querySelectorAll('#inputs,.summary,.entry')]
                .every(el=>el.scrollWidth<=el.clientWidth+1)"""),w

    expect(page.locator('#value')).to_have_text('3 directors')
    layout()
    report=download()
    assert report['Shortfall']=='1' and report['Directors in office']=='8'
    page.fill('#present','')
    assert download()['Shortfall']=='Not assessed'
    page.fill('#present','0')
    assert download()['Shortfall']=='3'
    page.fill('#articles','4')
    page.fill('#present','4')
    assert download()['Minimum attendance']=='4'
    expect(page.locator('#explanation')).to_contain_text('higher minimum of 4')
    page.fill('#vacant','11')
    blocked()
    expect(page.locator('#problem')).to_contain_text('Vacant seats cannot exceed board seats')
    page.fill('#vacant','9')
    blocked()
    page.fill('#vacant','2')
    page.fill('#present','9')
    blocked()
    page.fill('#present','3')
    page.fill('#articles','2')
    blocked()
    page.fill('#articles','9')
    expect(page.locator('#verdict')).to_contain_text('exceeds')
    expect(page.locator('#attendance')).to_be_hidden()
    assert download()['Shortfall']=='Not achievable'
    page.click('#example')
    page.select_option('#meeting','public')
    expect(page.locator('#vacant')).to_be_hidden()
    expect(page.locator('#present-help')).to_contain_text('authorised corporate representatives')
    expect(page.locator('#scope')).to_contain_text('two individuals')
    page.fill('#present','4')
    page.fill('#total','4')
    expect(page.locator('#attendance')).to_be_hidden()
    expect(page.locator('#verdict')).to_have_class('mismatch')
    report=download()
    assert report['Shortfall']=='Not achievable' and 'remote attendance' in report['Scope']
    page.fill('#total','1000')
    expect(page.locator('#attendance')).to_be_visible()
    assert download()['Shortfall']=='1'
    page.fill('#present','5')
    expect(page.locator('#verdict')).not_to_have_class('mismatch')
    for members,required in [('1000',5),('1,001',15),('5,000',15),('5001',30)]:
        page.fill('#total',members)
        report=download()
        assert report['Minimum attendance']==str(required)
        assert report['Shortfall']==str(required-5)
        assert 'Board seats' not in report and 'Vacant seats' not in report
    page.fill('#total','99,99,99,999')
    page.fill('#articles','999999999')
    assert page.evaluate('!localStorage.length && !sessionStorage.length')
    page.click('#theme')
    layout()
    page.select_option('#meeting','private')
    assert download()['Minimum attendance']=='2'
    page.fill('#articles','3')
    assert download()['Shortfall']=='1'
    page.select_option('#meeting','board')
    expect(page.locator('#value')).to_have_text('3 directors')
    page.select_option('#meeting','private')
    assert download()['Minimum attendance']=='3'
    page.click('#clear')
    blocked()
    expect(page.locator('#total')).to_be_focused()
    page.click('#example')
    expect(page.locator('#download')).to_be_enabled()
    assert page.evaluate("""!localStorage.length && sessionStorage.length===1 &&
        sessionStorage.getItem('rp-theme')===document.documentElement.dataset.theme""")
    assert not errors,errors
    page.close()
    print('Board, AGM/EGM, shortfalls, planning, validation, CSV, themes and responsive layouts passed.')


if __name__=='__main__':
    with sync_playwright() as pw:
        run(pw.chromium.launch(channel='msedge'))
