'use strict';

(() => {
  const $ = id => document.getElementById(id);
  const form = $('inputs');
  const kind = document.body.dataset.tool;
  const calc = {...Calculations,
    ...(typeof TaxWorksheets === 'undefined' ? {} : TaxWorksheets),
    ...(typeof ProfessionalTax === 'undefined' ? {} : ProfessionalTax),
    ...(typeof GSTSupply === 'undefined' ? {} : GSTSupply),
    ...(typeof WorkingCapital === 'undefined' ? {} : WorkingCapital),
    ...(typeof ProjectFinance === 'undefined' ? {} : ProjectFinance)};
  const el = (tag, text) => {
    const element = document.createElement(tag);
    if (text !== undefined) element.textContent = text;
    return element;
  };
  const firstLoan = kind === 'dscr' && $('loans').firstElementChild.cloneNode(true);
  const repeat = kind === 'rcm' ? {group:'supplies',name:'Supply',add:'add-supply',limit:12} :
    kind === 'idc' ? {group:'draws',name:'Draw',add:'add-draw',limit:24} :
    kind === 'collateral' ? {group:'assets',name:'Asset',add:'add-asset',limit:8} : null;
  const firstRow = repeat && $(repeat.group).firstElementChild.cloneNode(true);
  let current, scenario = 12;
  let openSchedules;

  function readInputs() {
    const fields = Object.fromEntries(new FormData(form));
    if (kind==='sensitivity') fields.scenario = scenario;
    if (kind === 'dscr') fields.loans = Array.from(form.querySelectorAll('.loan'), row => ({
      principal: row.querySelector('[name=principal]').value, interest: row.querySelector('[name=interest]').value
    }));
    if (repeat) fields[repeat.group] = Array.from($(repeat.group).children, row =>
      Object.fromEntries([...row.querySelectorAll('input,select')].map(field => [field.name,field.value])));
    return fields;
  }

  // Group rupees for reading without moving the caret during edits.
  const grouped = new WeakMap();
  function formatMoney(field) {
    if (grouped.get(field) === field.value) return;
    grouped.delete(field);
    // Only wrapped amounts participate in grouping. Standalone controls
    // include text identifiers where even a leading zero is significant.
    if (!field.matches('span.control:not(.rate) > input') || ['term','years','month','months'].includes(field.name)) return;
    const raw = field.value.trim();
    if (!/^-?\d{1,12}(\.\d{1,2})?$/.test(raw)) return;
    const [whole, fraction] = raw.split('.');
    field.value = Number(whole).toLocaleString('en-IN') + (fraction ? '.' + fraction : '');
    if (field.value.includes(',')) grouped.set(field,field.value);
  }

  function showRule(key) {
    const [,section,rate,limit] = calc.rules[key];
    const monthly = section === '2(ii)';
    const scope = monthly ? 'month' : 'tax year';
    const threshold = section === '6(i)' ? 'Over ₹30,000 per sum or ₹1,00,000 per tax year' :
      limit ? 'Over ₹'+limit.toLocaleString('en-IN')+' per '+scope : 'No minimum amount';
    $('rule').textContent = 'Section 393(1) · Row '+section+' · '+rate+'% · '+threshold;
    $('period').textContent = 'Use the same payee and category for this '+scope+'. Enter zero if there are no earlier payments or deductions.';
  }

  function draw(result) {
    const visual = $('visual');
    visual.replaceChildren();
    if (kind==='viability') {
      for (const [name,,rating,,minimum] of result.sheets.Scorecard.slice(1)) {
        const line = el('div');
        line.className = 'factor-score';
        const track = el('span'), fill = el('i');
        fill.style.width = rating*20+'%';
        track.append(fill);
        if (minimum==='Below minimum') line.classList.add('weak');
        line.append(el('span',name),track,el('strong',rating+'/5'));
        visual.append(line);
      }
    }
    if (result.bars) {
      const total = result.bars.reduce((sum, pair) => sum + pair[1],0);
      const bar = el('div');
      bar.className = 'proportion';
      bar.setAttribute('aria-hidden','true');
      const legend = el('div');
      legend.className = 'legend';
      for (const [label,value] of result.bars) {
        const percent = total ? 100*value/total : 0;
        const segment = el('span');
        segment.style.width = percent+'%';
        bar.append(segment);
        legend.append(el('span',label+' '+Number(percent.toFixed(1))+'%'));
      }
      if (result.barTitle) visual.append(el('p',result.barTitle));
      visual.append(bar, legend);
    }
    if (kind === 'investment') {
      const chart = el('div');
      chart.className = 'flow-chart';
      const max = Math.max(...result.schedule.map(row => Math.abs(row[1])),1);
      for (const [period,amount] of result.schedule) {
        const column = el('span');
        column.title = 'Period '+period+' · '+calc.inr(amount);
        const bar = el('i');
        if (amount < 0) bar.className = 'outflow';
        bar.style.height = Math.abs(amount) / max * 49 + '%';
        if (amount) bar.style.minHeight = '2px';
        column.append(bar);
        chart.append(column);
      }
      chart.setAttribute('aria-hidden','true');
      const legend = el('div');
      legend.className = 'legend';
      legend.append(el('span','Receipts'),el('span','Payments'));
      visual.append(chart, legend);
    }
  }

  function ledger(result) {
    if (!$('ledger')) return;
    $('ledger').hidden = !result;
    const body = document.querySelector('#ledger tbody');
    body.replaceChildren();
    if (!result) return;
    const header = el('tr');
    for (const text of result.headings) header.append(el('th',text));
    document.querySelector('#ledger thead').replaceChildren(header);
    const fragment = document.createDocumentFragment();
    for (const [index,...values] of result.schedule) {
      const row = el('tr');
      if (kind === 'professionalTax' && index === $('period').value) row.setAttribute('aria-current','true');
      row.append(el('th',index), ...values.map(x => el('td',typeof x==='number'?calc.inr(x):x)));
      fragment.append(row);
    }
    body.append(fragment);
    body.parentElement.parentElement.scrollTop = 0;
  }

  function report(sheets) {
    const section = $('report');
    if (!section) return;
    section.hidden = !sheets;
    const container = $('schedules');
    // Keep only the expanded titles during an invalid edit, never stale results.
    if (container.childElementCount) {
      openSchedules = new Set([...container.querySelectorAll('details[open] summary')].map(s=>s.textContent));
    }
    container.replaceChildren();
    if (!sheets) return;
    const fmt = new Intl.NumberFormat('en-IN',{minimumFractionDigits:2,maximumFractionDigits:2});
    const display = (value,column) => {
      if (typeof value!=='number') return value;
      switch (current.formats?.[column]) {
        case '0': return String(value);
        case '0"%"': return value+'%';
        case '0.0': return value.toFixed(1);
        default: return fmt.format(value);
      }
    };
    for (const [title,[header,...body]] of Object.entries(sheets)) {
      if (title==='Summary') continue;
      const details = el('details'), scroll = el('div'), table = el('table');
      details.open = openSchedules?.has(title) ?? !container.childElementCount;
      details.append(el('summary',title));
      scroll.className = 'scroll-table';
      scroll.tabIndex = 0;
      table.setAttribute('aria-label',title);
      table.createTHead().insertRow().append(...header.map(h=>el('th',h)));
      const rows = table.createTBody();
      const matrix = kind==='sensitivity' && title==='NPV grid (INR)';
      if (matrix) {
        table.className = 'scenario-grid';
        // The persistent results heading already announces selection changes.
        details.append(el('p',current.label+' · '+current.value));
      }
      if (title==='Review notes') table.className = 'review-notes';
      for (const [i,[name,...values]] of body.entries()) {
        rows.insertRow().append(el('th',display(name,header[0])),...values.map((x,j)=>{
          const label = display(x,header[j+1]);
          if (!matrix) return el('td',label);
          const cell = el('td'), button = el('button',label);
          button.type = 'button';
          button.dataset.scenario = i*5+j;
          button.setAttribute('aria-label','Receipts '+name+', costs '+header[j+1]+', NPV '+calc.inr(Math.round(x*100)));
          button.setAttribute('aria-pressed',String(i*5+j===scenario));
          if (x<0) button.className = 'loss';
          cell.append(button);
          return cell;
        }));
      }
      scroll.append(table);
      details.append(scroll);
      container.append(details);
    }
  }

  function updateHeadCounts(counts) {
    form.querySelectorAll('.tax-head').forEach((section,i) => {
      const blank = [...section.querySelectorAll('input')].filter(field=>!field.value.trim()).length;
      const message = blank ? blank+' blank' : counts ? counts[i]+' of 3 differ' : 'Pending review';
      section.querySelector('small').textContent = message;
    });
  }

  // Preserve only the user's own category-specific inputs when switching.
  // Adjusted total turnover and ledger balances are shared across categories.
  const routeDrafts = new Map();
  let refundRoute, showingExample = false;
  const worksheet = typeof TaxWorksheets !== 'undefined';

  function configureWorksheet() {
    $('example').textContent = showingExample ? 'Show my figures' : 'Load example';
    $('example').setAttribute('aria-pressed',String(showingExample));
    $('sample-notice').hidden = !showingExample;
    $('scope').textContent = showingExample ? 'Editing returns to your figures.' : 'Your figures stay in this tab.';
    $('download').querySelector('span').textContent = showingExample ? 'Download example workbook' : 'Download Excel workbook';
    $('report').querySelector('h2').textContent = showingExample ? 'Example workbook preview' : 'Workbook preview';
    $('sheet-start').hidden = true;
  }

  function update() {
    if (kind === 'gstRefund') {
      const route = $('route').value;
      if (refundRoute && route !== refundRoute) {
        const previous = {};
        for (const id of ['supply','credit','all','output']) {
          const field = $(id);
          previous[id] = grouped.get(field)===field.value ? field.value.replaceAll(',','') : field.value;
          field.value = routeDrafts.get(route)?.[id] ?? '';
          formatMoney(field);
        }
        routeDrafts.set(refundRoute,previous);
      }
      refundRoute = route;
      const inverted = route === 'inverted';
      $('inversion').hidden = $('inversion').disabled = !inverted;
      $('basis').textContent = inverted ?
        'Use inverted supply turnover and Net ITC on inputs only. Both categories share adjusted turnover and ledger balances.' :
        'Use export turnover and Net ITC on inputs and input services. Both categories share adjusted turnover and ledger balances.';
    }
    if (kind === 'professionalTax') ProfessionalTax.configure(form);
    if (kind === 'placeOfSupply') GSTSupply.configurePlace(form);
    if (kind === 'gstDelay') {
      const nil = $('status').value === 'nil';
      const is3B = $('formType').value === '3b';
      $('status').options[1].textContent = is3B ? 'Nil tax liability' : 'Nil outward supplies';
      $('prior').disabled = $('prior').closest('label').hidden = nil;
      $('cash-inputs').disabled = $('cash-inputs').hidden = nil || !is3B;
      $('rule').textContent = nil ? '₹20 a day · ₹500 maximum' : '₹50 a day · Cap based on previous financial year turnover';
    }
    if (kind === 'composition') {
      const [,percent,basis] = calc.compositionRules[$('scheme').value];
      const services = $('scheme').value === 'services';
      $('band').disabled = $('band').closest('label').hidden = services;
      $('band-help').hidden = services;
      $('basis').textContent = basis+' this quarter';
      $('rule').textContent = percent+'% combined · '+(services ? '₹50 lakh' :
        $('band').value === 'standard' ? '₹1.5 crore' : '₹75 lakh')+' turnover limit';
    }
    if (kind === 'depreciation') {
      const reducing = $('method').value === 'wdv';
      $('rate').disabled = $('rate').closest('label').hidden = !reducing;
      $('years-label').textContent = reducing ? 'Projection years' : 'Useful life (years)';
    }
    const data = readInputs();
    if (kind === 'cma') {
      data.year = data.year.trim();
      const y = Number(data.year);
      $('periods').textContent = /^\d{4}$/.test(data.year) && y>=1901 && y<=9997 ?
        'Estimate to March '+(y+1)+' · Projection to March '+(y+2) : 'Enter the four-digit year of the latest actual accounts.';
    }
    if (kind === 'tds') showRule(data.category);
    current = null;
    try {
      if (worksheet) configureWorksheet();
      if (showingExample) {
        current = TaxWorksheets.example(kind);
        current.sheets.Summary.unshift(['EXAMPLE','Illustrative figures only']);
      } else {
        current = calc[kind](data);
        if (kind==='annualReturn') updateHeadCounts(current.headCounts);
      }
    } catch (error) {
      if (kind==='annualReturn') updateHeadCounts();
      const empty = worksheet && !showingExample &&
        [...form.querySelectorAll('input')].every(field => field.value===field.defaultValue);
      if (empty) $('sheet-start').hidden = false;
      $('problem').textContent = empty ? '' : error.message;
      $('problem').hidden = empty;
      $('answer').hidden = true;
      $('download').disabled = true;
      ledger(null);
      report(null);
      return;
    }
    $('problem').hidden = true;
    $('answer').hidden = false;
    $('download').disabled = false;
    $('metric').textContent = current.label;
    $('value').textContent = current.value;
    if ($('date-warning')) {
      $('date-warning').hidden = !current.warning;
      $('date-warning').textContent = current.warning;
    }
    $('breakdown').replaceChildren();
    for (const [label,value] of current.rows) {
      $('breakdown').append(el('dt',label), el('dd',value));
    }
    $('explanation').textContent = current.note;
    $('explanation').classList.toggle('adjusted', !!(current.adjusted || current.mismatch));
    draw(current);
    ledger(current);
    report(current.sheets);
  }

  // Schedules contain plain numeric rupees. Other exports include inputs and scope.
  function download() {
    if (typeof GSTSupply !== 'undefined' || typeof TaxWorksheets !== 'undefined' || kind === 'professionalTax') update();
    if (!current) return;
    if (current.sheets) {
      try {
        SheetIO.download('removepaper-'+kind+(showingExample ? '-example' : '')+'.xlsx',SheetIO.workbook(current.sheets,{report:true,formats:current.formats}));
        $('problem').hidden = true;
      } catch {
        $('problem').textContent = 'Excel export failed. Reload the page and try again.';
        $('problem').hidden = false;
      }
      return;
    }
    const rows = [];
    if (current.csvRows) {
      rows.push(...current.csvRows);
    } else if (current.schedule) {
      const headers = current.headings.map((heading,i) => i ? heading + ' (INR)' : heading);
      if (current.adjusted) headers.push('Final payment adjustment');
      rows.push(headers);
      for (const [period,...values] of current.schedule) {
        const row = [period,...values.map(v => (v/100).toFixed(2))];
        if (current.adjusted) row.push(period === current.schedule.length ? current.note : '');
        rows.push(row);
      }
    } else {
      rows.push(['RemovePaper',document.querySelector('h1').textContent],['Scope',$('scope').textContent]);
      if ($('rule')) rows.push(['Rule',$('rule').textContent]);
      for (const field of form.querySelectorAll('input, select')) {
        const title = field.closest('label').firstElementChild.textContent;
        const prefix = field.closest('.loan') ? 'Loan ' + (Array.from($('loans').children).indexOf(field.closest('.loan'))+1) + ' · ' : '';
        rows.push([prefix + title,field.tagName === 'SELECT' ? field.selectedOptions[0].textContent : field.value.trim().replace(/[₹,\s]/g,'')]);
      }
      rows.push([], [current.label,current.value], ...current.rows, ['Note',current.note]);
    }
    const csv = rows.map(row => row.map(value => '"' + String(value).replaceAll('"','""') + '"').join(',')).join('\r\n');
    const url = URL.createObjectURL(new Blob(['\ufeff',csv],{type:'text/csv;charset=utf-8'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'removepaper-'+kind+'.csv';
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
  }

  function reset(clear) {
    showingExample = false;
    if (worksheet && clear) {
      // Keep the chosen regime, pay runs and refund route.
      for (const field of form.querySelectorAll('input')) field.value = field.defaultValue;
      routeDrafts.clear();
    } else form.reset();
    refundRoute = undefined;
    if (kind==='annualReturn') {
      form.querySelectorAll('.tax-head').forEach((section,i)=>section.open = i===0);
    }
    if (kind === 'professionalTax') {
      $('changes').open = false;
      if (clear) for (const field of form.querySelectorAll('select')) field.value = '';
    }
    if (typeof GSTSupply !== 'undefined') GSTSupply.reset(form, clear);
    scenario = 12;
    if (repeat) {
      $(repeat.group).replaceChildren(firstRow.cloneNode(true));
      $(repeat.add).disabled = false;
    }
    if (firstLoan) {
      $('loans').replaceChildren(firstLoan.cloneNode(true));
      $('add-loan').disabled = false;
    }
    if (clear) {
      if (!worksheet) for (const field of form.querySelectorAll('input,textarea')) field.value = '';
      if (kind==='viability') for (const field of form.querySelectorAll('select')) field.value = '';
      if (kind==='collateral') form.elements.namedItem('claims').value = '0';
      if (kind === 'gstDelay') {
        for (const field of $('cash-inputs').querySelectorAll('input')) field.value = '0';
      }
      if (kind === 'tds') $('previous').value = $('withheld').value = '0';
      const first = ['gstTds','professionalTax','gstRefund','salaryTds'].includes(kind) ? form.querySelector('select') :
        form.querySelector('input,textarea') || form.querySelector('select');
      first.focus();
    }
    form.querySelectorAll('input').forEach(formatMoney);
    update();
  }

  if (kind==='sensitivity') $('schedules').addEventListener('click',event=>{
    const choice = event.target.closest('[data-scenario]');
    if (!choice) return;
    const scroll = choice.closest('.scroll-table').scrollLeft;
    scenario = Number(choice.dataset.scenario);
    update();
    const active = $('schedules').querySelector('[aria-pressed="true"]');
    active.closest('.scroll-table').scrollLeft = scroll;
    active.focus({preventScroll:true});
  });

  if (repeat) $(repeat.add).onclick = () => {
    const rows = $(repeat.group);
    const row = firstRow.cloneNode(true);
    for (const field of row.querySelectorAll('input')) field.value = field.name === 'claims' ? '0' : '';
    const remove = el('button','Remove '+repeat.name.toLowerCase());
    remove.type = 'button';
    remove.className = 'link';
    remove.onclick = () => {
      row.remove();
      [...rows.children].forEach((item,i) => item.querySelector('legend').textContent = repeat.name+' '+(i+1));
      $(repeat.add).disabled = false;
      $(repeat.add).focus();
      update();
    };
    row.append(remove);
    rows.append(row);
    row.querySelector('legend').textContent = repeat.name+' '+rows.children.length;
    $(repeat.add).disabled = rows.children.length >= repeat.limit;
    row.querySelector('input').focus();
    update();
  };
  if (kind === 'gstDelay') $('formType').addEventListener('input', () => {
    $('status').value = 'regular';
  });
  if (firstLoan) $('add-loan').onclick = () => {
    const loan = firstLoan.cloneNode(true);
    for (const field of loan.querySelectorAll('input')) {
      field.removeAttribute('id');
      field.value = '0';
    }
    const remove = el('button','Remove loan');
    remove.type = 'button';
    remove.className = 'link';
    remove.onclick = () => {
      loan.remove();
      $('add-loan').disabled = false;
      $('add-loan').focus();
      update();
    };
    loan.append(remove);
    $('loans').append(loan);
    $('add-loan').disabled = $('loans').children.length >= 12;
    loan.querySelector('input').select();
    update();
  };
  if (kind === 'tds') {
    for (const [key,[label]] of Object.entries(calc.rules)) $('category').add(new Option(label,key));
    // Do not silently carry payments for one category into a different threshold.
    $('category').addEventListener('input', () => {
      $('previous').value = $('withheld').value = '0';
    });
  }
  form.addEventListener('submit', event => event.preventDefault());
  // Wait for an edit so focus and select-all still work normally. Only strip
  // separators we added, never commas from a pasted replacement.
  form.addEventListener('beforeinput', e => {
    const field = e.target;
    if (!grouped.has(field) || grouped.get(field) !== field.value) return;
    grouped.delete(field);
    if (field.selectionStart === 0 && field.selectionEnd === field.value.length) return;
    const digits = index => field.value.slice(0,index).replaceAll(',','').length;
    const start = digits(field.selectionStart), end = digits(field.selectionEnd);
    field.value = field.value.replaceAll(',','');
    field.setSelectionRange(start,end);
  });
  form.addEventListener('focusout', e => {
    if (e.target.tagName === 'INPUT') formatMoney(e.target);
  });
  form.addEventListener('input',event=>{
    const field = event.target;
    showingExample = false;
    if (kind==='viability' && field.name.startsWith('note')) {
      // Keep pasted text consistent with what the workbook can store.
      const text = calc.cleanEvidence(field.value);
      if (text!==field.value) {
        const {selectionStart,selectionEnd} = field;
        field.value = text;
        field.setSelectionRange(selectionStart,selectionEnd);
      }
    }
    update();
  });
  if (kind==='annualReturn') $('fill-zero').onclick = () => {
    showingExample = false;
    for (const field of form.querySelectorAll('input')) if (!field.value.trim()) field.value='0';
    update();
  };
  if (worksheet) {
    $('example').onclick = () => {
      showingExample = !showingExample;
      update();
      if (showingExample) $('results').focus();
    };
    $('resume').onclick = () => {
      showingExample = false;
      update();
      $('example').focus();
    };
  } else $('example').onclick = () => reset(false);
  $('clear').onclick = () => reset(true);
  $('download').onclick = download;
  reset(false);
})();
