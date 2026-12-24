"""Reopen Phase 5.6 and 5.7 partial exports and form controls in MuPDF."""
import fitz
import numpy as np
from document_tools import read_code
from playwright.sync_api import expect, sync_playwright

from export_tools import (BOOKMARKS, BUNDLE, FILL, QR, blank, check_pdf,
                          editor, shared_pages, widget)

EXTRACT = 'extract-pdf-pages'
DELETE = 'delete-pdf-pages'
SPLIT = 'split-pdf'


def obj(doc, body, data=None):
    ref = doc.get_new_xref()
    doc.update_object(ref, body)
    if data is not None:
        doc.update_stream(ref, data)
    return ref


def reopen(doc):
    return fitz.open(stream=doc.tobytes(), filetype='pdf')


def tricky_text(separator):
    doc = shared_pages(False)
    table = int(doc.xref_get_key(doc[0].xref, 'Resources')[1].split()[0])
    drawing = doc.xref_get_key(table, 'XObject/fzFrm0')[1]
    doc.xref_set_key(table, 'XObject/2', drawing)
    for ref in doc[1].get_contents():
        doc.update_stream(ref, doc.xref_stream(ref).replace(b'/fzFrm0 Do', b'/#32 Do'))
    # Put drawing names inside non-executable objects, including binary pixels.
    # The real Tf operand shares a name with an excluded XObject.
    box = obj(doc, '<</Type/XObject/Subtype/Form/BBox[0 0 100 100]/Resources<<>>>>',
              b'0 0 1 rg 0 0 100 100 re f')
    doc.xref_set_key(table, 'XObject/Box', f'{box} 0 R')
    # Joining these without a token separator would yield DoQ and Tf65.
    pieces = [b'q 1 0 0 1 60 400 cm /Box Do', b'Q BT /helv', b'12 Tf']
    refs = [obj(doc, '<<>>', chunk+separator) for chunk in pieces]
    refs.append(obj(doc, '<<>>', br'''65 700 Td (Schedule 1/2 Do not distribute) Tj
    0 -20 Td [(1/2 Document) ( \(1/2 Do\) (1/2 Double-entry)) <2f3220446f>] TJ ET
    % /fzImg0 Do /2 Do
    /Span << /ActualText (1/2 Do) >> BDC EMC
    q 12 0 0 1 60 620 cm BI /W 12 /H 1 /BPC 8 /CS /G ID /2 Do EI xyz EI Q
    '''))
    doc.xref_set_key(doc[0].xref, 'Contents', '['+' '.join(f'{r} 0 R' for r in refs)+']')
    # The only use of the omitted note is through actions and an article bead.
    note = doc[1].add_freetext_annot(fitz.Rect(40, 250, 300, 310), 'NOTE45678')
    hide = obj(doc, f'<</S/Hide/T {note.xref} 0 R/H true>>')
    for action in [f'{hide} 0 R', f'<</S/URI/URI(https://example.org/)/Next[{hide} 0 R]>>']:
        ref = obj(doc, f'<</Type/Annot/Subtype/Link/Rect[10 10 50 50]/A {action}/AA<</E {hide} 0 R>>>>')
        if action.startswith('<'):
            doc.xref_set_key(doc[0].xref, 'Annots', f'[{first} 0 R {ref} 0 R]')
        else:
            first = ref
    doc.xref_set_key(doc[0].xref, 'AA', f'<</O {hide} 0 R>>')
    doc.xref_set_key(doc[0].xref, 'B', f'[<</Type/Bead/T {note.xref} 0 R>>]')
    doc.xref_set_key(doc[0].xref, 'PresSteps', f'<</Type/NavNode/NA {hide} 0 R>>')
    doc = reopen(doc)
    assert 'Schedule 1/2 Do' in doc[0].get_text() and 'OMIT22' in doc[1].get_text()
    assert doc[0].get_pixmap().pixel(100, 400) == (0, 0, 255)
    return doc


def artwork(indirect):
    doc = blank()
    doc.new_page()
    square = obj(doc, '<</Type/XObject/Subtype/Form/BBox[0 0 700 700]/Resources<<>>>>',
                 b'0 0 1 rg 0 0 700 700 re f')
    glyph = obj(doc, '<<>>', b'700 0 d0 /Box Do')
    font = obj(doc, f'''<</Type/Font/Subtype/Type3/FontBBox[0 0 700 700]
        /FontMatrix[0.001 0 0 0.001 0 0]/CharProcs<</A {glyph} 0 R>>
        /Encoding<</Type/Encoding/Differences[65 /A]>>/FirstChar 65/LastChar 65/Widths[700]>>''')
    resources = obj(doc, f'''<</XObject<</Box {square} 0 R>>
        /ExtGState<</GS1 <</Type/ExtGState/Font[{font} 0 R 80]>>>>/Font<</F1 {font} 0 R>>>>''')
    for pg in doc:
        doc.xref_set_key(pg.xref, 'Resources', f'{resources} 0 R')
    op = b'/GS1 gs' if indirect else b'/F1 80 Tf'
    ref = obj(doc, '<<>>', b'BT '+op+b' 100 100 Td (A) Tj ET')
    doc.xref_set_key(doc[0].xref, 'Contents', f'{ref} 0 R')
    return reopen(doc)


def masked_pattern(direct):
    doc = blank()
    doc.new_page()
    box = obj(doc, '<</Subtype/Form/BBox[0 0 110 110]>>', b'1 g 10 10 60 60 re f')
    mask = obj(doc, '''<</Subtype/Form/BBox[0 0 110 110]
        /Group<</Type/Group/S/Transparency/CS/DeviceGray>>>>''', b'/Box Do')
    pattern = obj(doc, f'''<</Type/Pattern/PatternType 2
        /ExtGState<</SMask<</S/Luminosity/G {mask} 0 R>>>>
        /Shading<</ShadingType 2/ColorSpace/DeviceRGB/Coords[0 0 100 0]
        /Function<</FunctionType 2/Domain[0 1]/C0[1 0 0]/C1[0 0 1]/N 1>>
        /Extend[true true]>>>>''')
    table = obj(doc, f'''<</XObject<</Box {box} 0 R>>/ExtGState<</GS<</SMask<</S/Luminosity/G {mask} 0 R>>>>>>/Pattern<</P {pattern} 0 R>>
        /ColorSpace<</Ink /DeviceRGB>>>>''')
    for page in doc:
        doc.xref_set_key(page.xref, 'Resources', f'{table} 0 R')
    c = obj(doc, '<<>>', (b'/GS gs ' if direct else b'') + b'/Pattern cs /P scn 0 0 100 100 re f /Ink cs 0 1 0 scn 120 0 50 50 re f')
    doc.xref_set_key(doc[0].xref, 'Contents', f'{c} 0 R')
    return reopen(doc)


def grouped_checks(active, repeated=False):
    doc = blank()
    a, b = [widget(doc, fitz.PDF_WIDGET_TYPE_CHECKBOX, title, False)
            for title in ('First', 'Second')]
    parent = obj(doc, f'<</FT/Btn/T(Resident)/V/{active}/Kids[{a} 0 R {b} 0 R]>>')
    doc.xref_set_key(doc.pdf_catalog(), 'AcroForm/Fields', f'[{parent} 0 R]')
    for ref, state in [(a, 'Yes'), (b, 'Yes' if repeated else 'No')]:
        for k in ('FT', 'T', 'Ff', 'V'):
            doc.xref_set_key(ref, k, 'null')
        doc.xref_set_key(ref, 'Parent', f'{parent} 0 R')
        doc.update_object(ref, doc.xref_object(ref).replace('/Yes', '/'+state))
        doc.xref_set_key(ref, 'AS', '/'+(state if active == state else 'Off'))
    return doc


def test_forms(p, start, download):
    def refused(doc, message):
        for slug in (FILL, 'flatten-pdf'):
            start(slug, doc)
            expect(p.locator('#feedback')).to_contain_text(
                message or ('inconsistent' if slug == FILL else 'preserve'))
            expect(p.locator('#organiser')).to_be_hidden()

    for combo in (False, True):
        doc = blank()
        if combo:
            w = widget(doc, fitz.PDF_WIDGET_TYPE_COMBOBOX, 'State', 'Kerala', ['Kerala', 'Bihar'])
            doc.xref_set_key(w, 'Opt', '[[(KL)(Kerala)][(BR)(Bihar)]]')
        else:
            w = widget(doc, fitz.PDF_WIDGET_TYPE_TEXT, 'Name', 'OLDCLIENT579')
        val = 'KL' if combo else 'OLDCLIENT579'
        ft = 'Ch' if combo else 'Tx'
        group = obj(doc, f'<</FT/{ft}/T(Applicant)/V({val})/Kids[{w} 0 R]>>')
        doc.xref_set_key(doc.pdf_catalog(), 'AcroForm/Fields', f'[{group} 0 R]')
        doc.xref_set_key(w, 'Parent', f'{group} 0 R')
        for local in ['null', '(BR)' if combo else '(LOCALVALUE555)']:
            doc.xref_set_key(w, 'V', local)
            refused(doc, 'parent value')
        doc.xref_set_key(group, 'V', 'null')
        doc.xref_set_key(w, 'V', f'({val})')
        if combo:
            doc.xref_set_key(w, 'I', '[1]')
        start(FILL, doc)
        for value in [val, 'BR' if combo else 'NEWNAME77', '']:
            if combo:
                p.locator('#form-fields select').select_option(value=value)
            else:
                p.locator('#form-fields input').fill(value)
            label = {'KL':'Kerala', 'BR':'Bihar'}.get(value, value)
            for fmt in ('Editable', 'Flattened'):
                out = download(fmt)
                check_pdf(out, *(['OLDCLIENT579'] if not combo and value != val else []))
                assert out[0].get_text().strip() == label
                if fmt == 'Editable':
                    assert (next(out[0].widgets()).field_value or '') == value
                    assert out.xref_get_key(w, 'I')[0] == 'null'
                else:
                    assert not list(out[0].widgets())
    doc = blank()
    w = widget(doc, fitz.PDF_WIDGET_TYPE_TEXT, 'Name', 'SPECIAL456')
    stored = obj(doc, '<<>>', b'SPECIAL456')
    doc.xref_set_key(w, 'V', f'{stored} 0 R')
    refused(doc, 'unsupported storage')
    doc.xref_set_key(w, 'V', '(SPECIAL456)')
    doc.xref_set_key(w, 'AA', '<</Bl<</S/JavaScript/JS()>>>>')
    refused(doc, 'interactive actions')
    doc.xref_set_key(w, 'AA', 'null')
    doc.new_page()
    doc.xref_set_key(doc.page_xref(0), 'Annots', '[]')
    refused(doc, 'missing')
    doc.xref_set_key(doc.page_xref(1), 'Annots', f'[{w} 0 R]')
    doc.xref_set_key(w, 'P', f'{doc.page_xref(0)} 0 R')
    refused(doc, 'wrong page')
    doc.xref_set_key(w, 'P', f'{doc.page_xref(1)} 0 R')
    for slug in (FILL, 'flatten-pdf'):
        start(slug, doc)
        out = download()
        assert [page.get_text().strip() for page in out] == ['', 'SPECIAL456']
    print('Inherited values, stale indices, stored text, page ownership and actions OK', flush=True)

    doc = blank()
    w = widget(doc, fitz.PDF_WIDGET_TYPE_CHECKBOX, 'Agree', False)
    off = doc.xref_get_key(w, 'AP/N/Off')[1]
    doc.xref_set_key(w, 'AP/N', f'<</Off {off}>>')
    refused(doc, None)
    for state in ('Off', 'Yes', 'No'):
        refused(grouped_checks(state), 'distinct answers')
    start(FILL, grouped_checks('Yes', repeated=True))
    control = p.locator('#form-fields input[type=checkbox]')
    expect(control).to_be_checked()
    for checked in (True, False, True):
        control.set_checked(checked)
        for fmt in ('Editable', 'Flattened'):
            out = download(fmt)
            if fmt == 'Editable':
                assert [out.xref_get_key(w.xref, 'AS')[1] for w in out[0].widgets()] == [
                    '/Yes' if checked else '/Off']*2
            for top in (40, 110):
                center = fitz.Rect(128, top+4, 152, top+26)
                pix = out[0].get_pixmap(clip=center, colorspace=fitz.csGRAY)
                assert (min(pix.samples) < 100) == checked
    print('Ambiguous checks refused and repeated displays preserved in both formats', flush=True)


def test_boundaries(p, start, download, separator):
    doc = tricky_text(separator)
    for slug in (EXTRACT, DELETE, SPLIT, BOOKMARKS, BUNDLE, QR):
        start(slug, doc)
        if slug == SPLIT:
            first, middle, last = download()
            check_pdf(first, 'LAST33', 'OMIT22', 'IMAGEOMIT22X', 'NOTE45678')
            check_pdf(middle, 'Schedule', 'LAST33')
            check_pdf(last, 'Schedule', 'OMIT22', 'IMAGEOMIT22X', 'NOTE45678')
            assert 'OMIT22' in middle[0].get_text()
            assert next(middle[0].annots()).info['content'] == 'NOTE45678'
            for page, part in zip(doc, [first, middle, last]):
                assert page.get_pixmap().samples == part[0].get_pixmap().samples
            continue
        if slug == BOOKMARKS:
            p.locator('.page-title input').first.fill('Start')
        if slug == QR:
            p.fill('#qr-text', 'Retained')
        if slug == BUNDLE:
            p.select_option('#page-format', label='Keep original page size')
        if slug == EXTRACT:
            p.fill('#ranges', '1,3')
        else:
            p.fill('#ranges', '2')
            p.click('#remove')
        out = download()
        check_pdf(out, 'OMIT22', 'IMAGEOMIT22X', 'NOTE45678')
        assert 'Schedule 1/2 Do' in out[-2].get_text() and 'LAST33' in out[-1].get_text()
        for original, copied in [(doc[0], out[-2]), (doc[2], out[-1])]:
            clip = fitz.Rect(0, 0, 595, 550) if slug == QR else None
            assert original.get_pixmap(clip=clip).samples == copied.get_pixmap(clip=clip).samples, slug
        if slug == EXTRACT:
            assert any(x.get('uri') == 'https://example.org/' for x in out[0].get_links())
    print('Six partial exports and all split parts OK, separator', repr(separator), flush=True)


def test_roundtrips(p, start, download):
    # Resize and numbered Bundle wrap an existing stream with graphics state
    # operators. A source stream doesn't have to end in whitespace.
    doc = blank()
    doc.new_page()
    box = obj(doc, '<</Type/XObject/Subtype/Form/BBox[0 0 100 100]/Resources<<>>>>',
              b'0 0 1 rg 0 0 100 100 re f')
    content = obj(doc, '<<>>', b'/Box Do')
    doc.xref_set_key(doc[0].xref, 'Resources', f'<</XObject<</Box {box} 0 R>>>>')
    doc.xref_set_key(doc[0].xref, 'Contents', f'{content} 0 R')
    doc[1].insert_text((70, 90), 'EXCLUDE88')
    for slug, index in [('resize-pdf', 0), (BUNDLE, 1)]:
        start(slug, doc)
        intermediate = download()
        pix = intermediate[index].get_pixmap()
        assert pix.samples.count(b'\x00\x00\xff') > 7000
        start(EXTRACT, intermediate)
        p.fill('#ranges', str(index+1))
        out = download()
        check_pdf(out, 'EXCLUDE88')
        assert pix.samples == out[0].get_pixmap().samples
    print('Resize and numbered bundle followed by extraction OK', flush=True)
    # Test the enclosing colour space separately. An unused transparency group
    # in a shared table changes how MuPDF antialiases text on unrelated pages.
    doc.xref_set_key(box, 'Group', '<</S/Transparency/CS/GroupCS>>')
    doc.xref_set_key(doc[0].xref, 'Resources/ColorSpace', '<</GroupCS /DeviceRGB/UnusedCS /DeviceGray>>')
    doc = reopen(doc)
    start(EXTRACT, doc)
    p.fill('#ranges', '1')
    out = download()
    assert out.xref_get_key(out[0].xref, 'Resources/ColorSpace/GroupCS')[1] == '/DeviceRGB'
    assert out.xref_get_key(out[0].xref, 'Resources/ColorSpace/UnusedCS')[0] == 'null'
    assert doc[0].get_pixmap().samples == out[0].get_pixmap().samples


def test_list_highlights(p, start, download):
    codes = ['KL', 'BR', 'GA']
    labels = ['Kerala', 'Bihar', 'Goa']
    for border in (False, True):
        doc = blank()
        w = widget(doc, fitz.PDF_WIDGET_TYPE_LISTBOX, 'State', 'Kerala', labels, 60)
        doc.xref_set_key(w, 'Opt', '[[(KL)(Kerala)][(BR)(Bihar)][(GA)(Goa)]]')
        doc.xref_set_key(w, 'V', '(KL)')
        doc.xref_set_key(w, 'BS', '<</W 1>>' if border else '<</W 0>>')
        doc.xref_set_key(w, 'MK', '<</BC[0 0 0]>>' if border else '<<>>')

        def verify(out, selected):
            # Every label is always printed. Sample the blue band at each
            # label's baseline, away from both the text and the outline.
            page = out[0]
            pix = page.get_pixmap()
            highlighted = []
            for code, label in zip(codes, labels):
                rect, = page.search_for(label)
                red, _, blue = pix.pixel(160, int((rect.y0+rect.y1)/2))
                if blue - red > 10:
                    highlighted.append(code)
            assert highlighted == ([selected] if selected else []), (selected, highlighted, border)

        start(FILL, doc)
        for code in codes+['']:
            p.locator('#form-fields select').select_option(value=code)
            editable = download('Editable')
            assert editable.xref_get_key(w, 'V') == (('string', code) if code else ('null', 'null'))
            verify(editable, code)
            verify(download('Flattened'), code)
        for code in codes:
            doc.xref_set_key(w, 'V', f'({code})')
            start('flatten-pdf', doc)
            verify(download(), code)
    print('Bordered and borderless lists, all visible selections and stored codes OK', flush=True)


def test_form_rules(p, start, download):
    # Inert action dictionaries exercise import checks without running scripts.
    for target, key, value in [
        ('widget', 'A', 'ACTION'),
        ('catalog', 'OpenAction', 'ACTION'),
        ('catalog', 'AA', '<</WS ACTION>>'),
        ('catalog', 'Names', '<</JavaScript<</Names[(Check) ACTION]>>>>'),
        ('catalog', 'OpenAction', '<</S/GoTo/D[PAGE /Fit]/Next ACTION>>'),
        ('page', 'AA', '<</O ACTION>>'),
        ('page', 'PresSteps', '<</Type/NavNode/NA ACTION>>'),
    ]:
        doc = blank()
        w = widget(doc, fitz.PDF_WIDGET_TYPE_TEXT, 'Code', 'ABCDE')
        ref = obj(doc, '<</S/JavaScript/JS()>>')
        refs = {'widget':w, 'page':doc[0].xref, 'catalog':doc.pdf_catalog()}
        value = value.replace('ACTION', f'{ref} 0 R').replace('PAGE', f'{doc[0].xref} 0 R')
        doc.xref_set_key(refs[target], key, value)
        for slug in (FILL, 'flatten-pdf'):
            start(slug, doc)
            expect(p.locator('#feedback')).to_contain_text('interactive')
            expect(p.locator('#organiser')).to_be_hidden()
    # Parent, grandparent, and nearer overrides. An ordinary opening destination
    # stays valid. Oversized input remains intact for manual correction.
    for parent, local, limit in [(5, None, 5), (None, None, 4), (5, 7, 7), (5, 3, 3)]:
        doc = blank()
        w = widget(doc, fitz.PDF_WIDGET_TYPE_TEXT, 'Code', 'OK')
        group = obj(doc, f'<</T(Client)/Kids[{w} 0 R]>>')
        root = obj(doc, f'<</T(Company)/MaxLen 4/Kids[{group} 0 R]>>')
        doc.xref_set_key(group, 'Parent', f'{root} 0 R')
        doc.xref_set_key(w, 'Parent', f'{group} 0 R')
        doc.xref_set_key(group, 'MaxLen', str(parent) if parent else 'null')
        doc.xref_set_key(w, 'MaxLen', str(local) if local else 'null')
        doc.xref_set_key(doc.pdf_catalog(), 'AcroForm/Fields', f'[{root} 0 R]')
        doc.xref_set_key(doc.pdf_catalog(), 'OpenAction', f'[{doc[0].xref} 0 R /Fit]')
        start(FILL, doc)
        entry = p.locator('#form-fields input')
        entry.fill('ABCDEFGHIJ')
        expect(entry).to_have_value('ABCDEFGHIJ')
        expect(p.locator('#download')).to_be_disabled()
        expect(p.locator('#result')).to_contain_text(f'up to {limit} characters')
        exact = 'ABCDEFGHIJ'[:limit]
        entry.fill(exact)
        editable = download('Editable')
        assert editable.xref_get_key(w, 'MaxLen') == ('int', str(limit))
        assert editable.xref_get_key(w, 'V') == ('string', exact)
        assert download('Flattened')[0].get_text().strip() == exact
        doc.xref_set_key(w, 'V', '(ABCDEFGHIJ)')
        start('flatten-pdf', doc)
        expect(p.locator('#feedback')).to_contain_text(f'up to {limit} characters')
    print('Interactive forms refused, opening destinations and inherited length overrides OK', flush=True)


def test(browser):
    p, start, download, errors = editor(browser)
    for separator in (b'', b'\n'):
        test_boundaries(p, start, download, separator)
    test_roundtrips(p, start, download)
    # A filtered inline image has no reliable byte count here. Never scan its
    # encoded data as page operators. A complete copy requires no filtering.
    encoded = blank()
    encoded.new_page()
    ref = obj(encoded, '<<>>', b'BI /W 1 /H 1 /BPC 8 /CS /G /F /AHx ID FF> EI')
    encoded.xref_set_key(encoded[0].xref, 'Contents', f'{ref} 0 R')
    start(DELETE, encoded)
    p.fill('#ranges', '2')
    p.click('#remove')
    p.click('#download')
    expect(p.locator('#result')).to_contain_text('Cannot safely separate')
    p.click('#undo')
    p.fill('#ranges', '')
    assert len(download()) == 2
    for indirect in (False, True):
        doc = artwork(indirect)
        pix = doc[0].get_pixmap()
        assert pix.pixel(120, pix.height-120) == (0, 0, 255)
        start(EXTRACT, doc)
        p.fill('#ranges', '1')
        out = download()
        assert pix.samples == out[0].get_pixmap().samples
    print('Direct and indirect Type 3 artwork matches every source pixel', flush=True)
    for direct in (True, False):
        doc = masked_pattern(direct)
        pix = doc[0].get_pixmap()
        assert pix.pixel(25, pix.height-40)[0] > 150 and pix.pixel(55, pix.height-40)[2] > 120
        assert pix.pixel(140, pix.height-40) == ((255, 255, 255) if direct else (0, 255, 0))
        start(EXTRACT, doc)
        p.fill('#ranges', '1')
        out = download()
        assert pix.samples == out[0].get_pixmap().samples
        # Some readers ignore a mask on a shading pattern. Verify its dependency
        # directly as well as comparing the actual rendering.
        assert out.xref_get_key(out[0].xref, 'Resources/XObject/Box')[0] == 'xref'
        assert out.xref_get_key(out[0].xref, 'Resources/ExtGState/GS')[0] == ('dict' if direct else 'null')
    print('Shading patterns, colour and mask dependencies OK', flush=True)
    test_forms(p, start, download)
    test_list_highlights(p, start, download)
    test_form_rules(p, start, download)
    doc = fitz.open()
    for unit, rotation in [(1, 0), (2, 0), (2, 90), (0.5, 270)]:
        page = doc.new_page(width=320, height=480)
        page.set_cropbox(fitz.Rect(15, 20, 303, 448))
        page.set_rotation(rotation)
        doc.xref_set_key(page.xref, 'UserUnit', str(unit))
    start(QR, doc)
    p.fill('#qr-text', 'INV-100')
    p.fill('#qr-width', '32')
    out = download()
    for page in out:
        box = fitz.Rect(page.get_image_info()[0]['bbox'])
        assert all(abs(n*25.4/72 - 32) < 0.01 for n in (box.width, box.height)), box
        # Compare the rendered black modules. MuPDF's rotation_matrix translation
        # is in unscaled coordinates even when get_image_info uses physical points.
        pix = page.get_pixmap(matrix=fitz.Matrix(3, 3), colorspace=fitz.csGRAY)
        ys, xs = np.where(np.frombuffer(pix.samples, np.uint8).reshape(pix.height, pix.width) < 128)
        # Version 1 has 21 modules and a quiet zone of four modules on each side.
        margin = 18 + 4 * box.width / 29
        assert abs((pix.width-1-xs.max())/3 - margin) < 0.5
        assert abs((pix.height-1-ys.max())/3 - margin) < 0.5
        assert read_code(page) == 'INV-100'
    p.fill('#qr-width', '50')
    expect(p.locator('#download')).to_be_disabled()
    for slug in ('add-text-to-pdf', 'watermark-pdf'):
        start(slug, blank())
        p.fill('#wording', '₹100')
        expect(p.locator('#download')).to_be_disabled()
        p.fill('#wording', 'Rs 100')
        expect(p.locator('#download')).to_be_enabled()
    print('Physical QR size, rotation, cropped margins and text validation OK', flush=True)
    assert not errors, errors
    p.close()


if __name__ == '__main__':
    with sync_playwright() as pw:
        test(pw.chromium.launch(channel='msedge'))
