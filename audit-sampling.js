'use strict';

// RP1 records the settings and 128 random bits. Keep the byte order and
// selection algorithm stable so a saved CSV can be replayed on another device.
const AuditSampling = (() => {
  const limit = 1048576;
  function plan({population, size, first, method, code}) {
    function integer(raw, max, label) {
      if (!/^\d+$/.test(raw.trim()) || Number(raw)<1 || Number(raw)>max)
        throw Error('Enter '+label+' as a whole number from 1 to '+max.toLocaleString('en-US')+'.');
      return Number(raw);
    }
    const count = integer(population, limit, 'the population size');
    const take = integer(size, 10000, 'the sample size');
    const start = integer(first, limit, 'the first data row');
    if (take>count) throw Error('The sample size cannot exceed the population.');
    if (start+count-1>limit) throw Error('The last data row must fit within row 1,048,576. Check the first row and population size.');
    if (!['random','systematic'].includes(method)) throw Error('Choose a selection method.');
    const prefix = ['RP1',method==='random'?'R':'S',count,take,start,''].join('-');
    const saved = code.trim().toUpperCase();
    if (saved && !/^RP1-[RS]-\d+-\d+-\d+-[A-F0-9]{32}$/.test(saved))
      throw Error('Paste the complete repeat code from the CSV or clear it for a new sample.');
    if (saved && !saved.startsWith(prefix))
      throw Error('The repeat code uses different settings. Match the population, sample size, first row and method in the CSV.');
    return {count,take,start,method,prefix,saved};
  }

  async function draw({count,take,start,method,prefix,saved}) {
    const seed = saved ? Uint8Array.from(saved.slice(prefix.length).match(/../g), x=>parseInt(x,16))
      : crypto.getRandomValues(new Uint8Array(16));
    const code = prefix+Array.from(seed,x=>x.toString(16).padStart(2,'0')).join('').toUpperCase();
    const key = await crypto.subtle.importKey('raw',seed,'AES-CTR',false,['encrypt']);
    const systematic = method==='systematic';
    // Produce successive blocks of counter bytes, expanding only if rejection
    // sampling needs more words. Discard the incomplete range to avoid modulo bias.
    const bytes = new Uint8Array(systematic ? 16 : Math.ceil((take+16)/4)*16);
    const counter = new Uint8Array(16);
    let consumed = 0;
    const rows = [], swaps = new Map();
    while (rows.length<take) {
      new DataView(counter.buffer).setUint32(12,consumed);
      const stream = new DataView(await crypto.subtle.encrypt({name:'AES-CTR',counter,length:64},key,bytes));
      consumed += bytes.length/16;
      for (let j=0; j<stream.byteLength && rows.length<take; j+=4) {
        const i = rows.length, bound = count-i, word = stream.getUint32(j);
        if (word >= 2**32 - (2**32 % bound)) continue;
        const pick = word % bound;
        if (systematic) {
          // An integer numerator keeps fractional intervals exact. Each item
          // appears in exactly take of the count possible starting offsets.
          for (let k=0; k<take; k++) rows.push(Math.floor((pick+k*count)/take));
        } else {
          // Sparse Fisher-Yates. Replace the chosen position with the last
          // unused item without allocating a full spreadsheet-sized array.
          rows.push(swaps.get(pick) ?? pick);
          swaps.set(pick,swaps.get(bound-1) ?? bound-1);
        }
      }
    }
    const selected = rows.map((item,i)=>[start+item,item+1,i+1]).sort((a,b)=>a[0]-b[0]);
    return {code,selected};
  }
  return {plan,draw};
})();

(() => {
  const $ = id => document.getElementById(id);
  const form = $('inputs'), perPage = 50;
  const format = n=>n.toLocaleString('en-US');
  let revision = 0, page = 0, current;
  function renderPage() {
    const list = current.selected;
    const from = page*perPage, to = Math.min(list.length,from+perPage);
    $('rows').replaceChildren();
    for (const row of list.slice(from,to)) {
      const tr = $('rows').insertRow();
      for (const n of row) tr.insertCell().textContent = n;
    }
    $('range').textContent = (from+1)+'–'+to+' of '+format(list.length);
    $('prev').disabled = page===0;
    $('next').disabled = to===list.length;
    $('pages').hidden = list.length<=perPage;
    $('rows').closest('.scroll-table').scrollTop = 0;
  }
  function summary(p,result) {
    const {count,take,start,method} = p;
    const systematic = method==='systematic';
    const label = systematic ? 'Systematic' : 'Simple random';
    const stats = [
      ['Selection method',label],['Population size',count],['Sample size',take],
      ['First data row',start],['Last data row',start+count-1]
    ];
    if (systematic) {
      stats.push(['Interval',count%take ? count+' ÷ '+take : count/take]);
      if (result) stats.push(['Starting item',result.selected[0][1]]);
    }
    $('metric').textContent = result ? 'Sample selected' : 'Sample plan';
    $('value').textContent = format(take)+' of '+format(count);
    $('breakdown').replaceChildren();
    for (const [name,val] of stats) {
      const dt = document.createElement('dt'), dd = document.createElement('dd');
      dt.textContent = name;
      dd.textContent = typeof val==='number' ? format(val) : val;
      $('breakdown').append(dt,dd);
    }
    $('explanation').textContent = result
      ? 'Save the CSV with the original list. The repeat code is in the CSV.'
      : 'Select a sample to preview the row numbers and save the selection.';
    if (take===count) $('explanation').textContent += ' This selection covers every record.';
    if (result) {
      const jump = document.createElement('a');
      jump.href = '#report';
      jump.textContent = 'View selected rows ↓';
      $('explanation').append(' ',jump);
      current = {selected:result.selected, csv:[
        ['RemovePaper','Audit sampling'], ...stats, ['Repeat code',result.code],
        ['Source order','Keep the original list in the same order.'], [],
        ['Sheet row','Item number','Draw order'], ...result.selected
      ]};
      page = 0;
      renderPage();
      $('report').hidden = false;
      $('download').disabled = false;
    }
  }
  function refresh() {
    revision++;
    current = null;
    $('report').hidden = true;
    $('rows').replaceChildren();
    $('download').disabled = true;
    $('problem').hidden = true;
    $('guidance').textContent = $('method').value==='systematic'
      ? 'Use a random start and a fixed interval. Check for repeating patterns in your list first.'
      : 'Draw distinct items without replacement. Each row has the same chance of selection.';
    $('generate').textContent = $('code').value.trim() ? 'Repeat sample' : 'Select sample';
    try {
      const p = AuditSampling.plan(Object.fromEntries(['population','size','first','method','code'].map(id=>[id,$(id).value])));
      summary(p);
      $('generate').disabled = false;
      return p;
    } catch (e) {
      $('generate').disabled = true;
      $('metric').textContent = 'Check your sample plan';
      $('value').textContent = '';
      $('breakdown').replaceChildren();
      $('explanation').textContent = '';
      $('problem').textContent = e.message;
      $('problem').hidden = false;
    }
  }
  form.addEventListener('input',refresh);
  form.addEventListener('submit',async event=>{
    event.preventDefault();
    const p = refresh(), request = revision;
    if (!p) return;
    $('generate').disabled = true;
    try {
      const sample = await AuditSampling.draw(p);
      if (request!==revision) return;
      summary(p,sample);
      $('generate').textContent = p.saved ? 'Repeat sample' : 'Draw a new sample';
      $('results').focus();
    } catch {
      if (request!==revision) return;
      $('problem').textContent = 'Unable to create the sample. Open this tool over HTTPS in a browser with Web Crypto enabled.';
      $('problem').hidden = false;
    } finally {
      if (request===revision) $('generate').disabled = false;
    }
  });
  $('download').onclick = ()=>{ if (current) SheetIO.download('audit-sample.csv',SheetIO.csv(current.csv)); };
  $('prev').onclick = ()=>{ page--; renderPage(); };
  $('next').onclick = ()=>{ page++; renderPage(); };
  $('example').onclick = ()=>{ form.reset(); $('repeat').open=false; refresh(); };
  $('clear').onclick = ()=>{
    form.reset();
    for (const field of form.querySelectorAll('input')) field.value='';
    refresh();
    $('population').focus();
  };
  refresh();
})();
