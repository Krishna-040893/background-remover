"""Render shared navigation into every static page. Run after changing tools/index.html."""
from html import escape, unescape
from pathlib import Path
import re
import sys

ROOT = Path(__file__).resolve().parents[1]
# Directory anchors are the stable IDs. Each tuple becomes one desktop column.
COLUMNS = [('organise','audit'), ('prepare','company'), ('convert', 'forms'), ('images', 'accounts'), ('tax', 'finance')]
HEADINGS = {
    'organise': ('Organise PDFs', 'M4 3h11v14H4zM9 21h11V7'),
    'prepare': ('Edit PDFs', 'M14 5l5 5M4 20l5-1L21 7l-5-5L4 14z'),
    'convert': ('Convert files', 'M3 7h18l-4-4M21 17H3l4 4'),
    'forms': ('Forms & metadata', 'M5 3h14v18H5zM9 8h6M9 12h6M9 16h3'),
    'images': ('Signatures & stamps', 'M2 18c8-2 10-15 6-15C4 3 3 22 10 18l5-6c-1 7 3 5 7 2'),
    'audit': ('Audit & receivables', 'M4 3h16v18H4zM8 8l1 1 2-3m2 2h3M8 15l1 1 2-3m2 2h3'),
    'company': ('Company meetings & filings', 'M3 21h18M5 21V4h10v17M15 9h4v12M8 8h4M8 12h4M8 16h4'),
    'accounts': ('Banking & GST', 'M3 9h18L12 3 3 9M6 12v6m6-6v6m6-6v6M3 21h18'),
    'tax': ('Tax calculators', 'M6 18L18 6M5 7a2 2 0 1 0 4 0 2 2 0 1 0-4 0M15 17a2 2 0 1 0 4 0 2 2 0 1 0-4 0'),
    'finance': ('Finance calculators', 'M3 20h18M6 16v-4m6 4V8m6 8V4'),
}
SHORT = {'signature-background-remover': 'Remove signature background', 'stamp-background-remover': 'Remove stamp background'}
ARROW = 'M4 12h16m-6-6 6 6-6 6'
CHEVRON = 'm6 9 6 6 6-6'
SEARCH = 'M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0Zm-2 5 6 6'
GRID = 'M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z'
LOCK = 'M5 10h14v11H5zM8 10V7a4 4 0 0 1 8 0v3m-4 4v3'


def icon(path):
    return (f'<svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" fill="none" '
            f'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'
            f'<path d="{path}"/></svg>')


def catalogue():
    source = (ROOT/'tools/index.html').read_text(encoding='utf8')
    groups = {}
    for key, section in re.findall(r'<section class="collection" id="(.*?)">(.*?)</section>', source, re.S):
        cards = re.findall(r'<a href="\.\./([^"]*)"><span class="tool-icon">.*?<strong>(.*?)</strong>', section, re.S)
        groups[key] = [(path.rstrip('/'), unescape(title)) for path, title in cards]
    items = [slug for group in groups.values() for slug, title in group]
    if groups.keys() != HEADINGS.keys() or not all(groups.values()) or len(items) != len(set(items)) or len(items) != source.count('class="tool-icon"'):
        raise ValueError('Check directory groups and tool links before syncing')
    return groups, len(items)


def render(page, groups, count):
    current = '' if page.parent == ROOT else page.parent.name
    base = '../' if current else './'

    def href(slug):
        return base + (slug+'/' if slug else '')

    def link(slug, label):
        active = ' aria-current="page"' if current == slug else ''
        return f'<a href="{href(slug)}"{active}>{escape(label)}</a>'

    def directory(key, title):
        return f'<a href="{href("tools")}#{key}">{escape(title)}</a>'

    def group(key):
        title, path = HEADINGS[key]
        links = '\n'.join('        '+link(slug, SHORT.get(slug, name)) for slug, name in groups[key])
        return f'''      <section class="nav-group" data-group="{key}">
        <h2><button type="button" aria-controls="nav-{key}" aria-expanded="true">{icon(path)}{escape(title)}{icon(CHEVRON)}</button></h2>
        <div id="nav-{key}" class="nav-items">
{links}
        </div>
      </section>'''

    columns = '\n'.join('    <div class="nav-column">\n'+'\n'.join(map(group, keys))+'\n    </div>' for keys in COLUMNS)
    brand = f'<a class="brand" href="{base}"><img src="{base}favicon.svg" width="36" height="36" alt="">RemovePaper</a>'
    active = ' aria-current="page"' if current=='tools' else ''
    header = f'''<header class="site-header">
<a class="skip-link" href="#main">Skip to content</a>
<nav class="topbar" aria-label="Main navigation">
  {brand}
  <a class="all-tools" href="{href("tools")}"{active}>{icon(GRID)}All tools{icon(CHEVRON)}</a>
  <div class="shortcuts">
    {directory("organise", "PDF tools")}
    {directory("images", "Signatures & stamps")}
    {directory("accounts", "Banking & GST")}
    {directory("tax", "Calculators")}
  </div>
  <div class="utilities">
    <button class="nav-find" type="button" aria-label="Find a tool" aria-keyshortcuts="/" hidden>{icon(SEARCH)}<span>Find a tool</span><kbd>/</kbd></button>
    <button id="theme" type="button" aria-label="Switch colour theme">{icon("M20.5 14A9 9 0 0 1 10 3.5 9 9 0 1 0 20.5 14Z")}{icon("M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0M12 2v2m0 16v2M2 12h2m16 0h2M5 5l1.5 1.5m11 11L19 19M5 19l1.5-1.5m11-11L19 5")}</button>
  </div>
  <div id="tool-panel" hidden>
    <div class="nav-panel-head">
      <label class="menu-search">{icon(SEARCH)}<input id="menu-query" type="search" aria-label="Filter all tools" placeholder="Search {count} tools" autocomplete="off" spellcheck="false" enterkeyhint="go"></label>
      <a class="directory-link" href="{href("tools")}">View directory{icon(ARROW)}</a>
      <button type="button" class="panel-close" aria-label="Close tools menu">{icon("M6 6l12 12M6 18 18 6")}</button>
    </div>
    <span class="sr-only" id="menu-status" role="status"></span>
    <div class="menu-grid">
{columns}
    </div>
    <p class="menu-empty" hidden>No tools found. Try “merge”, “signature” or “GST”.</p>
    <div class="nav-panel-foot">
      <a href="{href("privacy")}">{icon(LOCK)}Files stay on your device</a>
      <span><kbd>Esc</kbd> Close</span>
      <a class="directory-link" href="{href("tools")}">View all {count} tools{icon(ARROW)}</a>
    </div>
  </div>
</nav>
</header>'''
    if current in ('signature-background-remover', 'signature-resizer', 'stamp-background-remover'):
        notice = 'Images stay in your browser during editing.'
    elif current == 'audit-sampling':
        notice = 'Sample selection runs in your browser.'
    elif current == 'hsn-sac-search':
        notice = 'Searches run in your browser.'
    elif current == 'gstr-9-annual-return-helper' or current in [s for key in ('tax','finance','company') for s, _ in groups[key]]:
        notice = 'Calculations run in your browser.'
    else:
        notice = 'Files stay in your browser during editing.'
    footer = f'''<footer class="site-footer">
  <div class="footer-inner">
    <div class="footer-links">
      <div class="footer-brand">
        {brand}
        <p>Free tools for everyday office work. No account or uploads needed.</p>
        <a class="browse-link" href="{href("tools")}">Explore all {count} tools {icon(ARROW)}</a>
      </div>
      <div>
        <h2>Documents</h2>
        {directory("organise", "Organise PDFs")}
        {directory("prepare", "Edit PDFs")}
        {directory("convert", "Convert files")}
        {directory("forms", "Forms & metadata")}
      </div>
      <div>
        <h2>Office tools</h2>
        {directory("images", "Signatures & stamps")}
        {directory("accounts", "Banking & GST")}
        {directory("audit", "Audit & receivables")}
        {directory("company", "Company meetings & filings")}
        {directory("tax", "Tax calculators")}
        {directory("finance", "Finance calculators")}
      </div>
      <div>
        <h2>Help &amp; policies</h2>
        {link("privacy", "Privacy policy")}
        {link("terms", "Terms of use")}
        <a href="{href("privacy")}#contact">Contact or report misuse</a>
        <a href="https://github.com/Krishna-040893/background-remover">Open source under the MIT licence</a>
      </div>
    </div>
    <div class="company-details">
      <div>
        <a href="https://www.blazenlabs.com/">BLAZEN LABS (OPC) PRIVATE LIMITED</a>
        <p>CIN U62011TZ2026OPC038913</p>
      </div>
      <div>
        <strong>Registered office</strong>
        <p>62, Second Floor, Sarojini Street, Ramnagar Coimbatore,<br> Coimbatore South, Coimbatore 641009, Tamil Nadu, India</p>
      </div>
      <address>
        <strong>Queries and grievances</strong>
        <p>Krishna, Grievance Officer<br><a href="tel:+919629514635">+91 96295 14635</a> · <a href="mailto:contact@blazenlabs.com">contact@blazenlabs.com</a></p>
      </address>
    </div>
    <div class="footer-end">
      <p>{icon(LOCK)}<span>{notice} The host may log visits, including IP addresses.</span></p>
      <a href="#top">Back to top {icon("M12 20V4m-6 6 6-6 6 6")}</a>
    </div>
  </div>
</footer>'''
    return header, footer


if __name__ == '__main__':
    groups, count = catalogue()
    changed = []
    for page in [ROOT/'index.html', *sorted(ROOT.glob('*/index.html'))]:
        original = page.read_bytes().decode('utf8')
        newline = '\r\n' if '\r\n' in original else '\n'
        html = original.replace('\r\n','\n')
        header, footer = render(page, groups, count)
        start = html.index('<header class="site-header">')
        html = html[:start] + header + html[html.index('</header>', start)+9:]
        html = re.sub(r'<main(?! id=)', '<main id="main"', html, count=1)
        start = html.index('<footer class="site-footer">')
        html = html[:start] + footer + html[html.index('</footer>', start)+9:]
        html = html.replace('\n',newline)
        if html != original:
            changed.append(str(page.relative_to(ROOT)))
            if '--check' not in sys.argv:
                page.write_bytes(html.encode('utf8'))
    if changed and '--check' in sys.argv:
        raise SystemExit('Navigation out of sync in '+', '.join(changed))
    print(f'{count} tools, {len(changed)} pages updated')
