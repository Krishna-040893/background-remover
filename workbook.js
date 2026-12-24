'use strict';

// Text and edits are keyed by the original page, so they follow reordering and Undo.
const Workbook = (() => {
  const $ = id => document.getElementById(id);
  let api, failedPages, tables = new WeakMap();

  async function rowsOf(item, number) {
    const page = await api.getPreview(item);
    const content = await page.getTextContent();
    page.cleanup();
    // Show a character without a text code as � so a missing digit stays visible.
    // Some fonts report "-" as one of the Unicode hyphens, which Excel does not read as a minus.
    const words = content.items.map(t => t.str ? {...t, str:t.str.replace(/[\u0000-\u001f\u007f-\u009f]/g,'\ufffd').replace(/[\u2010\u2011]/g,'-')} : t)
      .filter(t => t.str?.trim());
    if (!words.length) return [];
    // Some fonts store glyph numbers instead of letters. The page looks normal but its text is meaningless.
    const text = words.map(t => t.str).join('').replace(/\s/g,'');
    const unreadable = text.match(/\ufffd/g)?.length || 0;
    if (unreadable > text.length*.01) {
      throw Error('Output page ' + number + ' looks normal but its text codes are unreadable. Exclude this page. PDF OCR may read it if it is in English.');
    }
    if (words.length > 20000) throw Error('This page is too dense. Try a smaller table.');
    // Use the main text direction so a sideways scan with a text layer still has horizontal rows.
    const angles = [0,0,0,0];
    for (const {transform:[a,b], str} of words) {
      angles[(Math.round(Math.atan2(b,a)*2/Math.PI)+4)%4] += str.length;
    }
    const angle = angles.indexOf(Math.max(...angles)) * Math.PI/2;
    const c = Math.cos(angle), s = Math.sin(angle);
    const pieces = words.map(({str,transform:[a,b,,,x,y],width,spaced}) => ({
      text:str.trim(), x:c*x+s*y, y:s*x-c*y, size:Math.hypot(a,b), width, spaced
    })).sort((a,b) => a.y-b.y);
    const lines = [];
    for (const piece of pieces) {
      const last = lines.at(-1);
      if (!last || piece.y-last[0].y > Math.max(1.5,piece.size*.35)) lines.push([piece]);
      else last.push(piece);
    }
    // Narrow columns can be a single space apart. Split them at a date or an
    // amount only if its edge lines up with at least two other lines.
    const dash = '[+\\-\\u2212\\u2013]', currency = '(?:₹|Rs\\.?|INR|[$€£]|USD|EUR|GBP)';
    const drcr = '\\(?(?:cr|dr)\\.?\\)?', lead = '(?:\\(-\\)|\\(|' + dash + ')?\\s*' + currency + '?\\s*(?:\\(|' + dash + ')?\\s*';
    const pattern = text => RegExp('^(?:' + text + ')$', 'i');
    // Two decimals, grouped whole rupees or a decimal comma.
    const amount = pattern(lead + '(?:\\d[\\d,]*\\.\\d{2}|\\d{1,3}(?:,\\d{2,3})+|\\d{1,3}(?:\\.\\d{3})*,\\d{2})\\s*\\)?(?:\\s*(?:%|\\*|/-|' + dash + '|' + drcr + '))?');
    const day = /^\d{1,4}[-/.](?:\d{1,2}|[a-z]{3,9})[-/.]\d{2,4}$/i;
    // A sign, currency or Dr/Cr mark printed a space away still belongs to its
    // number. A drawn space proves it. Some files only leave a gap, which can
    // also be the edge of a column with "-" for nil.
    const figure = pattern(lead + '(?:\\d[\\d,]*\\.?\\d*|\\.\\d+|\\d{1,3}(?:\\.\\d{3})*,\\d{2})\\s*\\)?(?:%|\\*|/-|' + drcr + ')?');
    const sign = pattern(dash);
    const before = pattern('\\(-\\)|\\(|(?:\\(|' + dash + ')?\\s*' + currency);
    const after = pattern('%|\\)|/-|' + drcr + '|\\)\\s*(?:cr|dr)\\.?');
    const drawn = pieces.some(p => p.spaced);
    const gap = (a,b) => (b.x-a.x-a.width)/b.size;
    const joined = (a,b) => ({...a, text:a.text + (gap(a,b) > .1 ? ' ' : '') + b.text,
      width:Math.max(a.x+a.width,b.x+b.width)-a.x});
    const near = (a,b) => gap(a,b) < .1 || (gap(a,b) < .85 && (b.spaced || !drawn));
    // Where numbers and unattached dashes sit on each line. A dash stands for nil,
    // even one drawn space from the next amount, if another line has a number in
    // its place and one in the next column, or the two sit under different headings.
    lines.forEach(line => {
      line.sort((a,b) => a.x-b.x);
      // "- -" is one mark.
      for (let i = line.length-2; i >= 0; i--) {
        if (/^[-\u2013]$/.test(line[i].text) && /^[-\u2013](?: [-\u2013])*$/.test(line[i+1].text) &&
          line[i+1].spaced && gap(line[i],line[i+1]) < .85) line.splice(i,2,joined(line[i],line[i+1]));
      }
    });
    const places = lines.map(line => line.filter((p,i) => figure.test(p.text) || (sign.test(p.text) &&
      !(line[i+1] && gap(p,line[i+1]) < .85) && !(line[i-1] && gap(line[i-1],p) < .85))));
    const left = p => p.x, right = p => p.x+p.width;
    const level = (a,b,edge) => Math.abs(edge(a)-edge(b)) < 1;
    // Words of a sentence can line up by chance, so look only at money headings
    // in a line without six words in a row, unless most of those are money headings too.
    const sentence = line => line.some((_,i) => i > 4 && line.slice(i-4,i+1).every((p,j) => gap(line[i-5+j],p) < .85) &&
      line.slice(i-5,i+1).filter(p => money.test(p.text)).length < 4);
    const money = /^\W*(?:(?:closing|running|available|net|total)?\s*(?:balance|bal|amount|amt|total)|deposits?|withdrawals?|debits?|credits?|receipts?|payments?|paid(?: in| out)?|money(?: in| out)?|inflows?|outflows?|lodge?ments?|[cisu]?gst|cess|inr|rs|dr|cr)\b[^a-z]*(?:(?:amount|amt|inr|rs)\W*)*$/i;
    const headings = lines.map((line,n) => [line,n]).filter(([line]) => !sentence(line) && line.some((p,i) => i && gap(line[i-1],p) > .85) &&
      !line.some(p => figure.test(p.text)) && line.filter(p => money.test(p.text)).length > 1);
    // Where each heading starts. "Credit Amount", "Paid Out" and "Debit / Credit" are one heading each.
    // "Credit Balance" is two only if the rows below have enough numbers for that.
    const begins = /^\W*(?:debits?|credits?|deposits?|withdrawals?|receipts?|payments?|paid|money|closing|running|available|net|total|balance|bal|inflows?|outflows?|lodge?ments?|[cisu]?gst|cess|dr|cr)\b/i;
    const prefix = /^\W*(?:opening|closing|running|available|net|total)$/i;
    const starts = headings.map(([line,n],h) => {
      const list = line.map((p,i) => ({x:p.x, money:money.test(p.text) || begins.test(p.text), close:i > 0 && gap(line[i-1],p) < .85, previous:line[i-1]}))
        .filter(p => !p.close || (p.money && !/^\W*(?:amount|amt|inr|rs)\b/i.test(line.find(q => q.x === p.x).text) &&
          !prefix.test(p.previous.text) && !p.previous.text.endsWith('/')));
      const first = list.find(p => p.money)?.x, below = lines.slice(n+1,headings[h+1]?.[1]);
      const numbers = Math.max(0,...below.map(row => row.filter(p => figure.test(p.text) && right(p) > first).length));
      const kept = numbers < 2 || list.filter(p => p.money).length > numbers+1 ? list.filter(p => !p.close) : list;
      kept.forEach((p,i) => { p.end = right(line.findLast(q => !kept[i+1] || q.x < kept[i+1].x)); });
      // A heading that starts inside a number below it is not left-aligned.
      const leftAligned = !kept.some(p => p.money && below.some(row => row.some(q => figure.test(q.text) && p.x > q.x+1 && p.x < right(q))));
      return [kept,n,leftAligned];
    });
    // In an empty column nearly every row has its dash in the same place. A minus
    // moves with the width of its amount and is missing from positive rows.
    const original = lines.map(line => [...line]), summary = /\b(?:balance|total|opening|closing|brought|carried|[bc]\/f)\b/i;
    const empty = (mark,mate,edge) => [right,left].some(side => {
      const rows = original.filter(line => line.some(q => figure.test(q.text) && level(q,mate,side)) && !line.some(p => summary.test(p.text)));
      return rows.filter(line => line.some(p => sign.test(p.text) && level(p,mark,edge))).length > rows.length*.8;
    });
    // The dash and the amount beside it sit under two different headings.
    const titled = (a,b,row) => {
      const [first,last] = a.x < b.x ? [a,b] : [b,a];
      const back = Math.max(-Infinity,...original[row].filter(p => right(p) < first.x+1 && p !== first).map(right));
      // The nearest headings above. Titles further up can use the same words.
      const [list,n,leftAligned] = starts.findLast(([,n]) => n < row) || [[]];
      const own = list.findLast(p => p.x < right(first)), other = list.find(p => p.x > right(first));
      // The dash is under its heading, or the headings are left-aligned and the amount starts at the other one.
      return own?.money && own.x > back-1 && other?.money && other.x < right(last) &&
        (own.end > first.x || (leftAligned && other.x < last.x+1)) &&
        // Numbers in an empty column would end where its dashes do.
        !original.slice(n+1).some(line => line.some(p => figure.test(p.text) && right(p) > own.x+1 && right(p) < right(first)-1));
    };
    // Only text typed in fixed columns leaves a doubt. Elsewhere a space typed after the dash makes it a minus.
    const typed = line => {
      const widths = line.filter(p => p.text.length > 1).map(p => p.width/p.text.length/p.size);
      return widths.length > 1 && Math.max(...widths) < Math.min(...widths)*1.03;
    };
    const fixed = original.map(typed);
    let unsure = false;
    const nil = (mark,mate,row,edge) => {
      if (places.some((list,n) => n !== row && list.some(p => level(p,mark,edge) &&
        list.some(q => q !== p && (level(q,mate,left) || level(q,mate,right)))))) return true;
      if (!fixed[row] || !empty(mark,mate,edge)) return false;
      if (mate.x > mark.x) unsure = true;
      return titled(mark,mate,row);
    };
    lines.forEach((line,row) => {
      for (let i = line.length-2; i >= 0; i--) {
        const mark = line[i], value = line[i+1], previous = line[i-1];
        if (!figure.test(value.text)) continue;
        if (/^(?:[-\u2013](?: ?[-\u2013])+|nil)$/i.test(mark.text)) mark.alone = true;
        else if (before.test(mark.text) && gap(mark,value) < .85) line.splice(i,2,joined(mark,value));
        else if (sign.test(mark.text)) {
          const space = gap(mark,value), back = previous ? gap(previous,mark) : Infinity;
          const tied = back < .85 && (mark.spaced || !drawn);
          // A dash inside text, as in "New Delhi - 110001".
          if (tied && !figure.test(previous.text) && !amount.test(value.text)) continue;
          const trailing = tied && mark.spaced && figure.test(previous.text) && !nil(mark,previous,row,left);
          if (space > .15 && nil(mark,value,row,right)) mark.alone = !trailing;
          else if (tied && !figure.test(previous.text) && nil(mark,value,row,left)) mark.alone = true;
          else if (space < .15 || (value.spaced && space < .85)) {
            // "10.00 - 5.00" in one run of text could be a range or two amounts.
            if (!(back < .1 && space > .1)) line.splice(i,2,{...joined(mark,value), hold:tied && space > .1});
          } else if (drawn) mark.alone = !tied && back > .1;
          else if (back > space+.15 && space < .65) {
            line.splice(i,2,joined(mark,value));
          } else mark.alone = back > space-.05;
        }
      }
      // In "Dr 500.00 Cr 900.00" each mark belongs to the amount after it.
      const marks = pattern(drcr), first = line.find(p => marks.test(p.text) || amount.test(p.text));
      const prefixed = first && marks.test(first.text);
      for (let i = 1; i < line.length; i++) {
        const value = line[i-1], mark = line[i];
        if (!figure.test(value.text) || gap(value,mark) > .85) continue;
        const minus = sign.test(mark.text);
        if (minus && nil(mark,value,row,left)) mark.alone = true;
        if (mark.text[0] === ')' ? value.text.includes('(') : marks.test(mark.text) ? near(value,mark) && !prefixed :
            minus ? mark.spaced && !mark.alone : after.test(mark.text)) {
          line.splice(--i,2,joined(value,mark));
        }
      }
    });
    const value = text => amount.test(text) || day.test(text);
    const edges = {left:new Map(), right:new Map()};
    lines.forEach((line,i) => line.forEach(piece => {
      for (const [side,at] of [['left',piece.x],['right',piece.x+piece.width]]) {
        const spot = Math.round(at);
        if (!edges[side].has(spot)) edges[side].set(spot, new Set());
        edges[side].get(spot).add(i);
      }
    }));
    // Amounts that stand apart from any text show where a column ends.
    const apart = lines.map(line => line.filter((p,i) => amount.test(p.text) &&
      (!i || gap(line[i-1],p) > .85 || value(line[i-1].text))).map(right));
    const total = (word) => apart.filter(list => list.some(end => Math.abs(end-right(word)) < 1)).length > 2;
    const lined = (side,at) => new Set([-1,0,1].flatMap(d => [...edges[side].get(Math.round(at)+d) || []])).size > 2;
    // After a drawn space, split only at a value or after a cell that is just a date.
    const split = (last,word) => word.spaced ?
      (amount.test(word.text) && (value(last.tail) || total(word))) || day.test(last.text) :
      value(word.text) || value(last.tail);
    // Where the page draws its spaces, two numbers with only a gap between them are two cells.
    // Leave plain digits together, as in "98 452" or a phone number.
    const apartFrom = (last,word) => drawn && !word.spaced && word.x-last.end > word.size*.2 &&
      [last.tail,word.text].every(text => figure.test(text) && /\d[.,]\d/.test(text));
    const separate = (last,word) => !word.hold && word.x-last.end > word.size*.1 &&
      (apartFrom(last,word) || word.alone || last.alone || (split(last,word) && (lined('left',word.x) || lined('right',word.x+word.width))));
    const columns = [];
    const rows = lines.map(line => {
      const cells = [];
      for (const word of line.sort((a,b) => a.x-b.x)) {
        const last = cells.at(-1);
        if (last && word.x-last.end < word.size*.85 && !separate(last,word)) {
          last.text += (word.x-last.end > word.size*.1 ? ' ' : '') + word.text;
          last.end = Math.max(last.end, word.x + word.width);
          last.tail = word.text;
        } else cells.push({...word, end:word.x + word.width, tail:word.text});
      }
      let previous = -Infinity;
      for (const cell of cells) {
        // Allow right-aligned amounts to share a column even if the number of digits differs.
        // Take the nearest match to the right of the previous cell, so cells keep their order.
        const numeric = /^[\d.,()+\- ]+$/.test(cell.text) || amount.test(cell.text);
        const off = col => Math.min(Math.abs(col.x-cell.x), numeric ? Math.abs(col.end-cell.end) : Infinity);
        const column = columns.filter(col => col.x > previous &&
          (Math.abs(col.x-cell.x) < 7 || (numeric && Math.abs(col.end-cell.end) < 5)))
          .sort((a,b) => off(a)-off(b))[0];
        cell.column = column || {x:Math.max(cell.x,previous+.01), end:cell.end};
        previous = cell.column.x;
        if (!column) columns.push(cell.column);
      }
      return cells;
    });
    columns.sort((a,b) => a.x-b.x);
    if (columns.length > 100 || rows.length > 1500 || columns.length*rows.length > 25000) {
      throw Error('The layout is too complex for reliable columns. Try a simpler table.');
    }
    const table = rows.map(row => {
      const cells = Array(columns.length).fill('');
      for (const cell of row) {
        const index = columns.indexOf(cell.column);
        cells[index] = (cells[index] + ' ' + cell.text).trim();
      }
      return cells;
    });
    table.unsure = unsure;
    return table;
  }

  function col(index) {
    return (index >= 26 ? col(Math.floor(index/26)-1) : '') + String.fromCharCode(65 + index%26);
  }
  function warnings(items) {
    const count = items.flatMap(item => tables.get(item).flat()).filter(text => text.includes('\ufffd')).length;
    const pages = items.map((item,i) => tables.get(item).unsure && i+1).filter(Boolean);
    return [count && (count === 1 ? '1 cell has' : count + ' cells have') + ' unreadable characters, shown as \ufffd. Correct them against the PDF.',
      pages.length && 'On page' + (pages.length === 1 ? ' ' : 's ') + pages.join(', ') + ', a dash before an amount could be a minus sign or an empty column. Check these amounts against the PDF.']
      .filter(Boolean).join(' ');
  }
  function showTable(items) {
    const dialog = document.createElement('dialog');
    dialog.className = 'output-preview workbook';
    dialog.setAttribute('aria-label', 'Review extracted tables');
    dialog.innerHTML = '<div><label>Sheet <select></select></label><button class="btn-quiet">Add column</button><button class="btn">Done</button></div>' +
      '<p>Edit cells directly. Check columns, totals and wrapped text against the PDF. Values are saved as text.</p><section></section>';
    const warning = warnings(items);
    if (warning) {
      const line = document.createElement('p');
      line.setAttribute('role', 'alert');
      line.textContent = warning;
      dialog.querySelector('p').after(line);
    }
    const picker = dialog.querySelector('select');
    const [add,done] = dialog.querySelectorAll('button');
    items.forEach((item,i) => picker.add(new Option('Page ' + (i+1), i)));
    const current = () => tables.get(items[picker.selectedIndex]);
    function draw() {
      const rows = current();
      const table = document.createElement('table');
      const titles = table.insertRow();
      titles.insertCell();
      rows[0].forEach((_,i) => titles.insertCell().textContent = col(i));
      rows.forEach((row, i) => {
        const line = table.insertRow();
        line.insertCell().textContent = i+1;
        row.forEach((text, j) => {
          const field = document.createElement('input');
          field.setAttribute('aria-label', col(j) + (i+1));
          field.autocomplete = 'off';
          field.value = text;
          field.maxLength = 32767;
          field.oninput = () => row[j] = field.value;
          line.insertCell().append(field);
        });
      });
      dialog.querySelector('section').replaceChildren(table);
      add.disabled = rows[0].length >= 100;
    }
    picker.onchange = draw;
    add.onclick = () => { current().forEach(row => row.push('')); draw(); };
    done.onclick = () => dialog.close();
    dialog.onclose = () => {
      dialog.remove();
      api.lock(false);
      $('review-state').textContent = warnings(items);
      api.updateExport();
      $('review').focus();
    }
    document.body.append(dialog);
    draw();
    dialog.showModal();
  }

  async function review() {
    const state = $('review-state');
    let items;
    api.lock(true);
    try {
      items = api.items();
      if (items.length > 50) throw Error('Select up to 50 pages per workbook.');
      for (const [i,item] of items.entries()) {
        state.textContent = 'Reading page ' + (i+1) + '…';
        const rows = tables.get(item) || await rowsOf(item, i+1);
        if (!rows.length) throw Error('No selectable text on output page ' + (i+1) + '. Exclude this page or use a text PDF. Scans need OCR.');
        tables.set(item, rows);
      }
      failedPages = null;
      state.textContent = '';
      showTable(items);
    } catch (error) {
      api.lock(false);
      failedPages = items ? items.slice() : [];
      state.textContent = error.message;
    }
  }
  function validate(items) {
    if (failedPages && (failedPages.length !== items.length || failedPages.some((p,i) => p !== items[i]))) {
      failedPages = null;
      $('review-state').textContent = '';
    }
    if (!items.every(item => tables.has(item))) throw Error('Review the tables before downloading.');
  }

  // Minimal Office Open XML package. All values are literal inline strings, including formulas.
  const xml = text => text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g,'')
    .replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
  async function convert(items) {
    validate(items);
    const files = {};
    const ns = 'http://schemas.openxmlformats.org/';
    const sheetNS = ns+'spreadsheetml/2006/main';
    const rel = ns+'officeDocument/2006/relationships';
    const types = 'application/vnd.openxmlformats-officedocument.spreadsheetml.';
    const put = (name, data) => { files[name] = fflate.strToU8('<?xml version="1.0" encoding="UTF-8"?>' + data); };
    const relations = body => '<Relationships xmlns="'+ns+'package/2006/relationships">'+body+'</Relationships>';
    let links = '', sheets = '', parts = '', size = 0;
    items.forEach((item,i) => {
      const n = i+1;
      const path = 'worksheets/sheet'+n+'.xml';
      const rows = tables.get(item);
      sheets += '<sheet name="Page '+n+'" sheetId="'+n+'" r:id="rId'+n+'"/>';
      links += '<Relationship Id="rId'+n+'" Type="'+rel+'/worksheet" Target="'+path+'"/>';
      parts += '<Override PartName="/xl/'+path+'" ContentType="'+types+'worksheet+xml"/>';
      const body = rows.map((row,r) => '<row r="'+(r+1)+'">'+row.map((value,j) => {
        if (!value) return '';
        if (value.length > 32767) throw Error('Shorten cell '+col(j)+(r+1)+' on sheet '+n+' before saving.');
        return '<c r="'+col(j)+(r+1)+'" t="inlineStr"><is><t xml:space="preserve">'+xml(value)+'</t></is></c>';
      }).join('')+'</row>').join('');
      put('xl/'+path, '<worksheet xmlns="'+sheetNS+'"><cols><col min="1" max="'+rows[0].length+'" width="24" customWidth="1"/></cols><sheetData>'+body+'</sheetData></worksheet>');
      size += files['xl/'+path].length;
      if (size > 60000000) throw RangeError();
    });
    put('[Content_Types].xml','<Types xmlns="'+ns+'package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="'+types+'sheet.main+xml"/>'+parts+'</Types>');
    put('_rels/.rels',relations('<Relationship Id="rId1" Type="'+rel+'/officeDocument" Target="xl/workbook.xml"/>'));
    put('xl/workbook.xml','<workbook xmlns="'+sheetNS+'" xmlns:r="'+rel+'"><sheets>'+sheets+'</sheets></workbook>');
    put('xl/_rels/workbook.xml.rels',relations(links));
    return {name:'tables.xlsx', blob:new Blob([fflate.zipSync(files)], {type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'})};
  }
  return {
    init(context) { api = context; $('review').onclick = review; },
    reset() { tables = new WeakMap(); failedPages = null; $('review-state').textContent = ''; },
    validate, convert
  };
})();
