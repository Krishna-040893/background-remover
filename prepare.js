'use strict';

// The organiser owns the page order and session. These tools work on export copies.
window.PdfTool = (() => {
  const $ = id => document.getElementById(id);
  const mode = document.body.dataset.tool;
  const pdf = window.PDFLib;
  const val = id => $(id).value;
  const number = id => $(id).valueAsNumber;
  const input = (id, label, value, type = 'text', attrs = '') =>
    '<label>' + label + '<input id="' + id + '" type="' + type + '" value="' + value + '" ' + attrs + ' autocomplete="off"></label>';
  const num = (id, label, value, min, max) => input(id, label, value, 'number', 'required min="' + min + '" max="' + max + '"');
  const select = (id, label, options) => '<label>' + label + '<select id="' + id + '">' +
    options.map(label => '<option>' + label + '</option>').join('') + '</select></label>';
  const position = select('position', 'Position', ['Bottom centre','Bottom right','Bottom left','Top centre','Top right','Top left','Centre']);
  const opacity = num('opacity', 'Opacity (%)', 25, 5, 100);
  const tint = input('colour', 'Colour', '#274fdb', 'color');
  const paper = ['A4','Letter','A5'];
  const size = select('paper', 'Page size', mode === 'images-to-pdf' ? [...paper, 'Match image'] : paper)
    + num('margin', 'Margin (mm)', 8, 0, 40);
  const metadata = ['Title', 'Author', 'Subject', 'Keywords'];
  const edges = ['Top', 'Right', 'Bottom', 'Left'];
  const tools = {
    'add-page-numbers': ['Numbers follow the saved order. Preview to check the margins.',
      select('pattern', 'Style', ['1, 2, 3','Page 1','1 of 3']) + num('start', 'Start at', 1, 1, 999999) +
      num('skip', 'Skip first pages', 0, 0, 199) + position + num('font-size','Size (pt)',12,6,36)],
    'watermark-pdf': ['Keep the wording short. A watermark does not prevent copying.',
      input('wording','Watermark','DRAFT','text','required maxlength="80"') +
      select('tilt', 'Direction', ['Diagonal', 'Horizontal']) + num('font-size','Size (pt)',68,8,180) + opacity + tint],
    'add-text-to-pdf': ['Choose a placement, then preview your note on the page.',
      input('wording','Note','For review','text','required maxlength="120"') + position + num('font-size','Size (pt)',16,6,100) + tint],
    'overlay-pdf': ['Choose a PNG or JPG. Use a transparent background for a full-page letterhead.',
      '<label>Artwork<input type="file" id="art" accept="image/png,image/jpeg"></label>' + position +
      num('width','Width (%)',30,5,100) + num('opacity','Opacity (%)',90,5,100)],
    'images-to-pdf': ['Arrange your images below. Each picture gets its own page.', size],
    'resize-pdf': ['Fit the content to a new sheet. Annotations and links are discarded.', size],
    'crop-pdf': ['Set the percentage to hide on each edge. Cropping cannot redact sensitive information.',
      edges.map(edge => num(edge, edge + ' (%)', 4, 0, 90)).join('')],
    'edit-pdf-metadata': ['The first file supplies the starting values. Blank fields will be omitted from the new PDF.',
      metadata.map(key => input(key,key,'','text','maxlength="1000"')).join('') + '<button id="clear-info" class="btn-quiet">Clear fields</button>'],
    'flatten-pdf': ['Form fields have been converted to page content in the preview. Check each value before saving.', ''],
    'pdf-to-images': ['Download one image or a ZIP of numbered pages. Each image is limited to 16 megapixels.',
      select('format','Image format',['PNG','JPG']) + select('resolution','Resolution',['144 dpi','72 dpi','216 dpi'])],
    'pdf-to-excel': ['Check the estimated columns and edit cells before saving. Values are exported as text.',
      '<button id="review" class="btn">Review tables</button><span id="review-state" role="status"></span>']
  };
  const extra = window.DocumentTools?.({mode, pdf, $, input, num, position, select, geometry, flatten,
    formFields, checkWidgets, choiceOptions, checkedTextAppearance});
  if (!extra && !tools[mode]) return null;
  const [hint, fields] = extra ? [extra.hint,extra.controls] : tools[mode];
  const excel = mode === 'pdf-to-excel';
  const images = mode === 'pdf-to-images';
  const previewable = !excel && !['edit-pdf-metadata','flatten-pdf'].includes(mode);
  const selective = ['watermark-pdf','add-text-to-pdf','overlay-pdf','crop-pdf','add-qr-code-to-pdf'].includes(mode);
  const controls = '<div class="settings" id="settings">' + fields +
    (previewable ? '<button class="btn-quiet" id="preview-output">Preview output</button>' : '') +
    '</div><p id="settings-error" role="alert"></p>';
  let api, artwork, artworkRequest = 0;
  const mb = 1000000;
  const wordingFont = ['add-text-to-pdf','watermark-pdf'].includes(mode)
    ? pdf.StandardFontEmbedder.for(mode==='watermark-pdf' ? pdf.StandardFonts.HelveticaBold : pdf.StandardFonts.Helvetica) : null;

  function validate(items) {
    const feedback = $('settings-error');
    if (feedback.dataset.selection) {
      feedback.textContent = '';
      delete feedback.dataset.selection;
    }
    extra?.validate(api.targets(items));
    const invalid = $('settings').querySelector('input:invalid');
    if (invalid) throw Error('Check ' + invalid.parentElement.textContent + '. ' + invalid.validationMessage);
    if ($('wording') && !val('wording').trim()) throw Error('Enter some text first.');
    if (wordingFont) {
      try { wordingFont.encodeText(val('wording')); }
      catch { throw Error('This font cannot display that text. Use Latin letters, numbers and basic punctuation.'); }
    }
    if ($('skip') && number('skip') >= items.length) throw Error('Leave at least one page to number.');
    if (mode === 'crop-pdf' && (number('Left') + number('Right') >= 100 || number('Top') + number('Bottom') >= 100)) {
      throw Error('Opposite edges must add up to less than 100%.');
    }
    if (mode === 'overlay-pdf' && !artwork) throw Error('Choose a PNG or JPG overlay first.');
    if (excel) Workbook.validate(items);
    // A page move or Undo can resolve a preview error without an input event.
    if (extra) feedback.textContent = '';
  }

  function init(context) {
    api = context;
    extra?.init?.(api);
    $('settings').oninput = () => {
      delete $('settings-error').dataset.selection;
      $('settings-error').textContent = '';
      api.updateExport();
    };
    if (previewable) $('preview-output').onclick = () => preview();
    if ($('view-original')) $('view-original').onclick = () => preview(true);
    if (excel) Workbook.init(api);
    if ($('clear-info')) $('clear-info').onclick = () => {
      for (const key of metadata) $(key).value = '';
      api.updateExport();
    };
    if ($('art')) $('art').onchange = async () => {
      const token = ++artworkRequest;
      artwork = null;
      api.updateExport();
      const file = $('art').files[0];
      if (!file) return;
      try {
        const bytes = await imageBytes(file, true);
        if (token === artworkRequest) artwork = bytes;
      } catch (error) {
        if (token === artworkRequest) {
          delete $('settings-error').dataset.selection;
          $('settings-error').textContent = error.message;
        }
      }
      api.updateExport();
    };
  }
  function reset() {
    ++artworkRequest;
    artwork = null;
    if (excel) Workbook.reset();
    for (const field of $('settings').querySelectorAll('input,select')) {
      if (field.tagName === 'SELECT') field.selectedIndex = 0;
      else field.value = field.defaultValue;
    }
    $('settings-error').textContent = '';
    extra?.reset?.();
  }
  function opened(doc, sample) {
    extra?.opened?.(doc, sample);
    if (mode === 'edit-pdf-metadata') {
      for (const key of metadata) {
        try { $(key).value = doc['get' + key]() || ''; } catch { $(key).value = ''; }
      }
    }
    if (mode === 'overlay-pdf') {
      $('position').value = 'Top right';
      if (sample) artwork = sampleCanvas('Sample', 320, 100).toDataURL();
    }
  }

  function sampleCanvas(label, w, h) {
    const canvas = document.createElement('canvas');
    canvas.width = w; canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#274fdb';
    ctx.fillRect(0, 0, w, 100);
    ctx.font = 'bold 32px sans-serif';
    ctx.fillStyle = '#ffffff';
    ctx.fillText(label, 30, 62);
    ctx.fillStyle = '#b9c9ed';
    for (let i = 150; i < h - 60; i += 60) ctx.fillRect(30, i, w * .72, 12);
    return canvas;
  }
  const encode = (canvas, type) => new Promise((resolve, reject) => canvas.toBlob(
    blob => blob ? resolve(blob) : reject(Error('Cannot encode this image. Try a smaller size.')), type, .94));
  async function sample() {
    if (mode === 'images-to-pdf') {
      const result = [];
      for (const label of ['Receipt','Invoice']) {
        result.push(new File([await encode(sampleCanvas(label, 520, 660), 'image/png')], label + '.png', {type:'image/png'}));
      }
      return result;
    }
    const doc = await pdf.PDFDocument.create();
    doc.setTitle('Sample quarterly statement');
    doc.setAuthor('Example office');
    const page = doc.addPage([500,640]);
    if (mode === 'flatten-pdf') {
      page.drawText('Reference', {x: 40, y: 565});
      const field = doc.getForm().createTextField('Reference');
      field.setText('Invoice 001');
      field.addToPage(page, {x: 40, y: 500, width: 260, height: 46});
    } else {
      const rows = [['Invoice','Description','Amount'],['001','Printing','1,200.00'],['002','Delivery','140.00']];
      rows.forEach((row, r) => row.forEach((text, c) => page.drawText(text, {x: 40 + 155*c, y: 560 - r*48, size: 16})));
    }
    return [new File([await doc.save()], 'sample.pdf', {type:'application/pdf'})];
  }

  async function imageBytes(file, overlay) {
    if (file.size > 12 * mb && overlay) throw Error('Choose an overlay under 12 MB.');
    const sig = new Uint8Array(await file.slice(0,12).arrayBuffer());
    const webp = String.fromCharCode(...sig.slice(8,12)) === 'WEBP';
    if (!(sig[0] === 255 && sig[1] === 216 || sig[0] === 137 && sig[1] === 80 || !overlay && webp)) {
      throw Error(overlay ? 'Choose a PNG or JPG.' : 'Choose JPG, PNG or WebP images.');
    }
    const bitmap = await createImageBitmap(file, {imageOrientation: 'from-image'}).catch(() => { throw Error('Cannot read this picture. Choose a different image.'); });
    const canvas = document.createElement('canvas');
    try {
      if (bitmap.width * bitmap.height > 24 * mb) throw Error('Choose images up to 24 megapixels each.');
      const factor = Math.min(1, 3200 / Math.max(bitmap.width, bitmap.height));
      canvas.width = Math.max(1, Math.round(bitmap.width * factor));
      canvas.height = Math.max(1, Math.round(bitmap.height * factor));
      const ctx = canvas.getContext('2d');
      if (!overlay) {
        ctx.fillStyle = 'white';
        ctx.fillRect(0,0,canvas.width,canvas.height);
      }
      ctx.drawImage(bitmap,0,0,canvas.width,canvas.height);
      const blob = await encode(canvas, overlay ? 'image/png' : 'image/jpeg');
      if (blob.size > 20 * mb) throw Error('Choose a smaller image.');
      return new Uint8Array(await blob.arrayBuffer());
    } finally {
      bitmap.close();
      canvas.width = canvas.height = 0;
    }
  }
  async function picturePDF(file) {
    const doc = await pdf.PDFDocument.create();
    const image = await doc.embedJpg(await imageBytes(file, false));
    const {width, height} = image.scale(.75);
    const page = doc.addPage([width, height]);
    page.drawImage(image, {x:0,y:0,width,height});
    return new File([await doc.save()], file.name, {type:'application/pdf'});
  }
  function checkButtonStates(field, widgets) {
    // pdf-lib otherwise substitutes Off when a field value has no matching drawing.
    const off = pdf.PDFName.of('Off');
    const value = field.acroField.V() ?? off;
    if (!(value instanceof pdf.PDFName)) throw Error();
    let matched = false;
    let checkboxMark;
    for (const widget of widgets) {
      const drawings = widget.getAppearances()?.normal;
      if (!(drawings instanceof pdf.PDFDict)) throw Error();
      const marks = drawings.keys().filter(k=>k!==off);
      if (marks.length!==1 || !(drawings.get(marks[0]) instanceof pdf.PDFRef) ||
          !(drawings.lookup(marks[0]) instanceof pdf.PDFStream)) throw Error();
      if (field instanceof pdf.PDFCheckBox) {
        // One checkbox cannot encode distinct answers such as Yes and No.
        if (checkboxMark && checkboxMark!==marks[0]) {
          const error = Error('Cannot preserve the distinct answers for “'+field.getName()+'” with one checkbox. Use the original PDF editor.');
          error.code = 'DISTINCT_CHECKBOX_ANSWERS';
          throw error;
        }
        checkboxMark = marks[0];
      }
      const state = drawings.has(value) ? value : off;
      // A missing inactive drawing can be rebuilt. Never infer an active mark.
      if ((widget.getAppearanceState() ?? off) !== state) throw Error();
      if (state !== off || drawings.has(off)) {
        if (!(drawings.get(state) instanceof pdf.PDFRef) ||
            !(drawings.lookup(state) instanceof pdf.PDFStream)) throw Error();
      }
      if (!widget.getAppearanceState()) widget.setAppearanceState(off);
      if (state === value) matched = true;
    }
    // Other options in a radio group legitimately use Off.
    if (!matched) throw Error();
  }

  function choiceOptions(field) {
    return field.acroField.getOptions().map(({value,display})=>({
      code:value.decodeText(), label:(display || value).decodeText()
    }));
  }
  function checkedTextAppearance(field, widget, font) {
    const list = field instanceof pdf.PDFOptionList;
    const dropdown = field instanceof pdf.PDFDropdown;
    if (list || dropdown) {
      // Keep /V as the export code. Only the drawing provider sees display text.
      const options = new Map(choiceOptions(field).map(o=>[o.code,o.label]));
      const labels = field.getSelected().map(code=>options.get(code) ?? code);
      field = Object.create(field, {getSelected:{value:()=>labels}});
    }
    const draw = list ? pdf.defaultOptionListAppearanceProvider :
      dropdown ? pdf.defaultDropdownAppearanceProvider : pdf.defaultTextFieldAppearanceProvider;
    const ops = draw(field, widget, font);
    if (list) {
      // pdf-lib can leave a borderless outline unpainted. Restoring graphics
      // state does not clear the current path, so the highlight fills it too.
      const {ClosePath,PopGraphicsState} = pdf.PDFOperatorNames;
      const end = ops.findIndex((op,i)=>op.name===PopGraphicsState && ops[i-1]?.name===ClosePath);
      if (end>=0) ops.splice(end,0,pdf.endPath());
    }
    const choices = list ? field.getOptions() : [];
    if (list && field.isSorted()) choices.sort();
    if (dropdown && field.getSelected().length > 1) throw Error();
    const text = list ? choices.join('\n') : dropdown ? field.getSelected()[0] : field.getText();
    if (!text) return ops;
    // Measure the generated font size, including auto-sized and per-widget overrides.
    const size = ops.find(op => op.name === pdf.PDFOperatorNames.SetFontAndSize)?.args[1].asNumber();
    const angle = widget.getAppearanceCharacteristics()?.getRotation() || 0;
    const rect = pdf.adjustDimsForRotation(widget.getRectangle(), angle);
    const combed = field.isCombed?.();
    const inset = (widget.getBorderStyle()?.getWidth() || 0) + (combed ? 0 : 1);
    const bounds = {x:0, y:0, width:rect.width - 2*inset, height:rect.height - 2*inset};
    if (!(size > 0 && bounds.width > 0 && bounds.height > 0)) throw Error();
    const spec = {font, fontSize:size, bounds, alignment:field.getAlignment?.() ?? pdf.TextAlignment.Left};
    const layout = list || field.isMultiline?.() ? pdf.layoutMultilineText(text, spec)
      : combed ? pdf.layoutCombedText(text, {...spec, cellCount:field.getMaxLength()})
      : pdf.layoutSinglelineText(text, spec);
    // Each option needs its own highlightable line, including unselected choices.
    if (list && (layout.lines.length !== choices.length ||
        choices.some((choice,i) => choice !== layout.lines[i].text) ||
        field.getSelected().some(choice => !choices.includes(choice)))) {
      throw Error('Field overflow');
    }
    if (layout.bounds.width > bounds.width + 0.01 || layout.bounds.height > bounds.height + 0.01) {
      throw Error('Field overflow');
    }
    return ops;
  }

  function formFields(doc, form) {
    if (!form || form.has(pdf.PDFName.of('XFA')) || doc.catalog.has(pdf.PDFName.of('Perms'))) {
      throw Error('Choose an unsigned AcroForm PDF without XFA.');
    }
    const key = pdf.PDFName.of;
    const hasActions = dict => {
      const aa = dict.lookup(key('AA'));
      return aa && (!(aa instanceof pdf.PDFDict) || aa.keys().length>0);
    };
    // Plain destinations and single navigation links do not modify answers.
    // Reject action chains rather than trying to evaluate their effects.
    function checkNavigation(action, allowUri=false) {
      if (!action || action instanceof pdf.PDFArray || action instanceof pdf.PDFName ||
          action instanceof pdf.PDFString || action instanceof pdf.PDFHexString) return;
      if (action instanceof pdf.PDFDict && !action.has(key('Next'))) {
        const type = action.lookup(key('S'));
        if (type===key('GoTo') || (allowUri && type===key('URI'))) return;
      }
      throw Error('This form uses interactive actions. Use the original PDF editor to verify the result.');
    }
    const names = doc.catalog.lookup(key('Names'));
    if (hasActions(doc.catalog) || (names instanceof pdf.PDFDict && names.has(key('JavaScript')))) {
      throw Error('This form uses interactive document actions. Use the original PDF editor to verify the result.');
    }
    checkNavigation(doc.catalog.lookup(key('OpenAction')));
    const fields = doc.getForm().getFields();
    if (!fields.length || fields.some(field => field instanceof pdf.PDFSignature)) {
      throw Error('Choose a form with editable fields and no signature fields.');
    }
    const order = form.lookup(pdf.PDFName.of('CO'));
    function checkActions(node,field) {
      if (node.dict.has(key('A'))) {
        throw Error('The field “'+field.getName()+'” uses interactive actions. Use the original PDF editor to verify the result.');
      }
      const actions = node.dict.lookup(pdf.PDFName.of('AA'));
      if (!actions) return;
      if (!(actions instanceof pdf.PDFDict)) throw Error('Cannot read the field actions. Use the original PDF editor.');
      if (actions.has(pdf.PDFName.of('C'))) {
        throw Error('This form uses calculated fields. Use the original PDF editor to recalculate and verify totals before saving.');
      }
      if (actions.has(pdf.PDFName.of('F')) || actions.has(pdf.PDFName.of('K'))) {
        throw Error('The field “'+field.getName()+'” uses custom formatting or input rules. Use the original PDF editor to preserve displayed values.');
      }
      if (actions.keys().length) {
        throw Error('The field “'+field.getName()+'” uses interactive actions. Use the original PDF editor to verify the result.');
      }
    }
    if (order && (!(order instanceof pdf.PDFArray) || order.size())) {
      throw Error('This form uses calculated fields. Use the original PDF editor to recalculate and verify totals before saving.');
    }
    // A field and a widget may share one dictionary. A separate child widget
    // must not override the field value that we show and subsequently update.
    const listed = new Set();
    const isText = value => value instanceof pdf.PDFString || value instanceof pdf.PDFHexString;
    for (const field of fields) {
      const terminal = field.acroField.dict;
      field.acroField.ascend(node=>{
        checkActions(node,field);
        if (node.dict!==terminal && (node.dict.has(key('V')) || node.dict.has(key('RV')))) {
          throw Error('The field “'+field.getName()+'” has a parent value that could return after clearing. Use the original PDF editor.');
        }
      });
      const value = field.acroField.V();
      if (field instanceof pdf.PDFTextField) {
        // pdf-lib reads MaxLen only on the terminal field. Resolve the nearest
        // definition for the editor, comb layout and editable output alike.
        const max = key('MaxLen');
        const limit = doc.context.lookup(field.acroField.getInheritableAttribute(max));
        if (limit) {
          const length = limit.asNumber?.();
          if (!Number.isSafeInteger(length) || length<=0) throw Error('Invalid character limit for “'+field.getName()+'”. Use the original PDF editor.');
          terminal.set(max,limit);
        }
      }
      const choice = field instanceof pdf.PDFDropdown || field instanceof pdf.PDFOptionList;
      const textList = choice && value instanceof pdf.PDFArray && value.asArray().every(v=>isText(doc.context.lookup(v)));
      if (value && (value instanceof pdf.PDFStream ||
          ((field instanceof pdf.PDFTextField || choice) && !isText(value) && !textList))) {
        throw Error('The value of “'+field.getName()+'” uses unsupported storage. Open this form in the original PDF editor.');
      }
      for (const widget of field.acroField.getWidgets()) {
        checkActions(widget,field);
        if (widget.dict!==field.acroField.dict &&
            ['V','RV'].some(k=>widget.dict.has(pdf.PDFName.of(k)))) {
          throw Error('The field “'+field.getName()+'” has potentially conflicting values. Check it in the original PDF editor.');
        }
        if (widget.dict!==terminal && widget.dict.has(key('Ff')) &&
            widget.dict.lookup(key('Ff'))?.asNumber?.()!==(field.acroField.Ff()?.asNumber() ?? 0)) {
          throw Error('The field “'+field.getName()+'” has conflicting editing permissions. Use the original PDF editor.');
        }
        if (listed.has(widget.dict)) throw Error('This form shares a widget between fields. Use the original PDF editor.');
        listed.add(widget.dict);
      }
    }
    // An unregistered widget can display a value that never appears in the
    // editor. Refuse the input before either copying or removing that widget.
    for (const page of doc.getPages()) {
      if (hasActions(page.node) || page.node.has(key('PresSteps'))) {
        throw Error('This form uses interactive page actions. Use the original PDF editor to verify the result.');
      }
      for (const ref of page.node.Annots()?.asArray() || []) {
        const annotation = doc.context.lookup(ref);
        if (!(annotation instanceof pdf.PDFDict)) continue;
        if (annotation.lookup(key('Subtype'))!==key('Widget')) {
          if (hasActions(annotation)) throw Error('This form uses interactive annotation actions. Use the original PDF editor.');
          checkNavigation(annotation.lookup(key('A')),true);
          continue;
        }
        if (!listed.delete(annotation)) {
          throw Error('This PDF has an unlisted form field. Open it in the original PDF editor to verify every value.');
        }
        if (annotation.has(key('P')) && annotation.lookup(key('P'))!==page.node) {
          throw Error('A field points to the wrong page. Open this form in the original PDF editor.');
        }
      }
    }
    if (listed.size) throw Error('A form field is missing from the page list. Use the original PDF editor.');
    return fields;
  }
  function checkWidgets(field) {
    const widgets = field.acroField.getWidgets();
    const hidden = pdf.AnnotationFlags.Hidden | pdf.AnnotationFlags.NoView | pdf.AnnotationFlags.Invisible;
    if (!widgets.length || widgets.some(w => (w.getFlags() & hidden) ||
        w.getRectangle().width <= 0 || w.getRectangle().height <= 0)) throw Error();
    if (field instanceof pdf.PDFCheckBox || field instanceof pdf.PDFRadioGroup) checkButtonStates(field, widgets);
    return widgets;
  }
  async function flatten(doc, form, name, editable = false) {
    const fields = formFields(doc, form);
    for (const field of fields) {
      if (!(field instanceof pdf.PDFTextField)) continue;
      const limit = field.getMaxLength();
      if (limit && field.getText()?.length>limit) throw Error(field.getName()+' allows up to '+limit+' characters.');
    }
    try {
      // A saved appearance can predate the value, even without NeedAppearances.
      // Rebuild value-bearing text fields before discarding their editable data.
      const acro = doc.getForm();
      for (const field of fields) {
        const widgets = checkWidgets(field);
        if (editable) {
          // A reader's Reset action must never bring back a previous entry.
          field.acroField.ascend(node=>{
            node.dict.delete(pdf.PDFName.of('DV'));
            node.dict.delete(pdf.PDFName.of('RV'));
          });
          for (const widget of widgets) widget.dict.delete(pdf.PDFName.of('DV'));
        }
        if (field instanceof pdf.PDFTextField) {
          if (field.isPassword() || field.isRichFormatted() || field.isFileSelector()) throw Error();
          field.updateAppearances(acro.getDefaultFont(), checkedTextAppearance);
        } else if (field instanceof pdf.PDFCheckBox || field instanceof pdf.PDFRadioGroup) {
          // A valid state name can point to a blank or stale drawing. Rebuild the
          // marks from validated values and check that the on-state keys survived.
          field.defaultUpdateAppearances();
          checkButtonStates(field, widgets);
        } else if (field instanceof pdf.PDFDropdown || field instanceof pdf.PDFOptionList) {
          // Discard stale indices only for unambiguous single-choice fields.
          if (!field.isMultiselect() && field.getSelected().length<=1) {
            const dict = field.acroField.dict;
            dict.delete(pdf.PDFName.of('I'));
            if (field.getSelected()[0]==='') dict.delete(pdf.PDFName.of('V'));
          }
          field.updateAppearances(acro.getDefaultFont(), checkedTextAppearance);
        }
      }
      form.delete(pdf.PDFName.of('NeedAppearances'));
      if (editable) return doc;
      acro.flatten({updateFieldAppearances:false});
      // Some forms leave page annotations pointing to deleted widget objects.
      // Remove those references before copying the flattened pages into a new file.
      for (const page of doc.getPages()) {
        const annotations = page.node.Annots();
        if (!annotations) continue;
        for (let i = annotations.size() - 1; i >= 0; i--) {
          const annotation = doc.context.lookup(annotations.get(i));
          if (!annotation || annotation.get(pdf.PDFName.of('Subtype')) === pdf.PDFName.of('Widget')) {
            annotations.remove(i);
          }
        }
      }
      return new File([await doc.save()], name, {type:'application/pdf'});
    } catch (error) {
      if (error.code === 'DISTINCT_CHECKBOX_ANSWERS') throw error;
      if (error.message === 'Field overflow') throw Error('Text does not fit in a form field. Enlarge the field or reduce the font size in the original PDF editor.');
      throw Error('Could not preserve the form values. Check the field types, fonts and selected options in the original PDF editor.');
    }
  }

  // Map upright visual coordinates into the PDF's unrotated crop box.
  function geometry(page) {
    const {x,y,width:w,height:h} = page.getCropBox();
    const angle = (page.getRotation().angle % 360 + 360) % 360;
    const matrix = {
      0: [1,0,0,1,x,y], 90: [0,1,-1,0,x+w,y],
      180: [-1,0,0,-1,x+w,y+h], 270: [0,-1,1,0,x,y+h]
    }[angle];
    if (!matrix || !(w > 0 && h > 0)) throw Error('Unsupported page rotation or page size.');
    return {matrix, angle, width: angle % 180 ? h : w, height: angle % 180 ? w : h};
  }
  function crop(page, {angle}) {
    const {x,y,width,height} = page.getCropBox();
    const margins = edges.map(edge => number(edge) / 100);
    const [top,right,bottom,left] = margins.slice(angle / 90).concat(margins.slice(0, angle / 90));
    page.setCropBox(x + left*width, y + bottom*height, width*(1-left-right), height*(1-top-bottom));
  }
  function resize(page) {
    const {x,y,width,height} = page.getCropBox();
    const margin = number('margin') * 72 / 25.4;
    const same = val('paper') === 'Match image';
    let [w,h] = same ? [width + 2*margin, height + 2*margin] : pdf.PageSizes[val('paper')];
    if (!same && width > height) [w,h] = [h,w];
    const factor = Math.min((w - 2*margin)/width, (h - 2*margin)/height);
    // Clip to the old crop box before adding margins, including previously cropped files.
    page.node.normalize();
    const stream = page.node.Contents();
    if (stream) {
      const before = page.doc.context.contentStream([
        pdf.pushGraphicsState(),
        pdf.concatTransformationMatrix(factor,0,0,factor,(w-width*factor)/2-x*factor,(h-height*factor)/2-y*factor),
        pdf.rectangle(x,y,width,height), pdf.clip(), pdf.endPath()
      ]);
      stream.insert(0, page.doc.context.register(before));
      stream.push(page.doc.context.register(page.doc.context.contentStream([pdf.popGraphicsState()])));
    }
    page.node.delete(pdf.PDFName.of('Annots'));
    for (const key of ['MediaBox','CropBox','BleedBox','TrimBox','ArtBox']) page['set'+key](0,0,w,h);
  }
  function place(width, height, w, h, margin) {
    const pos = val('position');
    return {
      x: pos.endsWith('left') ? margin : pos.endsWith('right') ? width-w-margin : (width-w)/2,
      y: pos.startsWith('Top') ? height-h-margin : pos.startsWith('Bottom') ? margin : (height-h)/2
    };
  }
  function drawLabel(page, {width, height}, font, index, count) {
    const numbered = mode === 'add-page-numbers';
    const watermark = mode === 'watermark-pdf';
    const margin = Math.min(18, width/12, height/12);
    let text;
    if (numbered) {
      if (index < number('skip')) return;
      const n = index - number('skip') + number('start');
      const end = count - number('skip') + number('start') - 1;
      text = [String(n),'Page ' + n,n + ' of ' + end][$('pattern').selectedIndex];
    } else text = val('wording').trim();
    const angle = watermark && !$('tilt').selectedIndex ? Math.PI/6 : 0;
    const cos = Math.cos(angle), sin = Math.sin(angle);
    let units;
    try { units = font.widthOfTextAtSize(text, 1); }
    catch { throw Error('This font cannot display that text. Use Latin letters, numbers and basic punctuation.'); }
    const size = Math.min(number('font-size'), (width-2*margin)/(units*cos+sin), (height-2*margin)/(units*sin+cos));
    const w = size * units, h = size * .78;
    const point = watermark ? {x:(width-w*cos+h*sin)/2, y:(height-w*sin-h*cos)/2} : place(width,height,w,h,margin);
    const rgb = numbered ? [30,36,48] : val('colour').slice(1).match(/../g).map(x => parseInt(x,16));
    page.drawText(text, {...point, size, font, color: pdf.rgb(...rgb.map(c => c/255)),
      rotate: pdf.degrees(angle * 180 / Math.PI), opacity: watermark ? number('opacity') / 100 : 1});
  }
  async function prepare(doc, indices, count, items) {
    if (extra) return extra.prepare(doc, indices, items);
    if (mode === 'edit-pdf-metadata') {
      for (const key of metadata) {
        const value = val(key).trim();
        if (value) doc['set'+key](key === 'Keywords' ? [value] : value);
      }
      return;
    }
    if (mode === 'flatten-pdf') return;
    const image = artwork ? await doc.embedPng(artwork) : null;
    const font = $('font-size') ? await doc.embedFont(mode === 'watermark-pdf' ? pdf.StandardFonts.HelveticaBold : pdf.StandardFonts.Helvetica) : null;
    doc.getPages().forEach((page,i) => {
      if (indices[i] < 0) return;
      const geo = geometry(page);
      if (mode === 'crop-pdf') return crop(page, geo);
      if ($('paper')) return resize(page);
      page.pushOperators(pdf.pushGraphicsState(), pdf.concatTransformationMatrix(...geo.matrix));
      if (image) {
        const margin = Math.min(18, geo.width * (100-number('width')) / 200, geo.height/10);
        const {width,height} = image.scaleToFit(geo.width * number('width') / 100, geo.height - 2*margin);
        const pos = place(geo.width,geo.height,width,height,margin);
        page.drawImage(image, {...pos, width, height, opacity: number('opacity')/100});
      } else drawLabel(page, geo, font, indices[i], count);
      page.pushOperators(pdf.popGraphicsState());
    });
  }

  async function render(page, rotation, scale) {
    const viewport = page.getViewport({scale, rotation});
    const factor = Math.min(1, Math.sqrt(16000000/(viewport.width*viewport.height)), 8192/Math.max(viewport.width,viewport.height));
    const fitted = page.getViewport({scale: factor*scale, rotation});
    const canvas = document.createElement('canvas');
    canvas.width = Math.ceil(fitted.width);
    canvas.height = Math.ceil(fitted.height);
    try {
      await page.render({canvasContext: canvas.getContext('2d'), viewport: fitted}).promise;
      return canvas;
    } catch (error) {
      canvas.width = canvas.height = 0;
      throw error;
    }
  }
  async function imageOf(item) {
    let page, canvas;
    try {
      page = await api.getPreview(item);
      const angle = (page.rotate + item.angle) % 360;
      const scale = parseInt(val('resolution'),10)/72;
      canvas = await render(page, angle, scale);
      return await encode(canvas, val('format') === 'PNG' ? 'image/png' : 'image/jpeg');
    } catch {
      throw Error('File '+item.source.number+' · '+item.source.file.name+' · Page '+(item.index+1)+' could not be rendered completely. Check the original for damaged or unsupported content, or ask the sender for a fresh PDF.');
    } finally {
      if (canvas) canvas.width = canvas.height = 0;
      page?.cleanup();
    }
  }
  async function exportImages(items) {
    const files = {};
    let total = 0;
    const ext = val('format').toLowerCase();
    for (const [i,item] of items.entries()) {
      $('result').textContent = 'Rendering image ' + (i+1) + ' of ' + items.length + '…';
      const blob = await imageOf(item);
      const name = 'page-' + String(i+1).padStart(3,'0') + '.' + ext;
      total += blob.size;
      if (total > 100*mb) throw RangeError();
      if (items.length === 1) return {name, blob};
      files[name] = new Uint8Array(await blob.arrayBuffer());
    }
    return {name: 'pages.zip', blob: new Blob([fflate.zipSync(files, {level:0})], {type:'application/zip'})};
  }

  // Indexed bundles and forms depend on the complete document. Reuse their
  // generated copy for the life of the preview, rendering one page at a time.
  async function preview(original = false) {
    const dialog = document.createElement('dialog');
    dialog.className = 'output-preview';
    dialog.setAttribute('aria-label', original ? 'Original form' : 'Output preview');
    dialog.innerHTML = '<div><button class="btn-quiet">Previous</button><strong></strong><button class="btn-quiet">Next</button><button class="btn">Close</button></div><section></section>';
    const [prev,next,close] = dialog.querySelectorAll('button');
    const content = dialog.querySelector('section');
    let index = 0;
    let items, complete;
    const length = () => complete?.numPages || items.length;
    async function show() {
      prev.disabled = next.disabled = true;
      dialog.querySelector('strong').textContent = (index+1) + ' of ' + length();
      content.textContent = 'Rendering…';
      let doc;
      try {
        let canvas;
        if (images) {
          const bitmap = await createImageBitmap(await imageOf(items[index]));
          canvas = document.createElement('canvas');
          canvas.width = bitmap.width; canvas.height = bitmap.height;
          canvas.getContext('2d').drawImage(bitmap,0,0);
          bitmap.close();
        } else {
          if (extra?.wholeDocument) {
            if (!complete) {
              complete = await api.previewDocument(original ? items[0].source.file : new Blob([await api.build(items)]));
              if (!dialog.open) { await complete.destroy(); return; }
              dialog.querySelector('strong').textContent = '1 of ' + length();
            }
          } else {
            doc = await api.previewDocument(new Blob([await api.build(items, index)]));
          }
          const page = complete ? await complete.getPage(index+1) : await doc.getPage(1);
          const view = page.getViewport({scale:1});
          canvas = await render(page, page.rotate, 1400 / Math.max(view.width,view.height));
        }
        content.replaceChildren(canvas);
      } catch (err) {
        content.textContent = err.message || 'Preview unavailable.';
      } finally {
        await doc?.destroy();
        prev.disabled = index === 0;
        next.disabled = index === length()-1 || (extra?.wholeDocument && !complete);
      }
    }
    try {
      items = api.items();
      if (!original) {
        validate(items);
        $('settings-error').textContent = '';
      }
    } catch (err) {
      if (!items) $('settings-error').dataset.selection = 'true';
      $('settings-error').textContent = err.message;
      return;
    }
    document.body.append(dialog);
    dialog.onclose = () => {
      complete?.destroy();
      dialog.remove();
      api.lock(false);
      $(original ? 'view-original' : 'preview-output').focus();
    };
    close.onclick = () => dialog.close();
    prev.onclick = () => { index--; show(); };
    next.onclick = () => { index++; show(); };
    api.lock(true);
    dialog.showModal();
    await show();
  }
  const downloadLabel = count => 'Download ' + (images ? (count > 1 ? 'ZIP' : val('format')) : excel ? 'XLSX' : 'PDF');
  return {
    init, opened, controls, hint, selective, reset, validate, downloadLabel, picturePDF, flatten, prepare,
    wholeDocument: extra?.wholeDocument, single:extra?.single, checkForm:extra?.checkForm, fill:extra?.fill,
    structure:extra?.structure, summary:extra?.summary,
    sample: extra?.sample || (['images-to-pdf','edit-pdf-metadata','flatten-pdf','pdf-to-excel'].includes(mode) ? sample : null),
    convert: excel ? Workbook.convert : images ? exportImages : null
  };
})();
