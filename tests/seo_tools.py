"""Check the static site as delivered, without client-side JavaScript or a network."""
import json
from pathlib import Path
from struct import unpack
from urllib.parse import urljoin
from xml.etree import ElementTree

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[1]
BASE = 'https://removepaper.com/'
DIRECTORY = BASE+'tools/'
ORIGINAL = {BASE+'signature-resizer/', BASE+'stamp-background-remover/'}


def test(browser):
    sitemap = ElementTree.parse(ROOT/'sitemap.xml').findall('.//{*}loc')
    urls = {entry.text for entry in sitemap}
    assert len(urls) == len(sitemap) and BASE in urls
    assert 'Sitemap: '+BASE+'sitemap.xml' in (ROOT/'robots.txt').read_text()
    paths = {BASE+p.parent.relative_to(ROOT).as_posix()+'/':p for p in ROOT.glob('*/index.html')}
    paths[BASE] = ROOT/'index.html'
    assert urls == set(paths) - {BASE+'design-system/'}
    page = browser.new_page(java_script_enabled=False, reduced_motion='reduce')
    page.context.set_offline(True)
    page.set_default_timeout(2500)
    requests = []
    page.on('request', lambda req: requests.append(req.url))
    page.goto(paths[DIRECTORY].as_uri())
    cards = page.locator('.tool-grid a').evaluate_all("""links => links.map(a =>
        [a.getAttribute('href'), a.querySelector('strong').textContent])""")
    tools = {urljoin(DIRECTORY, href):label for href,label in cards}
    assert len(tools) == len(cards) == 74 and ORIGINAL <= tools.keys() <= urls
    updated = (set(tools) - ORIGINAL) | {DIRECTORY}
    titles, descriptions, questions = set(), set(), set()
    for url, path in paths.items():
        page.goto(path.as_uri())
        robots = page.locator('meta[name=robots]').get_attribute('content') if page.locator('meta[name=robots]').count() else ''
        assert ('noindex' in robots) == (url not in urls), url
        if url not in urls:
            continue
        assert page.locator('link[rel=canonical]').get_attribute('href') == url, url
        title = page.title()
        desc = page.locator('meta[name=description]').get_attribute('content')
        assert title and title not in titles and desc and desc not in descriptions, url
        titles.add(title)
        descriptions.add(desc)
        if url not in updated:
            continue
        data = json.loads(page.locator('script[type="application/ld+json"]').text_content())
        og = dict(page.locator('meta[property]').evaluate_all('els=>els.map(e=>[e.getAttribute("property"), e.content])'))
        assert data['url'] == og['og:url'] == url and og['og:title'] == title, url
        assert data['description'] == og['og:description'] == desc, url
        assert data['@context'] == 'https://schema.org'
        assert page.locator('meta[name="twitter:card"]').get_attribute('content') == 'summary_large_image'
        picture = path.parent.name == 'signature-background-remover'
        image = BASE+('' if picture else 'assets/share/')+path.parent.name+'.png'
        assert og['og:image'] == data['primaryImageOfPage']['url'] == image
        png = (ROOT/image.removeprefix(BASE)).read_bytes()
        assert png.startswith(b'\x89PNG') and unpack('>II',png[16:24]) == (1200,630), url
        trail = data['breadcrumb']['itemListElement']
        crumbs = page.locator('main .breadcrumbs')
        route = [BASE,DIRECTORY] + ([] if url == DIRECTORY else [url])
        assert [item['item'] for item in trail] == route, url
        assert [item['position'] for item in trail] == list(range(1,len(route)+1))
        assert [item['name'] for item in trail] == crumbs.locator('> *').all_text_contents()
        assert [urljoin(url,a.get_attribute('href')) for a in crumbs.locator('a').all()] == route[:-1]
        assert crumbs.locator('[aria-current=page]').count() == 1
        if url == DIRECTORY:
            assert data['@type'] == 'CollectionPage' and data['mainEntity']['numberOfItems'] == len(tools)
            entries = data['mainEntity']['itemListElement']
            assert [(e['url'],e['name']) for e in entries] == list(tools.items())
        else:
            assert data['@type'] == 'WebPage' and data['name'] == tools[url]
            app = data['mainEntity']
            assert app['@type'] == 'WebApplication' and app['url'] == url, url
            assert app['description'] == desc and app['name'] == tools[url] and app['isAccessibleForFree']
            assert page.locator('main h1').count() == 1, url
            question = page.locator('.answers summary').first.text_content()
            assert question and question not in questions, (url,question)
            questions.add(question)
            notices = {
                'compress-pdf': {'LICENSES', 'UNLOCK-LICENSES', 'COMPONENT-NOTICES'},
                'redact-pdf': {'LICENSES'},
                'pdf-ocr': {'LICENSES', 'OCR-LICENSES', 'COMPONENT-NOTICES'},
                'unlock-pdf': {'UNLOCK-LICENSES', 'COMPONENT-NOTICES'},
            }.get(path.parent.name, set())
            files = {urljoin(url, a.get_attribute('href')) for a in page.locator('main .pdf-notices a').all()}
            assert files == {BASE+'assets/pdf/'+name+'.txt' for name in notices}, url
            assert all((ROOT/f.removeprefix(BASE)).stat().st_size > 0 for f in files)
            related = page.locator('main .related a, main .answers a')
            targets = {urljoin(url, a.get_attribute('href')) for a in related.all()}
            assert targets <= urls and targets & tools.keys() - {url}, (url,targets)
        for width in (320,1280):
            page.set_viewport_size({'width':width,'height':800})
            page.evaluate('document.fonts.ready')
            assert crumbs.is_visible() and page.locator('main h1').is_visible(), url
            assert page.evaluate('document.documentElement.scrollWidth <= innerWidth'), (url,width)
    page.goto(paths[BASE].as_uri())
    assert page.locator('main h1').count() == 1 and page.locator('input[type=file]').count() == 0
    assert page.locator('#signature a').get_attribute('href') == 'signature-background-remover/'
    tasks = [urljoin(BASE, a.get_attribute('href')) for a in page.locator('.task-row li a').all()]
    assert len(tasks) == len(set(tasks)) and set(tasks) <= tools.keys()
    assert page.locator('.all-link').inner_text().strip() == f'Browse all {len(tools)} tools'
    png = (ROOT/page.locator('meta[property="og:image"]').get_attribute('content').removeprefix(BASE)).read_bytes()
    assert unpack('>II',png[16:24]) == (1200,630)
    assert not any(r.startswith('http') or '/assets/share/' in r for r in requests)
    print(f'{len(urls)} canonical URLs, {len(tools)} tools, {len(updated)} structured pages and share cards passed offline.')


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
