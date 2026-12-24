"""Offline image workflows. Inspect the bytes saved by all three tools."""
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageDraw
from playwright.sync_api import sync_playwright, expect

ROOT = Path(__file__).resolve().parents[1]


def png(data):
    return dict(name='ink.png', mimeType='image/png', buffer=data)


def mark(grey):
    image = Image.new('RGB', (300, 100), 'white')
    ImageDraw.Draw(image).rectangle((50, 45, 249, 54), (grey,) * 3)
    data = BytesIO()
    image.save(data, 'PNG')
    return png(data.getvalue())


def test(browser):
    page = browser.new_page(reduced_motion='reduce')
    page.context.set_offline(True)
    page.set_default_timeout(5000)
    errors = []
    page.on('pageerror', lambda e: errors.append(str(e)))
    page.on('request', lambda r: errors.append(r.url) if not r.url.startswith(('file:', 'blob:', 'data:')) else None)

    def open_tool(tool):
        page.goto((ROOT / tool / 'index.html').as_uri())

    def save(selector):
        with page.expect_download() as event:
            page.click(selector)
        data = event.value.path().read_bytes()
        image = Image.open(BytesIO(data))
        image.load()
        return data, image

    def strength(value):
        page.locator('#strength').evaluate(
            "(e,v) => { e.value=v; e.dispatchEvent(new Event('input')) }", value)

    for grey in (200, 232):
        open_tool('signature-background-remover')
        page.set_input_files('#file', mark(grey))
        export = page.locator('.act-download')
        expect(page.locator('.act-compare')).to_be_enabled()
        if grey == 200:
            expect(export).to_be_enabled()
            strength(50)
            expect(page.locator('.meta .note')).to_contain_text('very faint')
            expect(page.locator('#status')).to_contain_text('very faint')
            assert 0 < save('.act-download')[1].getchannel('A').getextrema()[1] < 26
            page.select_option('#bgmode', 'color')
            solid = save('.act-download')[1].convert('RGB')
            assert 230 < solid.getpixel((100,50))[0] < 255
            expect(page.locator('.meta .note')).to_contain_text('very faint')
            page.select_option('#bgmode', 'transparent')
            strength(100)
        expect(export).to_be_disabled()
        expect(page.locator('#status')).to_contain_text('No matching ink')
        expect(page.locator('.act-resize')).to_be_disabled()
        expect(page.locator('.meta .note')).to_contain_text('cleanup')
        page.select_option('#bgmode', 'color')
        expect(export).to_be_disabled()
        page.select_option('#bgmode', 'transparent')
        strength(0)
        expect(export).to_be_enabled()
        expect(page.locator('#status')).to_contain_text('image ready' if grey == 200 else 'very faint')
        expect(page.locator('.meta .note')).not_to_contain_text('No ink remains')
        ink, result = save('.act-download')
        assert result.size == (300, 100) and result.getchannel('A').histogram()[0] == 28000
    page.select_option('#bgmode', 'color')
    page.locator('#bgcolor').evaluate("el=>{el.value='#ff0000';el.dispatchEvent(new Event('input'))}")
    page.click('.act-resize')
    page.uncheck('#clean')
    page.uncheck('#trim')
    page.fill('#width','200')
    page.fill('#height','200')
    page.check('#png')
    expect(page.locator('#format-tip')).not_to_contain_text('Uses the solid colour')
    original = save('#save')[1].convert('RGBA')
    assert original.getpixel((0,0))[3] == 0 and original.getpixel((100,80)) == (255,255,255,255)
    page.check('#jpg')
    assert min(save('#save')[1].getpixel((0,0))) >= 250
    page.check('#clean')
    assert save('#save')[1].getpixel((0,0))[1] < 10
    print('Signature cleanup, recovery and resize handoff OK', flush=True)

    open_tool('signature-background-remover')
    page.set_input_files('#file',mark(200))
    expect(page.locator('.act-download')).to_be_enabled()
    page.evaluate("""() => {
        const slider = document.querySelector('#strength');
        slider.value = 100;
        slider.dispatchEvent(new Event('input'));
        document.querySelector('.act-download').click();
    }""")
    expect(page.locator('.meta .note')).to_contain_text('No ink remains')
    strength(0)
    expect(page.locator('.act-download')).to_be_enabled()
    expect(page.locator('#grid .err')).to_be_empty()

    open_tool('signature-background-remover')
    fine = Image.new('RGB',(4000,4000),'white')
    ImageDraw.Draw(fine).line((200,2000,3800,2000),fill='black',width=1)
    fine_data = BytesIO()
    fine.save(fine_data,'PNG')
    page.set_input_files('#file', png(fine_data.getvalue()))
    expect(page.locator('.act-compare')).to_be_enabled()
    strength(100)
    expect(page.locator('.meta .note')).to_contain_text('Fine strokes')
    assert save('.act-download')[1].getpixel((2000,2000))[3] == 255

    empty = BytesIO()
    Image.new('RGBA',(300,100),(0,0,0,0)).save(empty,'PNG')
    open_tool('signature-resizer')
    page.set_input_files('#signature-file', png(empty.getvalue()))
    expect(page.locator('#file-error')).to_contain_text('fully transparent')
    expect(page.locator('#save')).to_be_disabled()
    large_empty = BytesIO()
    Image.new('RGBA',(2000,200),(0,0,0,0)).save(large_empty,'PNG')
    page.set_input_files('#signature-file', png(large_empty.getvalue()))
    for fmt in ['#jpg','#png']:
        page.check(fmt)
        expect(page.locator('#resize-status')).to_contain_text('fully transparent')
        expect(page.locator('#save')).to_be_disabled()
    page.set_input_files('#signature-file', png(ink))
    expect(page.locator('#file-error')).to_be_empty()
    expect(page.locator('#clean')).to_be_disabled()
    page.fill('#width', '140')
    page.fill('#height', '60')
    page.fill('#minimum', '10')
    page.fill('#limit', '10')
    for fmt in ('JPEG', 'PNG'):
        page.check('#jpg' if fmt == 'JPEG' else '#png')
        data, image = save('#save')
        assert len(data) == 10000 and image.size == (140, 60) and image.format == fmt
        if fmt == 'PNG':
            low, high = image.getchannel('A').getextrema()
            assert low == 0 and high > 0
    page.set_input_files('#signature-file', png(b'broken'))
    expect(page.locator('#file-error')).to_contain_text('damaged')
    expect(page.get_by_text('Existing transparency preserved.')).to_be_visible()
    page.set_input_files('#signature-file',dict(name='invalid.pdf',mimeType='application/pdf',buffer=b'invalid'))
    expect(page.locator('#file-error')).to_contain_text('current image is unchanged')
    expect(page.get_by_text('Existing transparency preserved.')).to_be_visible()
    assert save('#save')[0] == data
    page.fill('#minimum', '11')
    expect(page.locator('#save')).to_be_disabled()
    print('Resizer dimensions, padding, transparency and replacement recovery OK', flush=True)

    open_tool('stamp-background-remover')
    page.set_input_files('#file',png(empty.getvalue()))
    expect(page.locator('#grid .err')).to_contain_text('fully transparent')
    open_tool('stamp-background-remover')
    page.click('#try-stamp')
    expect(page.locator('.act-download')).to_be_enabled()
    page.check('[name=ink][value=blue]')
    page.check('#trim-stamp')
    _, stamp = save('.act-download')
    assert stamp.width < 800 and stamp.height < 600
    assert stamp.getchannel('A').getextrema()[0] == 0
    assert any(b > r and a > 100 for r, g, b, a in stamp.getdata())
    page.click('.act-resize')
    assert save('#save')[1].format == 'PNG'
    assert not errors, errors
    page.close()
    print('Stamp ink selection, trim and resize handoff OK', flush=True)
    page = browser.new_page(accept_downloads=True)
    # Yellow, green and pink paper must be removed. A tight crop must keep its ink.
    for paper, ink, box in [((255, 240, 150), (30, 60, 170), None), ((190, 235, 190), (30, 60, 170), None),
                            ((255, 200, 210), (30, 60, 170), None), ((255, 255, 255), (200, 30, 40), (96, 46, 304, 254))]:
        art = Image.new('RGB', (400, 300), paper)
        ImageDraw.Draw(art).ellipse((100, 50, 300, 250), outline=ink, width=14)
        art = art.crop(box) if box else art
        data = BytesIO()
        art.save(data, 'PNG')
        page.goto((ROOT/'stamp-background-remover/index.html').as_uri())
        page.set_input_files('#file', dict(name='stamp.png', mimeType='image/png', buffer=data.getvalue()))
        expect(page.locator('.act-download')).to_be_enabled()
        with page.expect_download() as event:
            page.click('.act-download')
        alpha = Image.open(event.value.path()).convert('RGBA').getchannel('A')
        w, h = alpha.size
        assert alpha.getpixel((w//2, h//2)) == 0 and alpha.getpixel((1, 1)) == 0, (paper, ink)
        assert sum(alpha.histogram()[200:]) > 3000, (paper, ink)
    # JPEG colour noise on tinted paper must not make black or grey ink look coloured.
    for paper in ((255, 236, 140), (253, 240, 150), (200, 165, 115)):
        for shade in (35, 75):
            art = Image.new('RGB', (900, 700), paper)
            ImageDraw.Draw(art).ellipse((200, 100, 700, 600), outline=(shade,) * 3, width=14)
            ImageDraw.Draw(art).text((330, 300), 'PAID', fill=(shade,) * 3, font_size=100)
            data = BytesIO()
            art.save(data, 'JPEG', quality=80)
            for ink in ('auto', 'black'):
                page.goto((ROOT/'stamp-background-remover/index.html').as_uri())
                page.set_input_files('#file', dict(name='stamp.jpg', mimeType='image/jpeg', buffer=data.getvalue()))
                expect(page.locator('.act-download')).to_be_enabled()
                page.uncheck('#trim-stamp')
                page.check(f'[name=ink][value={ink}]')
                expect(page.locator('#grid')).to_contain_text('All ink' if ink == 'auto' else 'Black ink')
                with page.expect_download() as event:
                    page.click('.act-download')
                alpha = Image.open(event.value.path()).convert('RGBA').getchannel('A')
                assert alpha.getpixel((450, 107)) > 150 and alpha.getpixel((450, 200)) == 0, (paper, shade, ink)
    page.close()
    print('Tinted paper and tight stamp crops OK', flush=True)


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
