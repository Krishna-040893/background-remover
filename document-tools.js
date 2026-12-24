'use strict';

// Loaded only by the advanced document pages. Session data stays in memory.
window.DocumentTools = ({mode,pdf,$,input,num,position,select,geometry,flatten,formFields,checkWidgets,
  choiceOptions,checkedTextAppearance}) => {
  const element = (tag, text, cls) => {
    const el = document.createElement(tag);
    if (text != null) el.textContent = text;
    if (cls) el.className = cls;
    return el;
  };
  const name = pdf.PDFName.of;
  const colour = pdf.rgb(.12,.16,.25);
  const blue = pdf.rgb(.12,.28,.8);
  const muted = pdf.rgb(.31,.36,.46);
  const count = (n,what) => n+' '+what+(n===1?'':'s');
  const regular = pdf.StandardFontEmbedder.for(pdf.StandardFonts.Helvetica);
  const boldFace = pdf.StandardFontEmbedder.for(pdf.StandardFonts.HelveticaBold);

  function printable(text, title) {
    for (const ch of text) {
      if (ch !== '\n' && ch !== '\r' && !regular.encoding.canEncodeUnicodeCodePoint(ch.codePointAt(0))) {
        throw Error(title+' contains “'+ch+'”, which the PDF font cannot display. '+
          (ch==='₹' ? 'Use Rs if appropriate, or use the original editor.' : 'Use the original editor to keep this character.'));
      }
    }
  }

  if (mode === 'add-qr-code-to-pdf') {
    let code;
    function update() {
      const data = $('qr-text').value;
      const canvas = $('qr-image');
      const status = $('qr-size');
      code = null;
      canvas.hidden = true;
      status.textContent = '';
      if (!data.trim()) return;
      const bytes = new TextEncoder().encode(data).length;
      status.textContent = bytes+' / 240 bytes';
      if (bytes > 240 || !window.PaperQR) return;
      const {modules} = PaperQR.create(data,{errorCorrectionLevel:'M'});
      if (data.trim()!==data) status.textContent += ' · Includes leading or trailing whitespace.';
      if ($('qr-width').valueAsNumber/(modules.size+8)<0.5) {
        status.textContent += ' · Dense code. Try at least '+Math.ceil((modules.size+8)/2)+' mm and scan a printed copy.';
      }
      const unit = 8;
      canvas.width = canvas.height = (modules.size+8)*unit;
      const ctx = canvas.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0,0,canvas.width,canvas.height);
      ctx.fillStyle = '#000';
      for (let y=0; y<modules.size; y++) for (let x=0; x<modules.size; x++) {
        if (modules.get(y,x)) ctx.fillRect((x+4)*unit,(y+4)*unit,unit,unit);
      }
      canvas.hidden = false;
      code = canvas;
    }
    function placement(page) {
      const scale = page.node.lookup(name('UserUnit'));
      const unit = scale === undefined ? 1 : scale.asNumber?.();
      if (!Number.isFinite(unit) || unit<=0) throw Error('This page has an invalid physical scale. Use a PDF with standard page units.');
      const size = $('qr-width').valueAsNumber * 72 / 25.4 / unit;
      const inset = 18 / unit;
      const {width,height} = page.getCropBox();
      if (Math.min(width,height)<size+2*inset) throw Error('This code is too large for a page. Reduce its size or change the selection.');
      return {size,inset};
    }
    return {
      hint:'Encode a link or reference. Check the scan and placement before sharing.',
      controls:'<div class="qr-entry"><label>Link or text<textarea id="qr-text" rows="2" required placeholder="https://example.com/document" spellcheck="false" autocomplete="off" aria-describedby="qr-size"></textarea></label><small id="qr-size" role="status"></small></div>'+
        '<canvas role="img" aria-label="QR code preview" id="qr-image" hidden></canvas>'+position+num('qr-width','Size (mm)',32,20,85),
      init() { $('qr-text').oninput = $('qr-width').oninput = update; },
      opened(doc,sample) {
        $('position').value = 'Bottom right';
        $('qr-text').value = sample ? 'https://removepaper.com/tools/' : '';
        update();
      },
      reset() { $('qr-text').value = ''; $('qr-image').width = 0; update(); },
      validate(items) {
        if (!window.PaperQR) throw Error('The QR encoder could not load. Reopen the page.');
        if (!code) throw Error('Enter a link or text of up to 240 UTF-8 bytes.');
        if ($('qr-width').validity.valid) {
          for (const item of items) placement(item.source.doc.getPage(item.index));
        }
      },
      async prepare(doc,indices) {
        const stamp = await doc.embedPng(code.toDataURL('image/png'));
        const pos = $('position').value;
        doc.getPages().forEach((page,i) => {
          if (indices[i]<0) return;
          const {matrix,width,height} = geometry(page);
          const {size,inset} = placement(page);
          const x = pos.endsWith('left') ? inset : pos.endsWith('right') ? width-size-inset : (width-size)/2;
          const y = pos.startsWith('Top') ? height-size-inset : pos.startsWith('Bottom') ? inset : (height-size)/2;
          page.pushOperators(pdf.pushGraphicsState(),pdf.concatTransformationMatrix(...matrix));
          page.drawImage(stamp,{x,y,width:size,height:size});
          page.pushOperators(pdf.popGraphicsState());
        });
      }
    };
  }

  if (mode === 'fill-pdf-form') {
    let controls = [];
    const pending = new WeakMap();
    const type = field => {
      if (field instanceof pdf.PDFTextField && !field.isPassword() && !field.isRichFormatted() && !field.isFileSelector()) {
        return field.isMultiline() ? 'textarea' : 'text';
      }
      if (field instanceof pdf.PDFCheckBox) return 'checkbox';
      if (field instanceof pdf.PDFRadioGroup || field instanceof pdf.PDFDropdown || field instanceof pdf.PDFOptionList) {
        if (!field.isMultiselect?.()) return 'select';
      }
      throw Error('This field type cannot be filled here. Use a form with plain text, checkboxes and single choices.');
    };
    function checkForm(doc, form) {
      const fields = formFields(doc, form);
      if (fields.length > 200) throw Error('Use a form with 200 fields or fewer.');
      if (fields.every(f=>f.isReadOnly())) throw Error('This form has no writable fields.');
      const seen = new Set();
      const entries = fields.map(field => {
        const title = field.getName();
        if (!title || seen.has(title)) throw Error('Use a PDF with distinct field names.');
        seen.add(title);
        const kind = type(field);
        let widgets;
        try { widgets = checkWidgets(field); }
        catch (error) {
          if (error.code === 'DISTINCT_CHECKBOX_ANSWERS') throw error;
          throw Error('The field “'+title+'” is hidden or has an inconsistent appearance. Check the original PDF.');
        }
        const locked = field.isReadOnly(), required = field.isRequired() && !locked;
        const label = element('label', null, 'form-entry '+kind);
        const caption = element('span',title+(required?' *':'')+(locked?' (read only)':''));
        const control = element(kind==='select' || kind==='textarea' ? kind : 'input');
        control.autocomplete = 'off';
        control.spellcheck = false;
        control.disabled = locked;
        control.required = required;
        if (kind==='checkbox') {
          control.type = 'checkbox';
          control.checked = field.isChecked();
        } else if (kind==='select') {
          const options = field instanceof pdf.PDFRadioGroup
            ? field.getOptions().map(code=>({code,label:code})) : choiceOptions(field);
          const current = field.getSelected();
          const value = Array.isArray(current) ? current[0] : current;
          const codes = new Set(options.map(o=>o.code));
          const placeholder = !(field instanceof pdf.PDFRadioGroup) && options[0]?.code==='';
          if (!options.length || options.length > 500 || codes.size!==options.length ||
              new Set(options.map(o=>o.label)).size!==options.length ||
              options.some((o,i)=>(!o.code || !o.label) && !(i===0 && placeholder)) ||
              (Array.isArray(current) && current.length>1) || (value && !codes.has(value))) {
            throw Error('The choice field “'+title+'” needs the original PDF editor.');
          }
          if (field instanceof pdf.PDFOptionList) {
            for (const o of options) printable(o.label,title);
            try {
              for (const widget of widgets) checkedTextAppearance(field,widget,doc.getForm().getDefaultFont());
            } catch {
              throw Error('The list “'+title+'” cannot fit one line per choice. Use the original PDF editor for scrollable lists or wrapping options.');
            }
          }
          control.add(new Option((placeholder && options[0].label) || 'Choose an option',''));
          for (const option of options) if (option.code) control.add(new Option(option.label, option.code));
          control.value = value || '';
          if (locked && value && field instanceof pdf.PDFDropdown) printable(control.selectedOptions[0].text,title);
        } else {
          if (kind==='textarea') control.rows = 3;
          const original = field.getText() || '';
          if (locked) printable(original,title);
          control.value = original;
          if (control.value !== original.replace(/\r\n?/g,'\n')) throw Error('A field contains unsupported line breaks.');
          // Do not use maxlength here. A long pasted value must never be silently truncated.
        }
        label.append(caption,control);
        return {control,label,title,kind,locked,dropdown:field instanceof pdf.PDFDropdown,
          initial:kind==='checkbox'?control.checked:control.value,
          limit:field instanceof pdf.PDFTextField ? field.getMaxLength() : null};
      });
      pending.set(doc,entries);
    }
    const valueOf = entry => entry.kind==='checkbox' ? entry.control.checked : entry.control.value;
    async function fill(file,copyPages) {
      const doc = await pdf.PDFDocument.load(await file.arrayBuffer(),{updateMetadata:false});
      const form = doc.getForm();
      for (const entry of controls) {
        const value = valueOf(entry);
        if (entry.locked || value===entry.initial) continue;
        const field = form.getField(entry.title);
        if (entry.kind==='checkbox') value ? field.check() : field.uncheck();
        else if (entry.kind==='select' && !(field instanceof pdf.PDFRadioGroup)) {
          // pdf-lib's select() writes the display string into /V. Retain the
          // actual option object and remove any stale selection index.
          const option = field.acroField.getOptions().find(o=>o.value.decodeText()===value);
          const dict = field.acroField.dict;
          if (value && !option) throw Error('Choose a valid option for '+entry.title+'.');
          if (value) dict.set(name('V'),option.value);
          else dict.delete(name('V'));
          dict.delete(name('I'));
        } else if (entry.kind==='select') value ? field.select(value) : field.clear();
        else field.setText(value);
      }
      const editable = $('form-format').selectedIndex===1;
      const result = await flatten(doc,doc.catalog.lookup(name('AcroForm')),file.name,editable);
      if (editable) return result;
      // Copy just the flattened pages so the static file has no field tree.
      const clean = await pdf.PDFDocument.create();
      for (const page of await copyPages(clean,doc,doc.getPageIndices())) clean.addPage(page);
      return clean;
    }
    async function sample() {
      const doc = await pdf.PDFDocument.create();
      const page = doc.addPage([540,560]);
      const form = doc.getForm();
      const label = (text,y,size=12) => page.drawText(text,{x:40,y,size,color:colour});
      label('Document request',500,25);
      label('Example office  /  Information sheet',475);
      for (const [title,y,value] of [['Organisation',425,'Example Services'],['Reference',345,'REF-001']]) {
        label(title,y);
        const field = form.createTextField(title);
        field.addToPage(page,{x:40,y:y-43,width:450,height:30});
        field.setText(value);
        field.setFontSize(13);
        field.enableRequired();
      }
      label('Period',265);
      const period = form.createDropdown('Period');
      period.addOptions(['April to June','July to September','October to December','January to March']);
      period.select('April to June');
      period.addToPage(page,{x:40,y:222,width:240,height:30});
      period.setFontSize(13);
      const box = form.createCheckBox('Include supporting documents');
      box.addToPage(page,{x:40,y:167,width:17,height:17});
      label('       Include supporting documents',171);
      return [new File([await doc.save()],'Example request.pdf',{type:'application/pdf'})];
    }
    return {
      single:true, wholeDocument:true, checkForm, fill, sample,
      hint:'Complete the fields below. An asterisk marks required entries. Preview the finished form before saving.',
      controls:'<button class="btn-quiet" id="view-original">View original</button><div id="form-fields"></div>'+select('form-format','Save as',['Flattened PDF','Editable PDF'])+
        '<button class="btn-quiet" id="restore-fields">Restore original values</button>',
      init(api) {
        $('restore-fields').onclick = () => {
          for (const e of controls) e.control[e.kind==='checkbox'?'checked':'value'] = e.initial;
          $('settings-error').textContent = '';
          api.updateExport();
        };
      },
      opened(doc) {
        controls = pending.get(doc);
        $('form-fields').replaceChildren(...controls.map(e=>e.label));
      },
      reset() { controls = []; $('form-fields').replaceChildren(); },
      validate() {
        for (const e of controls) {
          const v = valueOf(e);
          if (e.control.required && !(typeof v==='string' ? v.trim() : v)) throw Error('Complete '+e.title+'.');
          if (e.limit && v.length>e.limit) throw Error(e.title+' allows up to '+e.limit+' characters.');
          if (e.kind==='text' || e.kind==='textarea') printable(v,e.title);
          if (e.dropdown && v) printable(e.control.selectedOptions[0].text,e.title);
        }
      },
      summary(items) {
        return count(controls.length,'field')+' in '+items[0].source.file.name+' · '+
          ($('form-format').selectedIndex ? 'Recipients can change the fields. Saved defaults are removed.' : 'Field values will become page content.')+
          ' Check redrawn text and selection marks before sharing.';
      }
    };
  }

  // Both the outline and the contents page refer to the same copied page objects.
  const bundle = mode === 'pdf-bundle-builder';
  const perSheet = 18;
  let api, current = [];
  const entries = items => items.map((item,index)=>({index, title:item.heading.value.trim()})).filter(row=>row.title);
  function updateCount() {
    $('sections').textContent = count(entries(current).length,bundle?'section':'bookmark');
  }
  function structure(items) {
    current = items;
    const seen = new Set();
    items.forEach((item,i)=>{
      seen.add(item.source);
      if (!item.heading) {
        const label = element('label',null,'page-title');
        const box = element('input');
        box.autocomplete = 'off';
        box.type = 'text';
        box.placeholder = bundle ? 'Continuation page' : 'No bookmark';
        if (item.index===0 && (bundle || item.source.sample)) {
          box.value = item.source.sample ? (seen.size===1?'Quarterly report':'Invoice') : 'Section '+seen.size;
        }
        item.initialHeading = box.value;
        box.oninput = () => {
          updateCount();
          $('settings-error').textContent = '';
          api.updateExport();
        };
        label.append(element('span',bundle?'Section title':'Bookmark'),box);
        item.card.insertBefore(label,item.card.querySelector('.page-actions'));
        item.heading = box;
      }
      item.heading.setAttribute('aria-label',(bundle?'Section title':'Bookmark')+' for page '+(i+1));
    });
    updateCount();
  }
  function outline(doc, rows) {
    const context = doc.context;
    const root = context.nextRef();
    const refs = rows.map(()=>context.nextRef());
    rows.forEach(({title,page},i)=>{
      context.assign(refs[i], context.obj({
        Title:pdf.PDFHexString.fromText(title), Parent:root,
        ...(i ? {Prev:refs[i-1]} : {}), ...(i+1<rows.length ? {Next:refs[i+1]} : {}),
        Dest:[page.ref,'Fit']
      }));
    });
    context.assign(root,context.obj({Type:'Outlines',Count:refs.length,First:refs[0],Last:refs.at(-1)}));
    doc.catalog.set(name('Outlines'),root);
    doc.catalog.set(name('PageMode'),name('UseOutlines'));
  }
  // Extend the visible bottom by 30 points without painting over the source.
  // Clip the existing streams to the old crop box before enlarging the page.
  function footer(page,number,font) {
    const {x,y,width:w,height:h} = page.getCropBox();
    const {angle,width} = geometry(page);
    if (width<100) throw Error('A page is too narrow for numbering. Choose original page size.');
    page.node.normalize();
    const streams = page.node.Contents();
    if (streams) {
      const ctx = page.doc.context;
      streams.insert(0,ctx.register(ctx.contentStream([pdf.pushGraphicsState(),pdf.rectangle(x,y,w,h),pdf.clip(),pdf.endPath()])));
      streams.push(ctx.register(ctx.contentStream([pdf.popGraphicsState()])));
    }
    const box = {0:[x,y-30,w,h+30],90:[x,y,w+30,h],180:[x,y,w,h+30],270:[x-30,y,w+30,h]}[angle];
    for (const key of ['MediaBox','CropBox','TrimBox','ArtBox','BleedBox']) page['set'+key](...box);
    page.node.delete(name('Annots'));
    page.pushOperators(pdf.pushGraphicsState(),pdf.concatTransformationMatrix(...geometry(page).matrix));
    page.drawRectangle({x:0,y:0,width,height:30,color:pdf.rgb(1,1,1)});
    page.drawLine({start:{x:18,y:29},end:{x:width-18,y:29},thickness:.6,color:pdf.rgb(.84,.86,.9)});
    const text = 'Page '+number;
    page.drawText(text,{x:width-18-font.widthOfTextAtSize(text,10),y:10,font,size:10,color:muted});
    page.pushOperators(pdf.popGraphicsState());
  }
  function fitTitle(text, size, font, max) {
    let width;
    try { width = font.widthOfTextAtSize(text,1); }
    catch { throw Error('Use Latin letters, numbers and basic punctuation for printed contents titles.'); }
    size = Math.min(size,max/width);
    if (!(size>=9)) throw Error('Shorten the contents title so it fits on a line.');
    return size;
  }
  function line(page, text, x, y, size, font, color, max=500) {
    page.drawText(text,{x,y,size:fitTitle(text,size,font,max),font,color});
  }
  async function buildBundle(doc, rows, pages) {
    const title = $('bundle-title').value.trim();
    doc.setTitle(title);
    const sheets = Math.ceil(rows.length/perSheet);
    const font = await doc.embedFont(pdf.StandardFonts.Helvetica);
    const bold = await doc.embedFont(pdf.StandardFonts.HelveticaBold);
    if (!$('page-format').selectedIndex) pages.forEach((page,i)=>footer(page,sheets+i+1,font));
    let first;
    for (let n=0; n<sheets; n++) {
      const page = doc.insertPage(n,pdf.PageSizes.A4);
      first ||= page;
      const offset = n*perSheet;
      page.drawRectangle({x:46,y:781,width:24,height:4,color:blue});
      line(page,'CONTENTS     /     '+String(n+1).padStart(2,'0'),46,757,11,bold,blue);
      line(page,title,46,710,26,bold,colour);
      line(page,count(rows.length,'section')+'   /   '+count(pages.length+sheets,'page'),46,685,11,font,muted);
      line(page,'PAGE',515,685,10,bold,muted);
      rows.slice(offset,offset+perSheet).forEach((row,j)=>{
        const y = 650 - j*32;
        page.drawLine({start:{x:46,y:y+21},end:{x:549,y:y+21},thickness:.6,color:pdf.rgb(.84,.86,.9)});
        line(page,String(offset+j+1).padStart(2,'0'),46,y,10,bold,muted);
        line(page,row.title,82,y,13,font,blue,408);
        const number = String(sheets+row.index+1);
        line(page,number,548-bold.widthOfTextAtSize(number,12),y,12,bold,colour);
        const link = doc.context.obj({Type:'Annot',Subtype:'Link',Rect:[46,y-9,549,y+21],
          Border:[0,0,0],Dest:[row.page.ref,'Fit']});
        page.node.addAnnot(doc.context.register(link));
      });
      line(page,'Page '+(n+1),508,42,10,font,muted);
    }
    outline(doc,[{title:'Contents',page:first},...rows]);
  }
  return {
    wholeDocument:true, structure,
    hint:bundle ? 'Name each section on its first page. Leave continuation pages blank. Titles follow the pages as you move them.'
      : 'Enter titles below the pages you want to bookmark. Existing bookmarks are replaced. Original document properties such as author and title are omitted.',
    controls:(bundle ? input('bundle-title','Document title','Supporting documents','text','required')+
      select('page-format','Source pages',['Add a numbered footer','Keep original page size']) : '')+
      '<button class="btn-quiet" id="use-names">Use file names</button><span class="outline-count" id="sections"></span>',
    init(context) {
      api = context;
      $('use-names').onclick = () => {
        const seen = new Set();
        const changes = [];
        for (const item of current) {
          const filename = item.source.file.name.replace(/\.pdf$/i,'');
          const input = item.heading;
          // Clear only redundant automatic titles if the first page has moved.
          const after = !seen.has(item.source) ? filename :
            (input.value===item.initialHeading || input.value===filename) ? '' : input.value;
          if (input.value!==after) changes.push({input,before:input.value,after});
          seen.add(item.source);
        }
        if (changes.length) api.remember(changes);
        for (const {input,after} of changes) input.value = after;
        updateCount();
        $('settings-error').textContent = '';
        api.updateExport();
      };
    },
    validate(items) {
      const rows = entries(items);
      if (bundle && !$('bundle-title').value.trim()) throw Error('Enter a document title.');
      if (bundle && rows[0]?.index!==0) throw Error('Name the section starting on the first page.');
      if (!rows.length) throw Error('Enter a bookmark below at least one page.');
      const limit = bundle ? 70 : 160;
      if (rows.some(r=>r.title.length>limit) || (bundle && $('bundle-title').value.trim().length>limit)) {
        throw Error('Use titles of up to '+limit+' characters.');
      }
      if (bundle) {
        fitTitle($('bundle-title').value.trim(),26,boldFace,500);
        for (const row of rows) fitTitle(row.title,13,regular,408);
        if (!$('page-format').selectedIndex) {
          for (const item of items) {
            const {width,height} = item.source.doc.getPage(item.index).getCropBox();
            if (((item.original+item.angle)%180 ? height : width)<100) {
              throw Error('A page is too narrow for numbering. Choose original page size.');
            }
          }
        }
      }
    },
    summary(items) {
      const n = entries(items).length;
      if (!bundle) return count(items.length,'page')+' · '+count(n,'bookmark')+' in page order';
      const sheets = Math.ceil(n/perSheet);
      const warning = $('page-format').selectedIndex ? '' : ' · Numbered footers remove source links and annotations.';
      return count(items.length+sheets,'page')+' including '+count(sheets,'contents page')+' · '+count(n,'section')+warning;
    },
    async prepare(doc, indices, items) {
      const pages = doc.getPages().slice();
      const rows = entries(items).map(row=>({...row,page:pages[row.index]}));
      if (bundle) await buildBundle(doc,rows,pages);
      else outline(doc,rows);
    }
  };
};
