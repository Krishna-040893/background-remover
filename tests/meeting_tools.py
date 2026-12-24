"""Exercise meeting and ROC filing tools and read the actual CSVs offline."""
import csv
from io import StringIO
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT=Path(__file__).resolve().parents[1]


def run(browser, zone):
    page=browser.new_page(timezone_id=zone, locale='en-US', reduced_motion='reduce')
    page.context.set_offline(True)
    page.set_default_timeout(6000)
    errors=[]
    page.on('pageerror',lambda e:errors.append(str(e)))
    page.on('request',lambda r:errors.append(r.url) if not r.url.startswith(('file:','blob:')) else None)

    def layout():
        for width in (320,375,480,768,851,1024,1280):
            page.set_viewport_size({'width':width,'height':760})
            assert page.evaluate("""document.documentElement.scrollWidth<=innerWidth &&
                [...document.querySelectorAll('#inputs,.entry,.summary,#breakdown')].every(
                x=>x.scrollWidth<=x.clientWidth+1)"""),(page.url,width)
            if page.locator('#second-metric').count():
                assert page.evaluate("""() => {
                    const size=id=>getComputedStyle(document.getElementById(id)).fontSize;
                    return size('metric')===size('second-metric') && size('value')===size('second-value');
                }"""),width
            if page.locator('#period').count():
                assert page.evaluate("""() => {
                    const rect=s=>document.querySelector(s).getBoundingClientRect();
                    const top=rect('#period').top;
                    return top>=rect('#period-field span').bottom+5 &&
                        (innerWidth<480 || Math.abs(top-rect('#meeting').top)<=1);
                }"""),width

    def blocked():
        expect(page.locator('#download')).to_be_disabled()
        expect(page.locator('#problem')).to_be_visible()
        expect(page.locator('#value')).to_have_text('—')
        expect(page.locator('#verdict')).to_be_empty()
        expect(page.locator('#breakdown dd')).to_have_count(0)
        if page.locator('#second-value').count():
            expect(page.locator('#second-value')).to_have_text('—')

    def load(slug):
        page.goto((ROOT/slug/'index.html').as_uri())
        expect(page.locator('#download')).to_be_enabled()
        layout()
        page.click('#theme')
        layout()
        page.click('#clear')
        blocked()
        page.click('#example')
        expect(page.locator('#download')).to_be_enabled()

    def download():
        with page.expect_download() as saved:
            page.click('#download')
        assert saved.value.suggested_filename==page.get_attribute('body','data-tool')+'-check.csv'
        data=saved.value.path().read_bytes()
        assert data.startswith(b'\xef\xbb\xbf')
        rows=list(csv.reader(StringIO(data.decode('utf-8-sig'))))
        result=dict(rows)
        assert len(rows)==len(result)
        assert result['Check']==page.inner_text('#verdict')
        assert result['Rule']==page.inner_text('#explanation')
        assert result['Scope'] and result['RemovePaper']==page.text_content('h1')
        return result

    def optional_date(selector,label):
        # These edits can change badInput without triggering input or change.
        field=page.locator(selector)
        def reload_example():
            page.reload()
            if page.locator('#held').count():
                page.fill('#held','2026-09-01')
            if page.locator('#ballot').count():
                page.fill('#resolution','2026-09-01')
        def start():
            reload_example()
            field.fill('')
            field.focus()
        for keys in ('09','02302026'):
            start()
            page.keyboard.type(keys)
            assert field.evaluate('e=>e.validity.badInput && !e.value')
            blocked()
            page.click('h1')
            blocked()
        start()
        page.keyboard.type('09')
        blocked()
        page.keyboard.type('102026')
        assert download()[label]=='2026-09-10'
        reload_example()
        field.fill('2026-09-10')
        page.click('h1')
        field.focus()
        page.keyboard.press('Backspace')
        blocked()
        for key in ['ArrowRight','Backspace','ArrowRight','Backspace']:
            page.keyboard.press(key)
        assert field.evaluate('e=>!e.value && !e.validity.badInput')
        expect(page.locator('#download')).to_be_enabled()
        assert label not in download()

        # Suppress keyup to isolate the blur fallback and the final click guard.
        for action in ('blur','click'):
            start()
            field.evaluate("""el=>el.addEventListener('keyup', e=>e.stopPropagation())""")
            page.keyboard.type('09')
            assert field.evaluate('e=>e.validity.badInput')
            assert page.is_enabled('#download')
            if action=='blur':
                field.blur()
            else:
                downloads=[]
                def unexpected(file):
                    downloads.append(file)
                page.on('download',unexpected)
                page.eval_on_selector('#download','button=>button.click()')
            blocked()
            if action=='click':
                page.remove_listener('download',unexpected)
                assert not downloads
        reload_example()
        # A valid edit with no input event must also reach the download.
        field.evaluate("e=>e.value='2026-09-11'")
        assert download()[label]=='2026-09-11'
        page.click('#example')

    def partial_required(selector, label):
        page.reload()
        page.fill(selector,'')
        page.focus(selector)
        page.keyboard.press('ArrowUp')
        page.keyboard.press('Tab')
        blocked()
        expect(page.locator('#problem')).to_have_text('Complete the '+label+'.')
        if selector=='#previous':
            page.select_option('#cycle','first')
            assert 'Previous AGM' not in download()
            page.select_option('#cycle','later')
            blocked()
        page.click('#example')

    load('roc-annual-filing-fee-calculator')
    partial_required('#agmDue','applicable AGM deadline')
    partial_required('#filed','filing date')
    expect(page.locator('#value')).to_have_text('₹400')
    report=download()
    assert report['Normal fee (INR)']=='400' and report['Additional fee (INR)']=='0'
    assert report['Days past due']=='47' and 'waived' in report['Check']
    page.select_option('#basis','standard')
    expect(page.locator('#value')).to_have_text('₹5,100')
    report=download()
    assert report['Estimated fee (INR)']=='5100' and 'Relief through' not in report
    page.fill('#held','2026-11-15')
    for form,basis,filing,due,days,amount in [
        ('AOC-4','standard','2026-12-14','2026-10-30',45,4900),
        ('AOC-4','fy26','2027-01-01','2026-10-30',63,6700),
        ('MGT-7','fy26','2027-02-01','2026-11-29',64,6800),
        ('MGT-7A','fy26','2027-02-01','2026-11-29',64,6800),
        ('MGT-7A','fy26','2027-01-31','2026-11-29',63,400)]:
        page.select_option('#basis',basis)
        page.select_option('#documentType',form)
        page.fill('#filed',filing)
        report=download()
        assert report['AGM deadline']==report['Fee reference date']=='2026-09-30'
        assert report['AGM held']=='2026-11-15' and report['Standard due date']==due
        assert int(report['Days past due'])==days and int(report['Estimated fee (INR)'])==amount
        expect(page.locator('#value')).to_have_text(f'₹{amount:,}')
        assert 'Late AGM' in report['Check']
    page.fill('#filed','2026-11-14')
    blocked()
    page.fill('#filed','2027-01-01')
    page.select_option('#documentType','AOC-4')
    page.fill('#agmDue','2026-11-30')
    report=download()
    assert report['Fee reference date']=='2026-11-15' and report['Estimated fee (INR)']=='2100'
    page.fill('#agmDue','2026-12-31')
    page.fill('#held','2026-12-15')
    page.fill('#filed','2027-01-14')
    report=download()
    assert 'Relief through' not in report and report['Estimated fee (INR)']=='400'
    assert 'does not extend' in report['Rule']
    page.fill('#filed','2027-01-15')
    assert download()['Estimated fee (INR)']=='500'
    page.fill('#agmDue','')
    blocked()
    page.click('#example')
    assert download()['AGM deadline']=='2026-09-30'
    page.select_option('#basis','fy26')
    for form,cutoff,after,extra in [('AOC-4','2026-12-31','2027-01-01',6300),
                                    ('MGT-7','2027-01-31','2027-02-01',6400),
                                    ('MGT-7A','2027-01-31','2027-02-01',6400)]:
        page.select_option('#documentType',form)
        page.fill('#filed',cutoff)
        report=download()
        assert report['Relief through']==cutoff and report['Estimated fee (INR)']=='400'
        page.fill('#filed',after)
        report=download()
        assert report['Form']==form and int(report['Estimated fee (INR)'])==extra+400
    for band,amount in [('none',200),('under1',200),('1to5',300),('5to25',400),('25to100',500),('100plus',600)]:
        page.select_option('#band',band)
        assert int(download()['Normal fee (INR)'])==amount
    layout()
    page.fill('#held','2025-09-30')
    blocked()
    expect(page.locator('#problem')).to_contain_text('Standard rates only')
    page.fill('#agmDue','2025-09-30')
    page.select_option('#basis','standard')
    expect(page.locator('#download')).to_be_enabled()
    page.fill('#filed','2025-09-29')
    blocked()
    page.click('#example')
    assert download()['Estimated fee (INR)']=='400'

    load('adt-1-due-date-calculator')
    partial_required('#held','appointment AGM date')
    optional_date('#filed','Filing date')
    report=download()
    assert report['ADT-1 filing target']=='2026-10-14' and report['15 days after AGM']=='2026-10-15'
    page.fill('#filed','2026-10-15')
    assert '1 day past' in download()['Check']
    page.fill('#filed','2026-09-29')
    blocked()
    page.fill('#filed','')
    page.fill('#held','2024-02-15')
    assert download()['ADT-1 filing target']=='2024-02-29'

    load('mgt-14-due-date-calculator')
    for selector,label in [('#resolution','resolution date'),('#agreement','agreement date'),
                           ('#ballot','postal ballot resolution date')]:
        page.click('#clear')
        page.focus(selector)
        page.keyboard.type('09')
        blocked()
        expect(page.locator('#problem')).to_have_text('Complete the '+label+'. Enter at least one complete event date.')
        other='#agreement' if selector=='#resolution' else '#resolution'
        page.fill(other,'2026-09-30')
        blocked()
        expect(page.locator('#problem')).to_have_text('Complete the '+label+' or clear this field.')
        page.fill(selector,'')
        assert download()['MGT-14 due date']=='2026-10-30'
    page.click('#example')
    optional_date('#filed','Filing date')
    assert download()['MGT-14 due date']=='2026-10-30'
    page.fill('#agreement','2026-10-04')
    page.fill('#ballot','2026-09-15')
    report=download()
    assert report['Earliest event']=='2026-09-15' and 'separate filings' in report['Check']
    assert report['Resolution passed']=='2026-09-30' and report['Postal ballot passed']=='2026-09-15'
    assert report['Agreement made']=='2026-10-04'
    page.select_option('#regime','ifsc')
    report=download()
    assert report['MGT-14 due date']=='2026-11-14' and report['Period (days)']=='60'
    layout()
    page.fill('#filed','2026-10-03')
    blocked()
    page.fill('#filed','')
    page.fill('#agreement','2026-12-01')
    assert 'separate filings' in download()['Check']
    page.fill('#resolution','')
    page.fill('#ballot','')
    assert download()['Earliest event']=='2026-12-01'
    page.fill('#agreement','')
    blocked()
    page.click('#example')
    assert download()['Period (days)']=='30'

    load('roc-annual-filing-due-date-calculator')
    expect(page.locator('.calc-note')).to_contain_text('Producer Companies')
    assert 'Producer Companies' in download()['Scope']
    partial_required('#held','actual AGM date')
    optional_date('#accounts','AOC-4 filing')
    optional_date('#annual','MGT-7 / 7A filing')
    expect(page.locator('#value')).to_have_text('30 Oct 2026')
    expect(page.locator('#second-value')).to_have_text('29 Nov 2026')
    report=download()
    assert report['AOC-4 due date']=='2026-10-30' and report['MGT-7 or MGT-7A due date']=='2026-11-29'
    assert 'AOC-4 timing' not in report and 'MGT-7 / 7A timing' not in report
    page.fill('#accounts','2026-10-28')
    page.fill('#annual','2026-11-30')
    layout()
    report=download()
    assert report['AOC-4 timing']=='2 days early' and report['MGT-7 / 7A timing']=='1 day late'
    assert 'past' in report['Check']
    page.fill('#held','2026-10-29')
    blocked()
    page.fill('#held','2023-12-31')
    page.fill('#annual','2024-02-29')
    page.fill('#accounts','')
    report=download()
    assert report['MGT-7 / 7A timing']=='On deadline' and 'AOC-4 filing' not in report
    page.fill('#annual','2023-12-30')
    blocked()
    page.click('#example')
    assert download()['AGM held']=='2026-09-30'

    load('agm-due-date-calculator')
    partial_required('#previous','previous AGM date')
    optional_date('#proposed','Proposed AGM')
    expect(page.locator('#value')).to_have_text('15 Sept 2026')
    report=download()
    assert report['Standard AGM deadline']=='2026-09-15' and report['Check']=='15 days past the deadline'
    page.fill('#previous','2024-04-23')
    blocked()
    page.select_option('#cycle','first')
    expect(page.locator('#previous')).to_be_hidden()
    assert page.locator('#year-field').evaluate("e=>e.classList.contains('wide')")
    report=download()
    assert report['Standard AGM deadline']=='2026-12-31' and 'Previous AGM' not in report
    page.select_option('#cycle','later')
    blocked()
    page.fill('#previous','2025-01-31')
    assert 'Check the cycle' in download()['Check']
    page.fill('#previous','2025-07-31')
    assert download()['Check']=='Proposed AGM falls on the deadline.'
    page.fill('#proposed','2026-03-31')
    blocked()
    page.fill('#proposed','')
    assert 'Proposed AGM' not in download()
    page.fill('#year','2026.0')
    blocked()

    load('meeting-notice-calculator')
    partial_required('#meeting','meeting date')
    optional_date('#sent','Dispatch date')
    report=download()
    assert report['Last dispatch date']=='2026-09-08' and report['Intervening days']=='21'
    page.select_option('#delivery','post')
    report=download()
    assert report['Check']=='2 days short of the required notice' and report['Last dispatch date']=='2026-09-06'
    assert report['Earliest meeting']=='2026-10-02'
    page.fill('#sent','2026-09-30')
    blocked()
    page.fill('#sent','')
    page.fill('#meeting','2024-03-24')
    assert download()['Last dispatch date']=='2024-02-29'
    page.fill('#period','14')
    blocked()
    expect(page.locator('#problem')).to_contain_text('Section 8')
    page.fill('#period','30')
    assert download()['Last dispatch date']=='2024-02-20'

    load('resolution-voting-calculator')
    page.locator('#download').scroll_into_view_if_needed()
    box=page.locator('#download').bounding_box()
    page.mouse.move(box['x']+30,box['y']+box['height']-1)
    expect(page.locator('#download')).to_have_css('transform','none')
    report=download()
    assert report['Minimum votes in favour']=='75' and report['Check']=='1 vote short at this total'
    assert report['New votes needed if opposition stays fixed']=='4'
    assert report['Abstentions excluded']=='10' and report['Valid votes cast']=='100'
    page.select_option('#resolution','ordinary')
    assert download()['Minimum votes in favour']=='51'
    page.fill('#against','74')
    assert download()['Shortfall at fixed total']=='1'
    page.fill('#against','0')
    page.fill('#favour','0')
    blocked()
    page.fill('#favour','1,2')
    blocked()
    page.fill('#favour','9,99,99,99,99,999')
    page.fill('#against','999999999999')
    page.select_option('#resolution','special')
    layout()
    assert download()['Minimum votes in favour']=='1499999999999'
    page.fill('#abstain','-1')
    blocked()
    page.click('#example')
    assert download()['Shortfall at fixed total']=='1'
    page.goto((ROOT/'tds-calculator/index.html').as_uri())
    expect(page.locator('small#period')).to_have_css('margin-top','-7px')
    assert page.evaluate("!localStorage.length && sessionStorage.length===1 && !!sessionStorage.getItem('rp-theme')")
    assert not errors,errors
    page.close()
    print(zone,'ROC, AGM, notice and voting forms, CSV, layout and isolation passed.',flush=True)


if __name__=='__main__':
    with sync_playwright() as pw:
        browser=pw.chromium.launch(channel='msedge')
        for timezone in ('Asia/Kolkata','America/Los_Angeles'):
            run(browser,timezone)
        browser.close()
