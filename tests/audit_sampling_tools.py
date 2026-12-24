"""Exercise the local sampler and reopen its CSV in offline Edge."""
import csv
from pathlib import Path
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]
SEED = '000102030405060708090A0B0C0D0E0F'


def run(browser):
    page = browser.new_page(accept_downloads=True, reduced_motion='reduce')
    page.context.set_offline(True)
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith('file:') else None)
    page.goto((ROOT/'audit-sampling/index.html').as_uri())
    generate, download = page.locator('#generate'), page.locator('#download')

    def select():
        generate.click()
        expect(download).to_be_enabled()
        with page.expect_download() as pending:
            download.click()
        with pending.value.path().open(encoding='utf-8-sig', newline='') as fp:
            data = list(csv.reader(fp))
        i = data.index(['Sheet row','Item number','Draw order'])
        info = dict(data[:i-1])
        records = [list(map(int, r)) for r in data[i+1:]]
        n, k, start = (int(info[name]) for name in ['Population size','Sample size','First data row'])
        assert len(records) == len({r[0] for r in records}) == k
        assert sorted(r[2] for r in records) == list(range(1,k+1))
        assert records == sorted(records)
        assert all(row == item+start-1 and 1<=item<=n for row,item,draw in records)
        preview = page.locator('#rows tr').evaluate_all('rs=>rs.map(r=>[...r.cells].map(c=>Number(c.textContent)))')
        assert preview == records[:50]
        return info, records

    def blocked():
        expect(download).to_be_disabled()
        expect(page.locator('#report')).to_be_hidden()

    blocked()
    original = select()
    assert len(original[1])==25
    assert select()[0]['Repeat code'] != original[0]['Repeat code']
    page.click('#repeat summary')
    page.fill('#code',original[0]['Repeat code'].lower())
    blocked()
    assert select()==original
    page.fill('#first','4')
    blocked()
    expect(generate).to_be_disabled()
    expect(page.locator('#problem')).to_contain_text('different settings')
    page.fill('#code','RP1-123')
    expect(generate).to_be_disabled()
    page.fill('#code','')
    page.fill('#population','10')
    page.fill('#size','4')
    # Known answers independently computed using AES-128 in counter mode and
    # a full list with swap-and-pop instead of a sparse map.
    for method, expected in [('random',[4,2,3,7]),('systematic',[1,4,6,9])]:
        page.select_option('#method',method)
        page.fill('#code','RP1-'+method[0].upper()+'-10-4-4-'+SEED)
        info, records = select()
        assert [r[1] for r in sorted(records,key=lambda r:r[2])] == expected
        if method=='systematic':
            assert info['Starting item']=='1' and info['Interval']=='10 ÷ 4'
    page.fill('#code','')
    for field, values in [('first',['0','1048568','-1']),('size',['11','0','4.0','1e1','10001']),
                          ('population',['','0','3','1,2','1048577','4+5'])]:
        old = page.input_value('#'+field)
        for invalid in values:
            page.fill('#'+field,invalid)
            expect(generate).to_be_disabled()
            blocked()
        page.fill('#'+field,old)
    page.fill('#first','1048576')
    page.fill('#population','1')
    page.fill('#size','1')
    assert select()[1] == [[1048576,1,1]]
    page.fill('#first','1')
    page.fill('#population','1048576')
    page.fill('#size','10000')
    for method in ('systematic','random'):
        page.select_option('#method',method)
        info,records = select()
        assert len(records)==10000
        page.click('#next')
        expect(page.locator('#rows tr').first.locator('td').first).to_have_text(str(records[50][0]))
        page.click('#prev')
        expect(page.locator('#prev')).to_be_disabled()
        for width in (320,375,480,768,851,1024,1280):
            page.set_viewport_size({'width':width,'height':720})
            assert page.evaluate('document.documentElement.scrollWidth<=innerWidth'),width
    page.click('#clear')
    blocked()
    page.click('#example')
    expect(generate).to_be_enabled()
    blocked()
    # Enumerate every possible offset for small populations. Force an
    # out-of-range word first to exercise the rejection branch.
    count = page.evaluate("""async seed=>{
        const original = crypto.subtle.encrypt;
        let w, tests=0;
        crypto.subtle.encrypt = async ()=>{
          const buf=new ArrayBuffer(16), view=new DataView(buf);
          view.setUint32(0,0xffffffff);
          view.setUint32(4,w);
          return buf;
        };
        try {
          for (const n of [3,5,7,10,13,25]) for (let k=1;k<=n;k++) {
            const hits = Array(n).fill(0);
            for (w=0;w<n;w++) {
              const p=AuditSampling.plan({population:String(n),size:String(k),method:'systematic',
                first:'1',code:'RP1-S-'+n+'-'+k+'-1-'+seed});
              const {selected}=await AuditSampling.draw(p);
              if (new Set(selected.map(r=>r[0])).size!==k) throw Error('duplicate item');
              for(const [item] of selected) hits[item-1]++;
              tests++;
            }
            if(hits.some(h=>h!==k)) throw Error('unequal selection counts');
          }
        } finally { crypto.subtle.encrypt=original; }
        return tests;
    }""", SEED)
    assert count == 977
    # Discard a draw completed after the user edited the plan.
    page.evaluate("""() => {
        const encrypt = crypto.subtle.encrypt.bind(crypto.subtle);
        crypto.subtle.encrypt=(...args)=>new Promise(resolve=>{
            window.finishDraw=async()=>resolve(await encrypt(...args));
        });
    }""")
    generate.click()
    page.wait_for_function('!!window.finishDraw')
    page.fill('#size','3')
    page.evaluate('window.finishDraw()')
    expect(generate).to_be_enabled()
    blocked()
    assert page.evaluate('localStorage.length===0 && sessionStorage.length===0')
    assert not errors, errors
    print('Audit selection, replay, CSV, limits, 977 systematic draws and responsive layouts passed.')


if __name__ == '__main__':
    with sync_playwright() as pw:
        run(pw.chromium.launch(channel='msedge'))
