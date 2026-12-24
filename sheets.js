'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const node = (tag, text, cls) => {
    const n = document.createElement(tag);
    if (text !== undefined) n.textContent = text;
    if (cls) n.className = cls;
    return n;
  };
  const mode = document.body.dataset.tool;
  const tally = mode === 'tally', annual = mode === 'annual';
  const accounting = tally || annual;
  const bank = mode === 'bank' || accounting;
  const filing = () => $('return-type')?.value || 'GSTR-1';
  const audit = typeof AuditRecords==='undefined' ? null : AuditRecords.tools[mode];
  const fields = audit ? audit.fields : accounting ? Accounting.fields : bank ? OfficeRecords.bankFields : OfficeRecords.gstFields;
  const sources = Array(bank || audit ? 1 : 2).fill(null);
  const confirmCredits = $('confirm-credits');
  const displayedAmount = new Intl.NumberFormat('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
  const validHeader = s => s?.rows && Number.isInteger(s.header) && s.header>=0 && s.header<s.rows.length-1;
  const pageSize = 25;
  let report, filtered = [], page = 0, sample = false, busy = false;
  let pendingDecisions;

  function message(value = '', error = false) {
    $('message').textContent = value;
    $('message').classList.toggle('error',error);
  }
  function invalidate() {
    report = null;
    pendingDecisions = undefined;
    $('row-decisions')?.remove();
    $('undo-exclusion')?.remove();
    if (tally) {
      $('reviewed').checked = false;
      $('download-xml').disabled = true;
      $('counter-field').hidden = !!sources[0]?.ledgerPending || sources[0]?.mapping?.ledger !== undefined;
    }
    filtered = [];
    $('results').hidden = true;
    for (const el of document.querySelectorAll('#results tbody, #results thead, #metrics, #totals, #count, #page, #filter')) el.replaceChildren();
    $('report-details')?.remove();
    $('find').value = '';
    $('actions').hidden = !sources.every(validHeader);
    if (bank) {
      $('run').disabled = !!sources[0]?.ledgerPending;
      confirmCredits.checked = false;
      confirmCredits.parentElement.hidden = true;
    }
    $('reset').hidden = !sources.some(Boolean);
    $('sample').hidden = sources.some(Boolean);
    if (sources[0]?.ledgerPending) message('Several ledger columns match. Choose the counter ledger column or select Not mapped.',true);
    else message(sample ? 'Fictional sample data. Choosing a file will replace the entire sample.' : '');
  }
  function clearSource(i) {
    sources[i] = null;
    $('config-'+i).replaceChildren();
    $('file-'+i).value = '';
    $('file-name-'+i).textContent = 'Drop a file here or choose one';
    $('pick-'+i).textContent = 'Choose file';
  }
  function reset() {
    sample = false;
    sources.forEach((_,i) => clearSource(i));
    if (audit) {
      $('basis').selectedIndex=0;
      if ($('as-of')) $('as-of').value='';
    } else if (bank) $('order').value='auto';
    else $('tolerance').value='0.00';
    if (tally) $('company').value = $('bank-ledger').value = $('counter').value = '';
    invalidate();
  }
  function select(options,value,kind) {
    const input = node('select',undefined,kind);
    for (const [key,label] of options) input.add(new Option(label,key));
    input.value = value;
    return input;
  }
  function field(title,input) {
    const label = node('label');
    label.append(node('span',title),input);
    return label;
  }

  function mapping(source,container) {
    const headers = audit ? source.rows[source.header].map(v=>String(v??'').trim()) : SheetIO.headerRow(source.rows,source.header);
    const options = [['','Not mapped'],...headers.map((h,i)=>[String(i),XLSX.utils.encode_col(i)+' · '+(h.slice(0,70)||'Unnamed')])];
    const example = source.rows.slice(source.header+1).find(row=>row.some(v=>String(v).trim()));
    if (audit) source.ambiguous = new Set();
    const map = audit ? AuditRecords.guess(audit,headers,source.ambiguous) : OfficeRecords.guess(headers,bank,mode==='purchases');
    if (bank && ('debit' in map || 'credit' in map)) {
      delete map.amount;
      delete map.direction;
    }
    source.mapping = map;
    const ledgers = accounting ? Accounting.ledgerChoices(headers,map) : [];
    if (ledgers.length===1) map.ledger = ledgers[0];
    const group = node('div',undefined,'mapping');
    for (const [name,[title]] of Object.entries(fields)) {
      const required = audit ? audit.required.includes(name) : name==='date' || !bank && ['gstin','invoice','taxable'].includes(name);
      const choose = audit ? source.ambiguous.has(name) : name==='ledger' && ledgers.length>1;
      const input = choose ? select([['choose',audit?'Choose a column…':'Choose a ledger column…'],...options],'choose','column') :
        select(options,map[name] ?? '','column');
      input.dataset.key = name;
      const label = field(title+(required ? ' *' : ''),input);
      const preview = node('small');
      const sync = () => {
        if (audit) {
          if (input.value==='choose') source.ambiguous.add(name);
          else source.ambiguous.delete(name);
        }
        if (name==='ledger') source.ledgerPending = input.value==='choose';
        if (input.value === '' || input.value==='choose') delete map[name];
        else map[name] = Number(input.value);
        const value = example?.[map[name]];
        preview.textContent = input.value==='choose' ? (required ? 'Multiple matches. Choose one column.' : 'Multiple matches. Choose one or select Not mapped.') :
          value === undefined ? '' : 'First row · '+(String(value).slice(0,70)||'blank');
      };
      sync();
      input.onchange = () => {
        sync();
        if (!bank && (name==='cess' || name==='total')) updateCess();
        invalidate();
      };
      label.append(preview);
      group.append(label);
    }
    container.replaceChildren(group);
    if (bank || audit) return;
    const cess = node('input');
    cess.type = 'checkbox';
    cess.className = 'exclude-cess';
    const label = node('label',undefined,'combine');
    label.append(cess,document.createTextNode('My total tax excludes cess. Add the mapped cess amount.'));
    container.append(label);
    function updateCess() {
      label.hidden = !('total' in map && 'cess' in map);
      cess.checked = source.excludeCess = false;
    }
    cess.onchange = () => { source.excludeCess = cess.checked; invalidate(); };
    updateCess();
  }

  function configure(i, source) {
    const panel = $('config-'+i);
    const details = node('details');
    details.open = true;
    const summary = node('summary','Check columns');
    const setup = node('div',undefined,'setup');
    const names = source.book.SheetNames, every = '\0every';
    const sheet = select([...names.map(name=>[name,name]),...(names.length>1 ? [[every,'All sheets with the same headings']] : [])],source.sheet,'sheet');
    const cache = new Map();
    const read = name => {
      if (!cache.has(name)) cache.set(name,SheetIO.readRows(source.book,name));
      return cache.get(name);
    };
    const headerOf = rows => audit ? AuditRecords.guessHeader(audit,rows) : SheetIO.guess(rows,bank).header;
    // Other sheets with data. An unreadable sheet is listed too.
    const others = base => names.filter(name=>name!==base && source.book.Sheets[name]?.['!ref']).map(name=>{
      try { return {name,...read(name)}; } catch { return {name}; }
    }).filter(({rows})=>!rows || rows.some(row=>row.some(v=>String(v).trim())));
    const listed = list => list.length>6 ? list.slice(0,6).join(', ')+' and '+(list.length-6)+' more' : list.join(', ');
    const notice = node('p',undefined,'use-note sheet-notice');
    notice.setAttribute('role','status');
    const header = node('input');
    header.className = 'header-row';
    header.type = 'number';
    header.min = 1;
    header.step = 1;
    const dates = select([['day','Day first'],['month','Month first']],source.dates,'dates');
    setup.append(field('Worksheet',sheet),field('Header row',header));
    if (mode!=='vouchers') setup.append(field('Text dates',dates));
    const container = node('div');
    const info = node('p',audit ? audit.hint+' * Required. Choose columns manually when several headings match.' : bank ? 'Map a date and either debit / credit or a single amount. Map Description to identify opening and closing rows. * Required' :
      'Map the counterparty GSTIN. * Required', 'use-note');
    details.append(summary,setup,notice,info,container);
    if (!bank && !audit) {
      const rollup = node('input');
      rollup.className = 'rollup';
      rollup.type = 'checkbox';
      const label = node('label',undefined,'combine');
      label.append(rollup,document.createTextNode('Combine distinct tax lines per invoice'));
      rollup.onchange = () => { source.rollup = rollup.checked; invalidate(); };
      details.append(label);
    }
    panel.replaceChildren(details);
    function refresh() {
      source.header = header.valueAsNumber - 1;
      source.ledgerPending = false;
      source.parts = source.unused = source.numbering = source.skipped = undefined;
      notice.textContent = '';
      Object.assign(source,read(source.base));
      if (validHeader(source) && names.length>1) {
        const rest = others(source.base);
        let left = rest.map(s=>s.name);
        source.sheet = source.base;
        if (sheet.value===every) {
          try {
            const all = SheetIO.combine({name:source.base,...read(source.base)},source.header,rest);
            Object.assign(source,{rows:all.rows,formulaWarnings:all.formulaWarnings,parts:all.parts});
            left = all.left;
            source.skipped = all.skipped;
          } catch (err) {
            source.mapping = {};
            source.header = -1;
            container.replaceChildren(node('p',err.message,'error'));
            invalidate();
            return;
          }
        }
        if (source.parts?.length>1) {
          source.sheet = source.parts.map(p=>p.name).join(', ');
          source.numbering = 'Rows are numbered across '+source.parts.length+' sheets: '+
            source.parts.map(p=>p.name+' is '+p.start+'–'+p.end).join(', ')+'.'+
            (source.skipped ? ' '+source.skipped+(source.skipped===1?' other line':' other lines')+' above repeated headings left out.' : '');
        }
        if (left.length) source.unused = (source.parts?.length>1 ? '' : 'Only '+source.base+' is used. ')+
          left.length+' other '+(left.length===1?'sheet has':'sheets have')+' data and '+(left.length===1?'is':'are')+' not included: '+listed(left)+'.';
        notice.textContent = [source.unused,source.numbering].filter(Boolean).join(' ');
        notice.classList.toggle('error',!!source.unused);
      }
      if (!validHeader(source)) {
        source.mapping = {};
        container.replaceChildren(node('p','Choose a header row with data below it.','error'));
      } else mapping(source,container);
      invalidate();
    }
    function changeSheet() {
      if (tally) $('bank-ledger').value = $('counter').value = '';
      if (bank) $('order').value='auto';
      source.sheet = source.base = sheet.value;
      source.rows = null;
      notice.textContent = '';
      source.ledgerPending = false;
      source.mapping = {};
      source.rollup = false;
      const rollup = panel.querySelector('.rollup');
      if (rollup) rollup.checked = false;
      try {
        if (sheet.value===every) {
          // The first page may be a cover letter. Start from the first real table.
          const table = name => {
            try {
              const {rows} = read(name), row = headerOf(rows);
              if (audit) {
                const unsure = new Set(), map = AuditRecords.guess(audit,rows[row].map(v=>String(v??'').trim()),unsure);
                return audit.required.every(k=>k in map || unsure.has(k));
              }
              const map = OfficeRecords.guess(SheetIO.headerRow(rows,row),bank,mode==='purchases');
              return bank ? 'date' in map && ['debit','credit','amount'].some(k=>k in map) : 'gstin' in map && 'invoice' in map;
            } catch { return false; }
          };
          source.base = source.sheet = table(first) ? first : names.find(table) || first;
        }
        Object.assign(source,read(source.sheet));
        header.disabled = false;
        header.max = source.rows.length-1;
        header.value = headerOf(source.rows)+1;
        refresh();
      } catch (err) {
        header.disabled = true;
        container.replaceChildren(node('p',err.message,'error'));
        invalidate();
      }
    }
    dates.onchange = () => { source.dates=dates.value; invalidate(); };
    header.oninput = refresh;
    sheet.onchange = changeSheet;
    const first = source.sheet;
    // Pages of one PDF belong together.
    if (names.length>1 && names.every(name=>/^Page \d+$/.test(name))) sheet.value = every;
    changeSheet();
  }
  function add(i, name, book) {
    const sheet = bank || audit ? book.SheetNames[0] :
      book.SheetNames.find(s => /^b2b(?:$|[^a-z])/i.test(s)) || book.SheetNames[0];
    if (audit) {
      $('basis').selectedIndex=0;
      if ($('as-of')) $('as-of').value='';
    }
    if (tally) $('company').value = '';
    const source = {name,book,sheet,dates:'day',rollup:false};
    sources[i] = source;
    $('file-name-'+i).textContent = name;
    $('pick-'+i).textContent = 'Replace';
    configure(i, source);
    invalidate();
  }
  function lock(value) {
    busy = value;
    for (const n of document.querySelectorAll('.source-grid,.file-actions,.run,.type-picker,#results')) n.inert = value;
  }
  async function load(i, files) {
    if (busy || !files.length) return;
    if (files.length !== 1) {message('Choose one file at a time for each source.',true); return;}
    lock(true);
    invalidate();
    message('Reading spreadsheet on this device…');
    try {
      const book = await SheetIO.readFile(files[0]);
      if (sample) reset();
      add(i,files[0].name,book);
    } catch (err) {
      message(err.message + (sources[i] ? ' The current file is unchanged.' : ''),true);
    } finally { lock(false); }
  }
  sources.forEach((_,i) => {
    const file=$('file-'+i);
    const drop=$('drop-'+i);
    $('pick-'+i).onclick = () => file.click();
    file.onchange = () => {
      const files = [...file.files];
      file.value = '';
      load(i,files);
    };
    drop.ondragover = event => {
      event.preventDefault();
      drop.classList.add('active');
    };
    drop.ondragleave = event => {
      if (!drop.contains(event.relatedTarget)) drop.classList.remove('active');
    };
    drop.ondrop = event => {
      event.preventDefault();
      drop.classList.remove('active');
      load(i,[...event.dataTransfer.files]);
    };
  });
  for (const name of ['dragover','drop']) window.addEventListener(name,e=>e.preventDefault());

  function sampleBook(rows) {
    const book = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(book,XLSX.utils.aoa_to_sheet(rows),'Sample');
    return book;
  }
  if (audit) $('template').onclick = () => SheetIO.download(audit.slug+'-template.xlsx',
    SheetIO.workbook({Register:[audit.sample[0]]}));
  if (accounting) $('template').onclick = () => SheetIO.download('bank-template.xlsx',
    SheetIO.workbook({Transactions:[Accounting.sample[0]]}));
  $('sample').onclick = () => {
    reset();
    sample = true;
    if (audit) {
      add(0,'Sample register.xlsx',sampleBook(audit.sample));
      if ($('as-of')) $('as-of').value='2026-04-30';
    } else if (accounting) {
      add(0,'Sample bank.xlsx',sampleBook(Accounting.sample));
      if (tally) {
        $('company').value = 'Example Services';
        $('bank-ledger').value = 'Example Bank';
      }
    } else if (bank) {
      add(0,'Sample account.xlsx',sampleBook([
        ['Date','Narration','Reference','Withdrawal Amt.','Deposit Amt.','Closing Balance'],
        ['01/04/2026','Customer receipt','R-001','',25000,41000],
        ['03/04/2026','Office supplies','P-008',1500,'',39500],
        ['06/04/2026','Courier','P-009',250,'',39250],
        ['06/04/2026','Courier','P-009',250,'',39000],
        ['09/04/2026','Customer receipt','R-002','',6000,44900]
      ]));
    } else {
      const header = ['GSTIN','Invoice number','Invoice date','Taxable value','IGST','CGST','SGST'];
      const invoice = (n,value)=>['33ABCDE1234F1Z5','BILL-'+n,'10/04/2026',value,0,value*.09,value*.09];
      add(0,'Sample books.xlsx',sampleBook([header,invoice(1,10000),invoice(2,5000),invoice(3,2200),invoice(4,900),invoice(4,900)]));
      add(1,'Sample return.xlsx',sampleBook([header,invoice(1,10000),invoice(2,5100),invoice(4,900),invoice(5,8000)]));
    }
  };
  $('reset').onclick = () => { reset(); $('pick-0').focus(); };
  if ($('return-type')) $('return-type').onchange = () => {
    const replacing = !!sources[1];
    if (sample) reset();
    else clearSource(1);
    invalidate();
    $('heading-1').textContent = filing()+' export';
    if (replacing) message('Choose the '+filing()+' export for this comparison.');
  };
  if (bank) confirmCredits.onchange = () => {
    $('run').disabled = !confirmCredits.checked;
  };
  if (audit) {
    $('basis').onchange = invalidate;
    if ($('as-of')) $('as-of').oninput = invalidate;
  } else (bank ? $('order') : $('tolerance')).oninput = invalidate;
  if (tally) {
    for (const id of ['company','bank-ledger','counter']) $(id).oninput = invalidate;
    $('reviewed').onchange = () => {
      $('download-xml').disabled = !report?.xml || !$('reviewed').checked;
    };
    $('download-xml').onclick = () => {
      if (busy || !report?.xml || !$('reviewed').checked) return;
      SheetIO.download('tally-vouchers.xml',new Blob([report.xml()],{type:'application/xml;charset=utf-8'}));
    };
  }

  const isAmount = i=>audit ? report.columns[i].endsWith('(INR)') : !(bank && i===1);
  function renderRows() {
    const start = page*pageSize;
    const body = document.querySelector('.sheet-wrap tbody');
    body.replaceChildren();
    for (const row of filtered.slice(start,start+pageSize)) {
      const tr = node('tr');
      for (let i=0;i<report.columns.length;i++) {
        const value = row[i];
        const amount = typeof value === 'number' && isAmount(i);
        const label = amount ? displayedAmount.format(value) : value ?? '—';
        const cell = node('td',label,amount?'number':'');
        if (!i && !['Opening balance','Closing balance'].includes(row[0])) cell.className = row[0] === report.clean ? 'ok' : 'attention';
        tr.append(cell);
      }
      body.append(tr);
    }
    $('count').textContent = filtered.length.toLocaleString('en-IN')+' of '+report.rows.length.toLocaleString('en-IN')+' results';
    $('page').textContent = filtered.length ? (start+1)+'–'+Math.min(start+pageSize,filtered.length) : 'No matching rows';
    $('prev').disabled = !page;
    $('next').disabled = start+pageSize>=filtered.length;
    document.querySelector('.sheet-wrap').scrollTo(0,0);
  }
  function filter() {
    const q = $('find').value.trim().toLowerCase(), status=$('filter').value;
    const rows = status==='unchecked' ? report.rows.filter(r=>r.at(-1)==='Not checked') :
      status==='exceptions' ? report.exceptions : status==='all' ? report.rows : report.rows.filter(r=>r[0]===status);
    filtered = q ? rows.filter(row=>row.some((v,i)=>String(v??'').toLowerCase().includes(q) ||
      (typeof v==='number' && isAmount(i) && (v.toFixed(2).includes(q) || displayedAmount.format(v).includes(q))))) : rows;
    page = 0;
    renderRows();
  }
  $('filter').onchange = filter;
  $('find').oninput = filter;
  $('prev').onclick = () => { if (page>0) {page--; renderRows();} };
  $('next').onclick = () => { if ((page+1)*pageSize<filtered.length) {page++; renderRows();} };

  function auditTotals() {
    const details = node('details');
    details.id = 'report-details';
    details.append(node('summary',audit ? report.preview : annual ? 'Annual, quarterly and monthly totals' :
      tally ? 'Voucher checks' : bank ? 'Statement checks' : 'Source totals and monthly breakdown'));
    function table(headers,rows) {
      const region = node('div',undefined,'audit-table');
      region.tabIndex = 0;
      const grid = node('table');
      const top = grid.insertRow();
      for (const label of headers) top.append(node('th',label));
      for (const row of rows) {
        const tr = grid.insertRow();
        for (const [i,value] of row.entries()) {
          const money = headers[i].endsWith('(INR)') || bank && String(row[0]).endsWith('(INR)');
          tr.append(node('td',typeof value === 'number' ?
            money ? displayedAmount.format(value) : value.toLocaleString('en-IN',{maximumFractionDigits:2}) : value ?? '—'));
        }
      }
      region.append(grid);
      details.append(region);
    }
    if (audit) {
      const [head,...rows] = report.details[report.preview];
      const noun = mode==='vouchers' ? 'series' : 'groups';
      details.open = rows.length>0;
      if (rows.length) table(head,rows.slice(0,25));
      else details.append(node('p','No '+noun+' to show. Check the source rows below.'));
      if (rows.length>25) details.append(node('p','Showing the first 25 '+noun+'. Download the workbook for all '+noun+'.'));
      if (mode==='ageing') {
        const [customers,...balances] = report.details['Customer balances'];
        if (balances.length) table(customers,balances.slice(0,25));
        if (balances.length>25) details.append(node('p','Showing the first 25 customers. Download the workbook for all customers.'));
      }
    } else if (annual) {
      details.open = true;
      for (const key of ['Annual totals','Quarterly totals','Monthly totals']) {
        const [head,...rows] = report.details[key];
        table(head,rows);
      }
      table(['Balance checks','Statement'],report.balances.summary);
      details.append(node('p','The workbook also includes totals by ledger and the mapped source rows.','use-note'));
    } else if (bank) table(['Measure','Statement'],report.summary);
    else {
      const [headers,...months] = report.details['Monthly totals'];
      table(report.summary[0],report.summary.slice(1,8));
      table(headers,months);
      details.append(node('p','Amounts are in rupees. A dash means tax data is missing or incomplete. Months follow invoice dates.','use-note'));
    }
    $('totals').after(details);
  }

  function reviewSummaries() {
    if (!report.decisions?.length) return;
    const panel = node('fieldset');
    panel.id = 'row-decisions';
    panel.append(node('legend','Check possible summary rows'),
      node('p',report.pending ? 'Totals are provisional. Choose how to handle each row to enable downloads.' :
        'Your choices are recorded in the report. Changing the file or settings clears them.'));
    const singleOptions = [['','Choose…'],['keep','Keep transaction'],['exclude','Exclude summary row']];
    const pairOptions = [['','Choose…'],['keep','Keep both transactions'],['exclude','Exclude both rows'],
      ['split','Review rows separately']];
    const rowTitle = row => 'Row '+row.line+' · '+row.day+' · '+(row.movement<0 ? 'Debit' : 'Credit')+
      ' ₹'+displayedAmount.format(Math.abs(row.movement)/100);
    function update(line,value) {
      const previous = new Map(report.decisions.map(d=>[d.line,d.choice]));
      const decisions = new Map(previous);
      decisions.set(line,value);
      run(decisions,report.needsConfirmation,previous);
      const choices = $('row-decisions')?.querySelectorAll('select');
      if (choices) ([...choices].find(el=>!el.value) || choices[0]).focus();
    }
    for (const item of report.decisions) {
      const {pair,choice,line} = item;
      const split = pair && choice && typeof choice==='object';
      const action = select(pair ? pairOptions : singleOptions,split ? 'split' : choice || '');
      action.onchange = () => update(line,action.value==='split' ? {} : action.value);
      const label = field(split ? 'Rows '+line+' and '+pair.second : rowTitle(item),action);
      panel.append(label);
      if (!split) label.firstChild.append(node('small',item.description || 'No description'));
      if (!pair) {
        label.firstChild.append(node('small',item.reason+(item.balance==null?'':' · Balance ₹'+displayedAmount.format(item.balance/100))));
        continue;
      }
      const other = {line:pair.second,day:pair.otherDay,movement:-item.movement,description:pair.other,balance:pair.otherBalance};
      if (!split) {
        label.firstChild.append(node('small',rowTitle(other)+' · '+other.description),
          node('small','These rows may repeat a balance. If only one is a transaction, choose Review rows separately.'));
        continue;
      }
      label.firstChild.append(node('small','Keep each real transaction and exclude any repeated balance.'));
      for (const row of [item,other]) {
        const input = select(singleOptions,choice[row.line] || '');
        input.onchange = () => update(line,{...choice,[row.line]:input.value});
        const part = field(rowTitle(row),input);
        part.className = 'split-row';
        part.firstChild.append(node('small',row.description));
        if (row.balance!=null) part.firstChild.append(node('small','Balance ₹'+displayedAmount.format(row.balance/100)));
        panel.append(part);
      }
    }
    $('metrics').before(panel);
  }

  function show() {
    $('metrics').replaceChildren();
    for (const [name,value] of report.metrics) {
      const block = node('div');
      block.append(node('dt',name),node('dd',value));
      $('metrics').append(block);
    }
    // The bank reports already name any sheet that was not included.
    const missing = bank ? [] : sources.filter(s=>s?.unused).map(s=>(audit ? '' : (s===sources[0] ? 'Books' : filing())+': ')+s.unused);
    $('totals').textContent = [report.description,...missing].join(' ');
    if (tally) $('xml-actions').hidden = !report.xml;
    if (!bank) $('totals').classList.toggle('error',!!missing.length || !!audit && report.rows.some(row=>row[0]==='Invalid'));
    if (bank) $('totals').classList.toggle('error',report.balances.blocked || tally && !report.xml);
    $('download').disabled = !!report.pending;
    $('download-csv').disabled = !!report.pending || annual && report.details['Annual totals'].length===1;
    reviewSummaries();
    auditTotals();
    const tr = node('tr');
    for (const heading of report.columns) tr.append(node('th',heading));
    document.querySelector('.sheet-wrap thead').replaceChildren(tr);
    const options = $('filter');
    options.replaceChildren(new Option('All results','all'),new Option('Review only ('+report.exceptions.length+')','exceptions'));
    if (report.balances?.unchecked) options.add(new Option('Not checked ('+report.balances.unchecked+')','unchecked'));
    for (const status of new Set(report.rows.map(r=>r[0]))) options.add(new Option(status,status));
    $('results').hidden = false;
    filter();
    $('report-heading').focus({preventScroll:true});
    $('results').scrollIntoView({block:'start'});
  }
  $('run').onclick = () => run(pendingDecisions,bank && confirmCredits.checked);
  function run(decisions,confirmed,previous) {
    invalidate();
    try {
      if (audit) {
        report = AuditRecords.review(mode,sources[0],$('basis').value,$('as-of')?.value);
      } else if (bank) {
        const source = {...sources[0],confirmCredits:confirmed,decisions};
        const order = $('order').value;
        if (tally) report = Accounting.tally(source,order,{
          company:$('company').value,bank:$('bank-ledger').value,counter:$('counter').value
        });
        else report = annual ? Accounting.annual(source,order) : OfficeRecords.bank(source,order);
      } else report = OfficeRecords.reconcile(sources[0],sources[1],$('tolerance').value,filing());
      show();
    } catch (err) {
      message(err.message,true);
      if (err.code==='CONFIRM_CREDITS') {
        pendingDecisions = decisions;
        confirmCredits.parentElement.hidden = false;
        if (previous) {
          const undo = node('button','Undo change','btn-quiet');
          undo.type = 'button';
          undo.id = 'undo-exclusion';
          undo.onclick = () => run(previous,false);
          confirmCredits.parentElement.after(undo);
        }
        $('run').disabled = true;
        confirmCredits.focus();
      }
    }
  }

  function save(csv) {
    if (!report || report.pending || busy) return;
    const name = audit ? audit.slug : tally ? 'tally-review' : annual ? 'annual-summary' : bank ? 'bank-transactions' : filing().toLowerCase()+'-reconciliation';
    const all = [report.columns,...report.rows];
    try {
      if (csv) SheetIO.download(name+'.csv',SheetIO.csv(annual ? report.csv : all));
      else if (audit) {
        const s=sources[0];
        const summary=[...report.summary,[],['Source file',s.name],['Worksheet',s.sheet],...[s.numbering,s.unused].filter(Boolean).map(note=>['Check',note]),['Header row',s.header+1]];
        if (mode!=='vouchers') summary.push(['Text dates',s.dates+' first']);
        summary.push([],['Mapped field','Column','Heading']);
        for (const [key,col] of Object.entries(s.mapping))
          summary.push([fields[key][0],XLSX.utils.encode_col(col),String(s.rows[s.header][col]??'')]);
        SheetIO.download(name+'.xlsx',SheetIO.workbook({Summary:summary,Results:all,
          Exceptions:[report.columns,...report.exceptions],...report.details}));
      } else {
        const summary = [...report.summary,[],['Source','File','Sheet','Header row','Date format']];
        sources.forEach((s,i)=>summary.push([bank ? 'Bank' : i ? filing() : 'Books',s.name,s.sheet,s.header+1,s.dates+' first']));
        sources.forEach((s,i)=>[s.numbering,s.unused].filter(Boolean).forEach(note=>summary.push(['Check',(bank ? '' : (i ? filing() : 'Books')+': ')+note])));
        summary.push([],[tally ? 'Invalid rows and balance differences block XML. Check flagged vouchers before importing.' :
          'Invalid rows are excluded from totals. Possible duplicates remain included.']);
        if (!bank) summary.push(['Differences are books less return. Blank taxes mean unavailable or incomplete.']);
        const sheets = {Summary:summary,Exceptions:[report.columns,...report.exceptions],
          [tally?'Vouchers':bank?'Transactions':'Comparison']:all,...report.details};
        SheetIO.download(name+'.xlsx',SheetIO.workbook(sheets));
      }
    } catch {
      message('Could not export the full report. Try a smaller file or download the CSV.',true);
      $('message').scrollIntoView({block:'center'});
    }
  }
  $('download').onclick = () => save(false);
  $('download-csv').onclick = () => save(true);
})();
