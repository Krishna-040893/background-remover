"""Sync static metadata from page copy and the directory. No network required."""
import argparse
from html import escape, unescape
import json
from pathlib import Path
import re

from sync_navigation import ROOT, catalogue

BASE = 'https://removepaper.com/'
DIRECTORY = BASE + 'tools/'
ORIGINAL = {'signature-resizer', 'stamp-background-remover'}
# These pages keep a before and after picture as their link preview.
PICTURES = {'signature-background-remover'}


def crumbs(slug, label):
    trail = [('RemovePaper', BASE), ('All tools', DIRECTORY)]
    if slug != 'tools':
        trail.append((label, BASE+slug+'/'))
    items = [dict(position=i, name=name, item=url, **{'@type':'ListItem'})
             for i, (name, url) in enumerate(trail, 1)]
    return {'@type':'BreadcrumbList', 'itemListElement':items}


def metadata(slug, label, title, desc, tools):
    url = BASE+slug+'/'
    image = BASE+('' if slug in PICTURES else 'assets/share/')+slug+'.png'
    directory = slug == 'tools'
    data = {
        '@context':'https://schema.org',
        '@type':'CollectionPage' if directory else 'WebPage',
        '@id':url+'#page', 'name':label, 'url':url, 'description':desc,
        'inLanguage':'en', 'isPartOf':{'@id':BASE+'#website'},
        'breadcrumb':crumbs(slug,label),
        'primaryImageOfPage':{'@type':'ImageObject','url':image,'width':1200,'height':630}
    }
    if directory:
        entries = [{'@type':'ListItem', 'position':i, 'name':name, 'url':BASE+path+'/'}
                   for i,(path,name) in enumerate(tools.items(),1)]
        data['mainEntity'] = {'@type':'ItemList','numberOfItems':len(entries),'itemListElement':entries}
    else:
        data['mainEntity'] = {
            '@type':'WebApplication', '@id':url+'#tool', 'url':url,
            'name':label, 'description':desc, 'operatingSystem':'Any',
            'applicationCategory':'BusinessApplication', 'isAccessibleForFree':True,
            'browserRequirements':'Requires JavaScript'
        }
    markup = json.dumps(data, ensure_ascii=False, indent=2).replace('<',r'\u003c')
    return f'''<link rel="canonical" href="{url}">
<meta property="og:type" content="website">
<meta property="og:site_name" content="RemovePaper">
<meta property="og:url" content="{url}">
<meta property="og:title" content="{escape(title)}">
<meta property="og:description" content="{escape(desc)}">
<meta property="og:image" content="{image}">
<meta property="og:image:width" content="1200">
<meta property="og:image:height" content="630">
<meta property="og:image:alt" content="{escape(label)} on RemovePaper">
<meta name="twitter:card" content="summary_large_image">
<script type="application/ld+json">
{markup}
</script>'''


def update(source, slug, label, tools):
    title = unescape(re.search(r'<title>(.*?)</title>',source)[1])
    desc = unescape(re.search(r'<meta name="description" content="([^"]+)">',source)[1])
    start = source.index('<link rel="canonical"')
    end = source.index('<link rel="icon"',start)
    # Only replace the dedicated search and preview metadata block.
    block = source[start:end]
    if re.search(r'<(?:meta name="(?!twitter:)|link (?!rel="canonical")|script (?!type="application/ld\+json"))',block):
        raise ValueError(f'{slug} has unrelated head tags in its metadata block')
    source = source[:start]+metadata(slug,label,title,desc,tools)+'\n'+source[end:]
    links = '<a href="../">RemovePaper</a>'
    if slug != 'tools':
        links += '<a href="../tools/">All tools</a>'
    last = 'All tools' if slug == 'tools' else label
    nav = f'<nav class="breadcrumbs" aria-label="Breadcrumb">{links}<span aria-current="page">{escape(last)}</span></nav>'
    source = re.sub(r'(<main[^>]*>\n)(?:  <nav class="breadcrumbs".*?</nav>\n)?',
                    lambda m:m[1]+'  '+nav+'\n',source,count=1)
    return source


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--check',action='store_true')
    parser.add_argument('--cards',action='store_true',help='Render link previews offline using Edge and Playwright')
    args = parser.parse_args()
    groups, count = catalogue()
    tools = dict(item for cards in groups.values() for item in cards)
    pages = {slug:label for slug,label in tools.items() if slug not in ORIGINAL}
    pages['tools'] = 'Office tools'
    changed = []
    for slug,label in pages.items():
        page = ROOT/slug/'index.html'
        raw = page.read_bytes()
        source = raw.decode('utf8').replace('\r\n','\n')
        output = update(source,slug,label,tools)
        if output != source:
            changed.append(slug)
            if not args.check:
                page.write_bytes(output.replace('\n','\r\n' if b'\r\n' in raw else '\n').encode())
    if args.check and changed:
        raise SystemExit('Metadata out of sync: '+', '.join(changed))
    print(f'{count} directory links, {len(pages)} pages checked, {len(changed)} updated')
    if args.cards and not args.check:
        from share_cards import render
        render({**{slug: label for slug, label in pages.items() if slug not in PICTURES}, 'home': 'Free tools for office paperwork'})


if __name__ == '__main__':
    main()
