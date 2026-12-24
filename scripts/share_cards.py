"""Render the tool directory's labels, icons and descriptions as static link previews."""
from tempfile import TemporaryDirectory
from pathlib import Path

from playwright.sync_api import sync_playwright
from sync_navigation import ROOT, GRID, icon

TEMPLATE = """<!doctype html>
<meta charset="utf-8">
<link rel="stylesheet" href="foundation.css">
<style>
body { margin:0; background:var(--paper); color:var(--carbon); font: 32px var(--type); }
header, footer, main { position:absolute; left:70px; }
header { top:62px; display:flex; gap:15px; align-items:center; font-weight:700; letter-spacing:-.055em; }
main { width:660px; top:318px; transform:translateY(-50%); }
h1 { margin:0; letter-spacing:-.06em; line-height:1.05; font-weight:675; text-wrap:balance; }
p { color:var(--muted); margin:26px 0 0; font-size:32px; line-height:1.3; text-wrap:balance; }
footer { bottom:60px; font-size:27px; font-weight:580; color:var(--blue); letter-spacing:-.025em; }
aside { position:absolute; inset:0 0 0 auto; width:460px; display:grid; place-items:center;
  background:radial-gradient(#8294bd66 1.7px, transparent 2px) center/24px 24px, var(--tint); }
aside::before, aside::after, article { content:""; grid-area:1/1; width:246px; height:318px;
  background:white; border-radius:13px; box-shadow:0 14px 38px -9px #13265040, 0 0 0 1px #19274a12; }
aside::before { transform: translateX(-24px) rotate(-12deg); }
aside::after { transform:rotate(-3deg); }
article { z-index:1; display:grid; place-items:center; transform:translateX(20px) rotate(7deg);
  color:white; background:var(--blue); }
article svg { width:144px; height:144px; stroke-width:1.45; }
</style>
<header><img width="48" height="48" src="favicon.svg">RemovePaper</header>
<main><h1></h1><p></p></main>
<footer>removepaper.com</footer>
<aside><article></article></aside>"""


def render(pages):
    output = ROOT/'assets/share'
    output.mkdir(exist_ok=True)
    with sync_playwright() as pw, TemporaryDirectory() as temp:
        browser = pw.chromium.launch(channel='msedge')
        page = browser.new_page(viewport={'width':1200,'height':630}, color_scheme='light')
        page.context.set_offline(True)
        directory = browser.new_page(java_script_enabled=False)
        directory.context.set_offline(True)
        directory.goto((ROOT/'tools/index.html').as_uri())
        cards = directory.locator('.tool-grid a').evaluate_all("""links => Object.fromEntries(links.map(a =>
            [a.getAttribute('href').slice(3,-1), [a.querySelector('.tool-icon svg').outerHTML,
            a.querySelector('strong').nextSibling.textContent]]))""")
        cards['tools'] = [icon(GRID), 'Free tools for audits, meetings, finance, GST and PDFs.']
        cards['home'] = [icon(GRID), 'PDFs, GST, bank statements, tax and signatures. Free in your browser.']
        template = Path(temp)/'card.html'
        template.write_text(TEMPLATE.replace('<link', f'<base href="{ROOT.as_uri()}/"><link'), encoding='utf8')
        page.goto(template.as_uri())
        for slug, label in pages.items():
            page.evaluate("""async ([title, svg, description]) => {
                const h = document.querySelector('h1'), main = h.parentNode;
                h.textContent = title;
                document.querySelector('article').innerHTML = svg;
                document.querySelector('p').textContent = description;
                await document.fonts.ready;
                for (let size=86; size>=48; size-=2) {
                    h.style.fontSize = size+'px';
                    if (main.scrollWidth<=main.clientWidth && main.offsetHeight<=332) return;
                }
                throw Error('Card overflow: '+title);
            }""", [label, *cards[slug]])
            page.screenshot(path=output/(slug+'.png'))
        browser.close()
    print(f'Rendered {len(pages)} offline previews')
