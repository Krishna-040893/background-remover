'use strict';

// Only these functions and the bundled engine run in the short-lived worker.
function optimiseWorker() {
  self.onmessage = async ({data:{buffer,preserveStreams}}) => {
    try {
      const {fs,run,verify}=await createPdfReader();
      fs.writeFile('/input.pdf',new Uint8Array(buffer));
      const input=run('--show-pages','/input.pdf');
      if (!input.ok || !input.pages) throw Error();
      const preserve=()=>run('--object-streams=generate','--stream-data=preserve','/input.pdf','/copy.pdf');
      let status=preserveStreams ? preserve() :
        run('--object-streams=generate','--recompress-flate','--compression-level=9','/input.pdf','/copy.pdf');
      if (!status.ok) throw Error();
      // qpdf can turn an empty stream into a zero-byte Deflate payload.
      // Poppler then skips the following content. Retry with original streams.
      if (!preserveStreams && new TextDecoder('latin1').decode(fs.readFile('/copy.pdf')).includes('/Length 0 /Filter /FlateDecode')) {
        status=preserve();
        if (!status.ok) throw Error();
      }
      const warning=input.warning || status.warning;
      verify('/copy.pdf',input.pages,warning);
      const bytes=fs.readFile('/copy.pdf');
      self.postMessage({bytes,warning},[bytes.buffer]);
    } catch { self.postMessage({error:true}); }
  };
}

function recogniseWorker() {
  const decode = s => Uint8Array.from(atob(s),c=>c.charCodeAt(0));
  let core, api;
  self.onmessage = async ({data:{buffer,width,height}}) => {
    try {
      if (!api) {
        core = await TesseractCore({wasmBinary:decode(wasmData),print(){},printErr(){}});
        const stream = new Blob([decode(englishData)]).stream().pipeThrough(new DecompressionStream('gzip'));
        core.FS.writeFile('/eng.traineddata',new Uint8Array(await new Response(stream).arrayBuffer()));
        api = new core.TessBaseAPI();
        if (api.Init('/','eng',1)) throw Error();
        api.SetPageSegMode(core.PSM_AUTO);
      }
      const address = core._malloc(buffer.byteLength);
      if (!address) throw Error();
      try {
        core.HEAPU8.set(new Uint8Array(buffer),address);
        api.SetImage(address,width,height,4,width*4);
        api.SetSourceResolution(220);
        if (api.Recognize(null)) throw Error();
        self.postMessage({text:api.GetUTF8Text().trim(),confidence:api.MeanTextConf()});
      } finally {
        api.Clear();
        core._free(address);
      }
    } catch { self.postMessage({error:true}); }
  };
}

(() => {
  const $ = id => document.getElementById(id);
  const tool = document.body.dataset.tool;
  const ocr = tool==='pdf-ocr', redact = tool==='redact-pdf', compress = tool==='compress-pdf';
  const desk=$('desk'), preview=$('preview'), overlay=$('marks'), link=$('download');
  const limit = ocr ? 15 : 40;
  let active, renderer;
  class Notice extends Error {}
  const check = (ok,message) => { if (!ok) throw new Notice(message); };
  const size = n => n<1000 ? n+' bytes' : n<1e6 ? (n/1000).toFixed(1)+' KB' : (n/1e6).toFixed(2)+' MB';
  function feedback(text='',error=false) {
    $('feedback').textContent=text;
    $('feedback').classList.toggle('error',error);
  }
  function clearLink() {
    if (link.hasAttribute('href')) URL.revokeObjectURL(link.href);
    link.removeAttribute('href');
    link.hidden=true;
  }
  function invalidate() {
    clearLink();
    $('result').textContent='';
  }
  function download(blob) {
    clearLink();
    link.href=URL.createObjectURL(blob);
    link.download = redact ? 'redacted.pdf' : ocr ? 'recognised-text.txt' : 'compressed.pdf';
    link.hidden=false;
  }
  function stopWorker(s) {
    s.cancel?.();
    s.worker?.terminate();
    s.worker=null;
    if (s.url) URL.revokeObjectURL(s.url);
    s.url=null;
  }
  function reset() {
    const old=active;
    active=null;
    if (old) {
      stopWorker(old);
      old.loading?.destroy().catch(()=>{});
      old.copy?.destroy().catch(()=>{});
      old.image?.close();
    }
    invalidate();
    feedback();
    $('files').value='';
    $('name').textContent='';
    $('start').hidden=false;
    desk.hidden=$('file-bar').hidden=true;
    preview.width=overlay.width=0;
    desk.removeAttribute('aria-busy');
    if (redact) {
      overlay.classList.remove('pan');
      $('pan').setAttribute('aria-pressed','false');
    }
    $('zoom').value='1';
    $('sheet').style.width='100%';
    if (compress) $('mode').value='text';
    if (ocr) {
      $('transcript').hidden=true;
      $('words').value='';
    }
    $('run').hidden=false;
  }
  function ready(s) {
    if (active!==s) return;
    s.busy=false;
    desk.removeAttribute('aria-busy');
    for (const e of desk.querySelectorAll('button,select,textarea')) e.disabled=false;
    $('prev').disabled=s.index===0;
    $('next').disabled=s.index===s.total-1;
    if (redact) {
      if (s.start) {
        $('prev').disabled=$('next').disabled=true;
        $('zoom').disabled=true;
      }
      const local=s.boxes[s.index].length;
      const total=s.boxes.reduce((sum,list)=>sum+list.length,0);
      const count=local+' on this page · '+total+' marked in total';
      if ($('count').textContent!==count) $('count').textContent=count;
      $('erase').disabled=$('undo').disabled=!local;
      $('run').disabled=!total || !!s.start;
    }
  }
  async function busy(s,fn) {
    if (active!==s || s.busy) return;
    const focus=document.activeElement;
    s.busy=true;
    desk.setAttribute('aria-busy','true');
    for (const e of desk.querySelectorAll('button,select,textarea')) e.disabled=true;
    feedback();
    try { await fn(); }
    catch(e) {
      if (s!==active) return;
      const locked=e.name==='PasswordException';
      const message=e instanceof Notice ? e.message : 'Could not process this file. Try a smaller, unlocked file in a recent browser.';
      if (!s.shown || s.rendering) reset();
      else invalidate();
      feedback(locked?'This PDF is protected. ':'',true);
      if (locked) {
        const a=document.createElement('a');
        a.href=location.protocol==='file:'?'../unlock-pdf/index.html':'../unlock-pdf/';
        a.textContent='Unlock PDF with your opening password';
        $('feedback').append(a);
      } else feedback(message,true);
      $('feedback').tabIndex=-1;
      $('feedback').focus();
    } finally {
      stopWorker(s);
      ready(s);
      // A disabled control loses focus. Restore it only if the user hasn't moved elsewhere.
      if (s===active && (document.activeElement===document.body || document.activeElement===focus) && desk.contains(focus)) {
        if (focus===$('run')) {
          const target=ocr && s.text ? $('words') : link.hidden ? $('result') : link;
          if (target===$('result')) target.tabIndex=-1;
          target.focus();
        } else if (!focus.disabled) focus.focus({preventScroll:true});
        else if (focus===$('next') || focus===$('prev')) {
          $(focus===$('next')?'prev':'next').focus({preventScroll:true});
        } else if (redact) overlay.focus({preventScroll:true});
      }
    }
  }
  function current(s) {
    if (s!==active) throw Error('Cancelled');
  }
  function task(bytes) {
    const worker='../assets/pdf/pdf.worker.min.js';
    renderer ??= (async()=>{
      if (location.protocol==='file:') await new Promise((resolve,reject)=>{
        const script=document.createElement('script');
        script.src=worker;
        script.onload=resolve;
        script.onerror=reject;
        document.head.append(script);
      });
      pdfjsLib.GlobalWorkerOptions.workerSrc=new URL(worker,document.baseURI).href;
    })();
    return renderer.then(()=>pdfjsLib.getDocument({data:bytes,useWasm:false,useWorkerFetch:false,
      isEvalSupported:false,stopAtErrors:true,useSystemFonts:true}));
  }
  async function render(s,index,dpi,source=s.pdf) {
    current(s);
    const canvas=document.createElement('canvas');
    const ctx=canvas.getContext('2d',{alpha:false});
    const page=source ? await source.getPage(index+1) : null;
    current(s);
    const view=page ? page.getViewport({scale:1}) : s.image;
    const {width,height}=view;
    const scale=Math.min(page ? dpi/72 : 1,3200/Math.max(width,height),Math.sqrt(6400000/(width*height)));
    check(width>0 && height>0 && width<=14400 && height<=14400 && scale>0,'This page is too large to render.');
    canvas.width=Math.ceil(width*scale);
    canvas.height=Math.ceil(height*scale);
    ctx.fillStyle='white';
    ctx.fillRect(0,0,canvas.width,canvas.height);
    if (page) {
      try {
        await page.render({canvasContext:ctx,viewport:page.getViewport({scale}),background:'white'}).promise;
      } catch {
        throw new Notice('Page '+(index+1)+' could not be rendered completely. Check the original for damaged or unsupported content, or ask the sender for a fresh PDF.');
      } finally { page.cleanup(); }
    } else ctx.drawImage(s.image,0,0,canvas.width,canvas.height);
    current(s);
    return {canvas,width,height};
  }
  async function show(s,index) {
    s.rendering=true;
    const {canvas}=await render(s,index,redact?144:110,s.output||s.pdf);
    current(s);
    preview.width=overlay.width=canvas.width;
    preview.height=overlay.height=canvas.height;
    preview.getContext('2d').drawImage(canvas,0,0);
    s.index=index;
    s.pointer=s.start=s.cursor=null;
    if (redact) paint(s);
    $('scroll').scrollTo(0,0);
    $('page-info').textContent=(s.output?'Copy · ':'')+(index+1)+' / '+s.total;
    if (s.text) {
      const item=s.text[index];
      $('words').value=item.text;
      $('quality').textContent=item.confidence===null?'No printed text detected. Check the scan or type corrections.':
        'OCR confidence estimate · '+item.confidence+'%. Review before saving.';
    }
    s.rendering=false;
    s.shown=true;
    desk.hidden=false;
    feedback();
  }
  // qpdf re-encodes streams as Flate. An incomplete image can then look different
  // in some readers before a user previews that page. Inspect parsed filters,
  // including indirect arrays and PDF name escapes, and keep the source streams
  // if a text-based or LZW filter is present or a rewritten image has missing data.
  function needsStreamPreservation(doc) {
    const {PDFStream,PDFArray,PDFName,PDFDict,PDFNumber,PDFBool,PDFInvalidObject,decodePDFRawStream}=PDFLib;
    const name=key=>key.decodeText().replace(/#([0-9a-f]{2})/gi,(_,hex)=>String.fromCharCode(parseInt(hex,16)));
    const get=(dict,key)=>{
      const found=dict.keys().find(k=>name(k)===key);
      return found && dict.lookup(found);
    };
    const list=value=>value instanceof PDFArray ? value.asArray().map(ref=>doc.context.lookup(ref)) : value ? [value] : [];
    const number=(dict,key,fallback)=>{
      const value=get(dict,key);
      return value===undefined ? fallback : value instanceof PDFNumber ? value.asNumber() : NaN;
    };
    const components=space=>{
      const [type,detail]=list(space);
      const kind=type instanceof PDFName ? name(type) : '';
      if (kind==='ICCBased') return detail instanceof PDFStream ? number(detail.dict,'N') : NaN;
      if (kind==='DeviceN') return detail instanceof PDFArray ? detail.size() : NaN;
      return {DeviceGray:1,CalGray:1,Indexed:1,Separation:1,DeviceRGB:3,CalRGB:3,Lab:3,DeviceCMYK:4}[kind];
    };
    const keep=['LZWDecode','LZW','ASCII85Decode','A85','ASCIIHexDecode','AHx'];
    return doc.context.enumerateIndirectObjects().some(([,obj])=>{
      if (obj instanceof PDFInvalidObject) return true;
      if (!(obj instanceof PDFStream)) return false;
      const {dict}=obj;
      const filters=list(get(dict,'Filter')).map(filter=>filter instanceof PDFName ? name(filter) : '');
      if (filters.some(filter=>!filter || keep.includes(filter))) return true;
      if (!filters.length) {
        // PDFium can paint missing rows black once an image is Flate encoded.
        const type=get(dict,'Subtype');
        if (!(type instanceof PDFName) || name(type)!=='Image') return false;
        const mask=get(dict,'ImageMask');
        const bits=mask instanceof PDFBool && mask.asBoolean() ? 1 : number(dict,'BitsPerComponent')*components(get(dict,'ColorSpace'));
        return !(obj.getContents().length>=Math.ceil(number(dict,'Width')*bits/8)*number(dict,'Height'));
      }
      // qpdf leaves image codecs alone. It undoes Flate predictors, which can
      // change an incomplete final row. Readers also disagree on TIFF predictors.
      if (!filters.every(filter=>['FlateDecode','Fl'].includes(filter))) return false;
      const parms=list(get(dict,'DecodeParms')).filter(item=>item instanceof PDFDict && number(item,'Predictor',1)!==1);
      if (!parms.length) return false;
      const [parm]=parms;
      if (filters.length>1 || !(number(parm,'Predictor')>=10)) return true;
      const row=1+Math.ceil(number(parm,'Colors',1)*number(parm,'BitsPerComponent',8)*number(parm,'Columns',1)/8);
      try { return decodePDFRawStream(obj).decode().length%row!==0; }
      catch { return true; }
    });
  }
  function select(file) {
    reset();
    const s=active={file,index:0,total:1};
    $('start').hidden=true;
    $('file-bar').hidden=false;
    $('name').textContent=file.name+' · '+size(file.size);
    $('name').focus();
    busy(s,async()=>{
      feedback('Reading your file…');
      check(file.size && file.size<=25000000,'Choose a non-empty file up to 25 MB.');
      if (ocr && /\.(png|jpe?g)$/i.test(file.name)) {
        const magic=new Uint8Array(await file.slice(0,8).arrayBuffer());
        current(s);
        const png=/\.png$/i.test(file.name);
        const signature=png?[137,80,78,71,13,10,26,10]:[255,216,255];
        check((!file.type || file.type===(png?'image/png':'image/jpeg')) &&
          signature.every((v,i)=>magic[i]===v),'Choose a JPG or PNG image.');
        const image=await createImageBitmap(file);
        if (active!==s) { image.close(); return; }
        s.image=image;
      } else {
        check(/\.pdf$/i.test(file.name),'Choose a PDF'+(ocr?', JPG or PNG.':'.'));
        const bytes=new Uint8Array(await file.arrayBuffer());
        current(s);
        let doc;
        try {
          doc=await PDFLib.PDFDocument.load(bytes,{updateMetadata:false});
        } catch (e) {
          // The bundled ES5 build also raises plain Error for encrypted documents.
          if (!(e instanceof PDFLib.EncryptedPDFError) && !/is encrypted/.test(e.message)) throw e;
          // Only refer to Unlock when the reader actually requests an opening password.
          current(s);
          s.loading=await task(bytes);
          if (s!==active) { await s.loading.destroy(); return; }
          await s.loading.promise;
          throw new Notice('This PDF opens without a password but has security restrictions. Ask the sender for an unrestricted copy.');
        }
        const name=PDFLib.PDFName.of;
        const form=doc.catalog.lookup(name('AcroForm'));
        const pages=checkedPageCount(doc,Notice);
        check(pages>0 && pages<=limit,'Choose a document with 1 to '+limit+' pages.');
        // A malformed form may still have page widgets after its field tree was removed.
        const hasWidget=doc.getPages().some(page=>page.node.Annots()?.asArray().some(ref=>{
          const annotation=doc.context.lookup(ref);
          if (!(annotation instanceof PDFLib.PDFDict) || annotation.lookup(name('Subtype'))!==name('Widget')) return false;
          // Some publishers use push buttons without a drawing as tooltips. They hold no answer.
          const flags=annotation.lookup(name('Ff'));
          return !(annotation.lookup(name('FT'))===name('Btn') && flags instanceof PDFLib.PDFNumber &&
            (flags.asNumber() & 65536) && !annotation.has(name('AP')) && !annotation.has(name('MK')));
        }));
        check(!hasWidget && !doc.catalog.has(name('Perms')) && !form?.lookup(name('Fields'))?.size() && !form?.has(name('XFA')),
          'Use a plain PDF. Interactive forms and signed PDFs are unsupported.');
        if (compress) s.preserveStreams=needsStreamPreservation(doc);
        current(s);
        s.loading=await task(bytes);
        if (s!==active) { await s.loading.destroy(); return; }
        s.pdf=await s.loading.promise;
        current(s);
        s.total=s.pdf.numPages;
        check(s.total===pages,'The page count is inconsistent. Check the original.');
      }
      s.boxes=Array.from({length:s.total},()=>[]);
      if (compress) describe();
      await show(s,0);
    });
  }
  function work(s,data,buffer) {
    if (!s.worker) {
      const engine=ocr ? ocrEngine : unlockEngine;
      const entry=ocr ? recogniseWorker : optimiseWorker;
      s.url=URL.createObjectURL(new Blob([engine,ocr?'':createPdfReader.toString(),'\n(',entry.toString(),')();'],{type:'text/javascript'}));
      s.worker=new Worker(s.url);
    }
    return new Promise((resolve,reject)=>{
      function done(value) {
        clearTimeout(timer);
        s.cancel=null;
        if (value && !value.error) resolve(value);
        else reject(new Notice(ocr?'Could not read this scan. Try fewer pages or a clearer image.':'Could not optimise this PDF. Keep the original and request a fresh export.'));
      }
      const timer=setTimeout(()=>done(null),ocr?300000:90000); // Dense tables need about 40 seconds per page on a fast laptop.
      s.cancel=()=>done(null);
      s.worker.onmessage=e=>done(e.data);
      s.worker.onerror=e=>{e.preventDefault();done(null);};
      s.worker.postMessage(data,[buffer]);
    });
  }

  function describe() {
    $('mode-info').textContent={
      text:'Optimise PDF structure without turning text into images. Scans may already be as small as possible.',
      balanced:'Up to 150 dpi. Rebuild all pages as JPEG images. Text selection, links and bookmarks will be lost.',
      small:'Up to 100 dpi. Smaller JPEG pages can blur fine print. Text selection, links and bookmarks will be lost.'
    }[$('mode').value];
  }
  async function rebuild(s) {
    const small=compress && $('mode').value==='small';
    const doc=await PDFLib.PDFDocument.create({updateMetadata:false});
    let used=0;
    for (let i=0;i<s.total;i++) {
      current(s);
      feedback('Rebuilding page '+(i+1)+' of '+s.total+'…');
      const {canvas,width,height}=await render(s,i,redact?144:small?100:150);
      // Export only the flattened, opaque pixels. No source page objects are copied.
      if (redact) fillBoxes(canvas,s.boxes[i]);
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,redact?'image/png':'image/jpeg',small ? .56 : .78));
      current(s);
      check(blob,'This browser could not encode a page.');
      used+=blob.size;
      check(used<=80000000,'The image copy exceeds 80 MB. Split the PDF into smaller parts.');
      const bytes=await blob.arrayBuffer();
      const image=redact ? await doc.embedPng(bytes) : await doc.embedJpg(bytes);
      doc.addPage([width,height]).drawImage(image,{x:0,y:0,width,height});
      await doc.flush();
      canvas.width=0;
    }
    return doc.save();
  }
  async function makePDF(s) {
    invalidate();
    check(!redact || s.boxes.some(list=>list.length),'Mark at least one area.');
    feedback('Preparing a copy…');
    let bytes, warning=false;
    if (compress && $('mode').value==='text') {
      const buffer=await s.file.arrayBuffer();
      current(s);
      ({bytes,warning}=await work(s,{buffer,preserveStreams:s.preserveStreams},buffer));
    } else bytes=await rebuild(s);
    current(s);
    const file=new Blob([bytes],{type:'application/pdf'});
    const sizes=(warning?'Inconsistent object count in original. Check each page carefully. ':'')+size(s.file.size)+' → '+size(file.size);
    if (compress && file.size>=s.file.size) {
      feedback();
      $('result').textContent=sizes+'. No saving. Keep the original or try another method.';
      return;
    }
    if (compress) {
      s.copy=await task(bytes);
      if (s!==active) { await s.copy.destroy(); return; }
      s.output=await s.copy.promise;
      current(s);
      check(s.output.numPages===s.total,'Copy could not be verified.');
      await show(s,s.index);
      const saving=(1-file.size/s.file.size)*100;
      $('result').textContent=sizes+' · '+(saving<0.1?'less than 0.1':saving.toFixed(1))+'% smaller. Check the copy in the preview.';
      $('run').hidden=true;
    } else {
      feedback();
      $('result').textContent='Image-only copy · '+size(file.size)+'. Inspect the download before sharing.';
    }
    download(file);
  }
  function saveText(s) {
    clearLink();
    const count=s.text.filter(item=>item.text.trim()).length;
    const summary=count+' of '+s.total+' pages contain text. Review each page for errors.';
    if ($('result').textContent!==summary) $('result').textContent=summary;
    if (count) download(new Blob([s.text.map(item=>item.text).join('\n\n\f\n\n')],{type:'text/plain;charset=utf-8'}));
  }
  async function recognise(s) {
    // Keep finished pages, so trying again after a failure continues from there.
    const results=s.read ||= [];
    for (let i=results.length;i<s.total;i++) {
      current(s);
      feedback('Reading page '+(i+1)+' of '+s.total+'…');
      const {canvas}=await render(s,i,220);
      const {width,height}=canvas;
      const {buffer}=canvas.getContext('2d').getImageData(0,0,width,height).data;
      canvas.width=0;
      let item;
      try { item=await work(s,{buffer,width,height},buffer); }
      catch(e) {
        if (i && s===active && e instanceof Notice) throw new Notice('Could not read page '+(i+1)+'. Earlier pages are kept. Choose '+$('run').textContent.trim()+' to continue from this page.');
        throw e;
      }
      results.push({text:item.text,confidence:item.text?item.confidence:null});
    }
    current(s);
    s.text=results;
    $('transcript').hidden=false;
    $('run').hidden=true;
    await show(s,s.index);
    saveText(s);
  }
  function fillBoxes(canvas,boxes) {
    const ctx=canvas.getContext('2d');
    ctx.fillStyle='#000';
    for (const b of boxes) {
      check(b.width===canvas.width && b.height===canvas.height,'Page dimensions changed. Review your marks again.');
      ctx.fillRect(b.x,b.y,b.w,b.h);
    }
  }
  function box(a,b) {
    // Round outwards and pad every edge by two pixels in the preview AND export.
    return {x:Math.min(a.x,b.x)-2,y:Math.min(a.y,b.y)-2,
      w:Math.abs(b.x-a.x)+5,h:Math.abs(b.y-a.y)+5,width:overlay.width,height:overlay.height};
  }
  function paint(s) {
    const ctx=overlay.getContext('2d');
    ctx.clearRect(0,0,overlay.width,overlay.height);
    fillBoxes(overlay,s.boxes[s.index]);
    if (s.start && s.start.x!==s.cursor.x && s.start.y!==s.cursor.y) {
      ctx.globalAlpha=.72;
      fillBoxes(overlay,[box(s.start,s.cursor)]);
      ctx.globalAlpha=1;
    }
    if (s.cursor && s.pointer==null) {
      const {x,y}=s.cursor;
      ctx.fillStyle='#1761ff';
      ctx.fillRect(x-22,y-2,44,4);
      ctx.fillRect(x-2,y-22,4,44);
    }
  }
  function point(e) {
    const bounds=overlay.getBoundingClientRect();
    return {x:Math.max(0,Math.min(overlay.width-1,Math.floor((e.clientX-bounds.left)*overlay.width/bounds.width))),
      y:Math.max(0,Math.min(overlay.height-1,Math.floor((e.clientY-bounds.top)*overlay.height/bounds.height)))};
  }
  function endBox(s,commit) {
    feedback();
    if (commit && s.start) {
      if (s.start.x===s.cursor.x || s.start.y===s.cursor.y)
        feedback('No mark added. Choose two corners with both width and height.',true);
      else s.boxes[s.index].push(box(s.start,s.cursor));
    }
    s.start=s.cursor=s.pointer=null;
    paint(s);
    ready(s);
  }
  if (redact) {
    $('pan').onclick=()=>{
      const enabled=overlay.classList.toggle('pan');
      $('pan').setAttribute('aria-pressed',String(enabled));
      endBox(active,false);
    };
    overlay.onpointerdown=e=>{
      const s=active;
      if (!s || s.busy || overlay.classList.contains('pan') || e.button!==0 || s.pointer!=null) return;
      invalidate();
      s.pointer=e.pointerId;
      overlay.setPointerCapture(e.pointerId);
      s.start=s.cursor=point(e);
      ready(s);
      paint(s);
    };
    overlay.onpointermove=e=>{
      const s=active;
      if (s?.pointer!==e.pointerId || s.busy) return;
      s.cursor=point(e);
      paint(s);
    };
    overlay.onpointerup=e=>{
      const s=active;
      if (s?.pointer!==e.pointerId || s.busy) return;
      s.cursor=point(e);
      endBox(s,true);
    };
    overlay.onlostpointercapture=overlay.onpointercancel=e=>{
      if (active?.pointer===e.pointerId && !active.busy) endBox(active,false);
    };
    overlay.onkeydown=e=>{
      const s=active;
      if (!s || s.busy || overlay.classList.contains('pan') || s.pointer!=null || !['ArrowLeft','ArrowRight','ArrowUp','ArrowDown','Enter','Escape'].includes(e.key)) return;
      e.preventDefault();
      if (e.key==='Escape') return endBox(s,false);
      s.cursor??={x:Math.floor(overlay.width/2),y:Math.floor(overlay.height/2)};
      if (e.key==='Enter') {
        if (e.repeat) return;
        if (s.start) return endBox(s,true);
        invalidate();
        s.start={...s.cursor};
        ready(s);
      }
      const delta=e.shiftKey?40:4;
      const c=s.cursor;
      c.x=Math.min(overlay.width-1,Math.max(0,c.x+delta*((e.key==='ArrowRight')-(e.key==='ArrowLeft'))));
      c.y=Math.min(overlay.height-1,Math.max(0,c.y+delta*((e.key==='ArrowDown')-(e.key==='ArrowUp'))));
      const viewport=$('scroll').getBoundingClientRect(), rect=overlay.getBoundingClientRect();
      const x=rect.left+c.x*rect.width/overlay.width, y=rect.top+c.y*rect.height/overlay.height;
      $('scroll').scrollBy(x-Math.max(viewport.left+20,Math.min(viewport.right-20,x)),
        y-Math.max(viewport.top+20,Math.min(viewport.bottom-20,y)));
      paint(s);
    };
    for (const id of ['undo','erase']) $(id).onclick=()=>{
      const s=active;
      invalidate();
      const boxes=s.boxes[s.index];
      if (id==='undo') boxes.pop(); else boxes.length=0;
      endBox(s,false);
      if ($(id).disabled) overlay.focus({preventScroll:true});
    };
  }
  if (ocr) {
    $('words').oninput=()=>{
      const s=active;
      s.text[s.index].text=$('words').value;
      saveText(s);
      feedback();
    };
    $('copy').onclick=async()=>{
      const s=active;
      try {
        await navigator.clipboard.writeText($('words').value);
        if (s===active) feedback('Page text copied.');
      } catch {
        if (s!==active) return;
        $('words').select();
        feedback('Text selected. Use Copy on your device.');
      }
    };
  }
  if (compress) $('mode').onchange=()=>{
    const s=active;
    invalidate();
    describe();
    $('run').hidden=false;
    s.copy?.destroy().catch(()=>{});
    s.output=s.copy=null;
    busy(s,()=>show(s,s.index));
  };
  $('zoom').onchange=()=>{ $('sheet').style.width=(Number($('zoom').value)*100)+'%'; };
  $('run').onclick=()=>busy(active,()=>ocr?recognise(active):makePDF(active));
  $('prev').onclick=()=>busy(active,()=>show(active,active.index-1));
  $('next').onclick=()=>busy(active,()=>show(active,active.index+1));
  $('reset').onclick=()=>{ reset(); $('choose').focus(); };
  $('choose').onclick=()=>$('files').click();
  $('files').onchange=()=>{ if ($('files').files[0]) select($('files').files[0]); };
  document.addEventListener('dragover',e=>e.preventDefault());
  document.addEventListener('drop',e=>{
    e.preventDefault();
    if (active) return feedback('Clear this file before choosing another.',true);
    if (e.dataTransfer.files.length===1) select(e.dataTransfer.files[0]);
    else feedback('Choose one file at a time.',true);
  });
  window.addEventListener('pagehide',reset);
  $('sample').onclick=async()=>{
    const doc=await PDFLib.PDFDocument.create();
    for (let i=1;i<=2;i++) {
      const page=doc.addPage([440,500]);
      page.drawText('Northside Supplies',{size:25,x:34,y:434,color:PDFLib.rgb(.12,.25,.65)});
      page.drawText('Statement   /   Page '+i,{size:16,x:34,y:396});
      page.drawText('Customer ID    000'+i+'42',{size:19,x:34,y:326});
      page.drawText('Invoice total    INR 12,350.00',{size:19,x:34,y:266});
      page.drawText('Sample for review only',{size:15,x:34,y:80});
    }
    const bytes=await doc.save({useObjectStreams:false});
    if (!active) select(new File([bytes],'Sample.pdf',{type:'application/pdf'}));
  };
})();
