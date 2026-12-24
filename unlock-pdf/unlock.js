'use strict';

// Each attempt gets an isolated in-memory filesystem. No paths or passwords
// from the user are passed as command options or written to the console.
function unlockWorker() {
  self.onmessage = async ({data:{file,password}}) => {
    const send = code => self.postMessage({code});
    try {
      const {fs,run,verify}=await createPdfReader();
      fs.writeFile('/input.pdf',new Uint8Array(await file.arrayBuffer()));
      const source=run('--show-npages','/input.pdf');
      if (source.ok && source.pages) return send(source.warning?'openWarning':'open');
      if (!source.invalid) return send('unsupported');
      if (password===undefined) return send('protected');
      fs.writeFile('/key',password);
      const auth='--password-file=/key';
      const input=run(auth,'--show-npages','/input.pdf');
      if (input.invalid) return send('wrong');
      if (!input.ok || !input.pages) return send('unsupported');
      const tree=run(auth,'--show-pages','/input.pdf');
      if (!tree.ok || !tree.pages) return send('unsupported');
      const status=run(auth,'--decrypt','--stream-data=preserve','/input.pdf','/out.pdf');
      fs.unlink('/key');
      if (!status.ok) return send('unsupported');
      const warning=input.warning || tree.warning || status.warning;
      const countMismatch=input.pages!==tree.pages;
      verify('/out.pdf',tree.pages,warning);
      const result=fs.readFile('/out.pdf');
      self.postMessage({code:'ready',result,pages:tree.pages,warning,countMismatch},[result.buffer]);
    } catch {
      send('unsupported');
    }
  };
}

(() => {
  const $ = id => document.getElementById(id);
  const field = $('password'), choose = $('choose'), action = $('unlock'), link = $('download');
  const messages = {
    wrong:'That password did not open this PDF. Check capitals and spaces, then try again.',
    open:'This PDF already opens without a password. Any editing or printing restrictions remain in place.',
    openWarning:'This PDF already opens without a password. Its internal object count is inconsistent. Check the original in a PDF reader.',
    unsupported:'Unable to read this PDF safely. Check the original in a PDF reader or request a fresh copy.',
    unavailable:'The PDF reader could not start. Reload the page or try a recent desktop browser.',
    timeout:'This PDF took too long to process. Try a smaller document.'
  };
  let file, job, timer, workerURL;
  function status(text,error=false) {
    $('status').textContent = text;
    $('status').classList.toggle('error',error);
  }
  function conceal() {
    field.value = '';
    field.type = 'password';
    $('show').textContent = 'Show';
    $('show').setAttribute('aria-pressed','false');
  }
  function stop() {
    clearTimeout(timer);
    job?.terminate();
    job = null;
    if (workerURL) URL.revokeObjectURL(workerURL);
    workerURL = null;
    action.disabled = false;
    field.disabled = false;
    $('show').disabled = false;
  }
  function reset() {
    stop();
    conceal();
    if (link.hasAttribute('href')) URL.revokeObjectURL(link.href);
    link.removeAttribute('href');
    link.hidden = $('entry').hidden = $('clear').hidden = true;
    $('file-label').textContent = 'Choose a PDF';
    $('file-hint').textContent = 'or drop one here · up to 25 MB';
    $('files').value = '';
    file = null;
    status('');
  }
  function select(files) {
    if (!files.length) return;
    const selected = files[0], count = files.length;
    reset();
    if (count !== 1 || !/\.pdf$/i.test(selected.name) || !selected.size || selected.size > 25000000)
      return status('Choose one non-empty PDF up to 25 MB.',true);
    file = selected;
    $('file-label').textContent = file.name;
    $('file-hint').textContent = 'Choose a different PDF';
    $('clear').hidden = false;
    processFile();
  }
  function finish({code,result,pages,warning,countMismatch}) {
    stop();
    if (code === 'protected') {
      $('entry').hidden = false;
      status('This PDF needs an opening password.');
      field.focus();
    } else if (code === 'ready') {
      link.href = URL.createObjectURL(new Blob([result],{type:'application/pdf'}));
      link.download = file.name.slice(0,-4)+'-unlocked.pdf';
      file = null;
      $('entry').hidden = true;
      link.hidden = false;
      status(pages+(pages===1?' page':' pages')+' unlocked. Anyone with this copy can open it. Save it somewhere private.'+
        (warning?' The original reported an inconsistent object count.':'')+
        (countMismatch?' The original declares a different page count. Some readers may show the wrong number of pages.':'')+
        (warning || countMismatch?' Check every page against the original.':''),warning || countMismatch);
      link.focus();
    } else {
      status(messages[code],code !== 'open');
      if (code === 'wrong') field.focus();
      else { file = null; $('entry').hidden = true; choose.focus(); }
    }
  }
  function unlock() {
    if (job || !file || $('entry').hidden) return;
    if (!field.value) {
      status('Enter the password you use to open this PDF.',true);
      return field.focus();
    }
    processFile(field.value);
  }
  function processFile(password) {
    try {
      workerURL = URL.createObjectURL(new Blob([unlockEngine,createPdfReader.toString(),'\n(',unlockWorker.toString(),')();'],{type:'text/javascript'}));
      const worker = job = new Worker(workerURL);
      worker.onmessage = e => { if (worker === job) finish(e.data); };
      worker.onerror = e => { e.preventDefault(); if (worker === job) finish({code:'unavailable'}); };
      worker.postMessage({file,password});
      action.disabled = field.disabled = $('show').disabled = true;
      timer = setTimeout(()=>{ if (worker === job) finish({code:'timeout'}); },45000);
      status(password === undefined ? 'Checking whether this PDF needs a password…' : 'Opening your PDF on this device…');
    } catch {
      finish({code:'unavailable'});
    } finally {
      conceal();
    }
  }
  $('show').onclick = () => {
    const reveal = field.type === 'password';
    field.type = reveal ? 'text' : 'password';
    $('show').textContent = reveal ? 'Hide' : 'Show';
    $('show').setAttribute('aria-pressed',String(reveal));
    field.focus();
  };
  $('files').onchange = e => select(e.target.files);
  choose.onclick = () => $('files').click();
  $('clear').onclick = () => { reset(); choose.focus(); };
  action.onclick = unlock;
  field.onkeydown = e => { if (e.key === 'Enter' && !e.isComposing) unlock(); };
  document.addEventListener('dragover',e=>e.preventDefault());
  document.addEventListener('drop',e=>{ e.preventDefault(); select(e.dataTransfer.files); });
  window.addEventListener('pagehide',reset);
  reset();
})();
