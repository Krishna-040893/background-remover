'use strict';

const SheetIO = (() => {
  const maxRows = 25000, maxCols = 100;
  function readCell(cell, date1904, address) {
    if (!cell) return '';
    // SheetJS represents a formula with no cached result as a stub with v=0.
    if (cell.t === 'e' || (cell.f && (cell.t==='z' || cell.v==null)))
      throw Error('Cell '+address+' has an error or an uncalculated formula. Recalculate and save a values-only copy.');
    if (cell.t==='z') return '';
    if (cell.t==='d') {
      if (!Number.isFinite(cell.v.getTime())) throw Error('Check the date in cell '+address+'.');
      // This bundled SheetJS reader stores the worksheet calendar in UTC.
      return cell.v.toISOString().slice(0,10);
    }
    if (cell.t === 'n' && cell.z) {
      if (XLSX.SSF.is_date(cell.z)) {
        const parts = XLSX.SSF.parse_date_code(cell.v, {date1904});
        if (parts) return [parts.y,String(parts.m).padStart(2,'0'),String(parts.d).padStart(2,'0')].join('-');
      }
      // Padding must never round money or disguise an unsafe numeric identifier as text.
      if (/^00+$/.test(cell.z) && Number.isSafeInteger(cell.v) && cell.v>=0 && cell.v<1e15)
        return String(cell.v).padStart(cell.z.length,'0');
    }
    return cell.v ?? '';
  }
  function readRows(book, sheet) {
    const ws = book.Sheets[sheet];
    if (!ws?.['!ref']) throw Error('This worksheet is empty. Pick another sheet.');
    const range = XLSX.utils.decode_range(ws['!fullref'] || ws['!ref']);
    if (range.e.c>=maxCols || range.e.r>=maxRows) throw Error('Choose a sheet with up to 25,000 rows and 100 columns, including headers.');
    const rows = [], formulaWarnings = new Map();
    const date1904 = !!book.Workbook?.WBProps?.date1904;
    for (let r=0; r<=range.e.r; r++) {
      const row = [];
      for (let c=0; c<=range.e.c; c++) {
        const address = XLSX.utils.encode_cell({r,c});
        const cell = ws[address];
        const value = readCell(cell,date1904,address);
        // SheetJS also reads a missing Boolean result as false. Flag both
        // possibilities for review without rejecting a genuine cached false.
        if (cell?.f && (value===false || typeof value==='string' && !value.trim())) {
          if (!formulaWarnings.has(r+1)) formulaWarnings.set(r+1,[]);
          formulaWarnings.get(r+1).push({column:c,address,boolean:value===false});
        }
        row.push(value);
      }
      rows.push(row);
    }
    return {rows,formulaWarnings};
  }
  async function readFile(file) {
    if (!file || !/\.(csv|xlsx?)$/i.test(file.name)) throw Error('Choose a CSV, XLS or XLSX file.');
    if (file.size > 10000000) throw Error('Choose a file no larger than 10 MB.');
    const bytes = new Uint8Array(await file.arrayBuffer());
    const csv = /\.csv$/i.test(file.name);
    // A CSV may begin with a PK or PK_ID column. Check the full container signature.
    const startsWith = signature => signature.every((byte,i)=>bytes[i]===byte);
    const excel = startsWith([0x50,0x4b,0x03,0x04]) || startsWith([0xd0,0xcf,0x11,0xe0,0xa1,0xb1,0x1a,0xe1]);
    if (!bytes.length || csv === excel) throw Error('The file is empty or its contents do not match its extension.');
    let book;
    try {
      const options = {type:'array', raw:true, cellNF:true, cellText:false, cellHTML:false, sheetRows:maxRows+1};
      if (csv) {
        const charset = bytes[0]===0xff && bytes[1]===0xfe ? 'utf-16le' :
          bytes[0]===0xfe && bytes[1]===0xff ? 'utf-16be' : 'utf-8';
        const text = new TextDecoder(charset,{fatal:true}).decode(bytes);
        book = XLSX.read(text, {...options,type:'string',cellFormula:false});
      } else book = XLSX.read(bytes,{...options,sheetStubs:true,cellDates:true});
    } catch {
      throw Error('Could not read this file. Try a UTF-8 CSV or an unlocked Excel workbook.');
    }
    if (!book.SheetNames?.length) throw Error('No worksheets found.');
    return book;
  }

  function guess(rows,bank) {
    let best = {header:0, score:-1};
    const hasMovement = map => 'debit' in map || 'credit' in map || 'amount' in map;
    for (let i=0; i<Math.min(40,rows.length); i++) {
      if (!rows[i].some(v=>String(v).trim())) continue;
      let map = OfficeRecords.guess(rows[i],bank);
      if (bank && i && hasMovement(map) && !('date' in map)) {
        // A value alongside DR is evidence of a data row, not a subheading.
        if (rows[i].some(v=>typeof v==='number' || (!/^\s*\d+\.\s*(?:s[lr]?\.?\s*no|serial\s*(?:number|no))\.?\s*$/i.test(v) &&
          /^[\s(₹$+.-]*(?:(?:rs\.?|inr)\s*)?\d/i.test(v)))) continue;
        const upper = OfficeRecords.guess(rows[i-1],true);
        const split = 'debit' in map && 'credit' in map &&
          (upper.amount===map.debit || upper.amount===map.credit) && !('direction' in upper);
        if (!hasMovement(upper) || split) map = OfficeRecords.guess(headerRow(rows,i),true);
      }
      const score = Object.keys(map).length;
      if (score>best.score) best = {header:i,score};
    }
    return best;
  }
  function headerRow(rows,index) {
    // Some return downloads put GSTIN on a merged upper row and amounts below it.
    return rows[index].map((v,i)=>String(v).trim() || (index ? String(rows[index-1][i]).trim() : ''));
  }

  // PDF to Excel saves one worksheet per page. Add every sheet that repeats the
  // chosen headings below the first one and name any sheet that does not fit.
  function combine(first,header,others) {
    const labels = row => row.map((v,i)=>[String(v).toLowerCase().replace(/\s+/g,' ').trim(),i]).filter(([v])=>v);
    // A blank heading takes the text above it, which may be a page number. Compare
    // that text only where one of the sheets has values in the column below it.
    const headings = (rows,at) => {
      const own = new Set(labels(rows[at]).map(([,c])=>c));
      return labels(headerRow(rows,at)).map(([v,c])=>({
        v:own.has(c) ? v : v.replace(/\b(?:page|pg)\b\D{0,12}\d+(?:\s*(?:of|\/)\s*\d+)?/,'page #'),c,
        own:own.has(c),used:own.has(c) || rows.slice(at+1).some(row=>String(row[c]??'').trim())}));
    };
    const all = headings(first.rows,header);
    // Pairs of [column in this sheet, column in the first sheet], if the headings match.
    const known = new Set(all.map(h=>h.v));
    const match = (rows,at) => {
      const own = labels(rows[at]);
      if (!own.length || !own.every(([v])=>known.has(v))) return false;
      const found = headings(rows,at);
      const equal = (a,b) => a.length>1 && a.length===b.length && a.every(({v},i)=>v===b[i].v) && a.map(({c},i)=>[c,b[i].c]);
      const exact = equal(found,all);
      if (exact) return exact;
      const needed = new Set([...found,...all].filter(h=>h.used).map(h=>h.v));
      const [a,b] = [found,all].map(list=>list.filter(h=>needed.has(h.v)));
      if (a.filter(h=>h.own).length<2) return false;
      // Values under a page number on only one sheet stay outside the headings.
      const plain = list => list.filter(h=>h.own || !h.v.includes('page #'));
      return equal(a,b) || equal(plain(a),plain(b));
    };
    const rows = [...first.rows], formulaWarnings = new Map(first.formulaWarnings), left = [];
    const parts = [{name:first.name,start:1,end:rows.length}];
    let width = Math.max(...rows.map(row=>row.length)), skipped = 0;
    // Bank names and page numbers repeat above the headings of every page.
    const filled = row => row.filter(v=>String(v).trim());
    const title = row => filled(row).join(' ').toLowerCase().replace(/\d+/g,'#').replace(/\s+/g,' ');
    const titles = new Set(first.rows.slice(0,header).map(title));
    // "Page 2", "Page No.: 2" or "Pg. 2/3", but not a payee or number such as "PG Rent 26" or "PG/021".
    const paged = v => /^\s*(?:page|pg)\b[\s.:#]*(?:(?:no|number)\b[\s.:#]*)?[1-9]\d{0,3}(?:\s*(?:of|\/)\s*\d{1,4})?\s*$/i.test(String(v));
    const dated = v => v instanceof Date || /^(?:\d{1,4}[-/. ](?:\d{1,2}|[a-z]{3,9})[-/. ,]+\d{2,4}|[a-z]{3,9}[-/. ]\d{1,2}[-/. ,]+\d{2,4})$/i.test(String(v).trim());
    // A transaction has a date, or a cell that is only a number.
    const entry = v => /^[a-z]{3,9}[-/. ]\d{1,2}[-/. ,]+\d{2,4}$/i.test(String(v).trim()) || typeof v==='number' || v instanceof Date || /^\d{1,4}[-/. ](?:\d{1,2}|[a-z]{3,9})[-/. ,]+\d{2,4}$/i.test(String(v).trim()) ||
      (/^[^\p{L}\d]*(?:(?:INR|Rs\.?)\s*)?[^\p{L}\d]*\d[\d,]*(?:\.\d+)?[^\p{L}\d]*(?:cr|dr|inr|rs)?\W*$/iu.test(String(v)) && !/^\s*\d{9,}\s*$/.test(String(v)));
    for (const {name,rows:next,formulaWarnings:flags} of others) {
      let pairs;
      const top = next ? next.slice(0,60).findIndex((_,i)=>pairs = match(next,i)) : -1;
      if (top<0) { left.push(name); continue; }
      // Other rows above the headings can continue the last page. Keep them for
      // review and count any other line that is left out.
      const body = next.map((row,i)=>[row,i]).filter(([row,i])=>{
        if (i>top) return true;
        const cells = filled(row).length;
        if (i===top || !cells || titles.has(title(row))) return false;
        const keep = cells>1 && row.some(entry) && !paged(filled(row).join(' ')) &&
          // A header line can hold a page number and one date or number, as in "Printed on | 23/12/2026 | Page 2".
          !(row.some(paged) && !(row.some(dated) && row.some(v=>entry(v) && !dated(v))));
        if (!keep) skipped++;
        return keep;
      });
      const place = new Map(pairs);
      // A column without a heading, such as Dr / Cr, belongs with the only one in the same place.
      const spare = (list,taken,from,to) => {
        const found = [];
        for (let c=from+1; c<to; c++) if (!taken.has(c) && list.some(row=>String(row[c]??'').trim())) found.push(c);
        return found;
      };
      const mine = next.slice(top+1), firsts = first.rows.slice(header+1);
      const used = [new Set(place.keys()),new Set(place.values())];
      const ends = [[-1,-1],...pairs,[next[top].length,first.rows[header].length]];
      for (let i=1; i<ends.length; i++) {
        const a = spare(mine,used[0],ends[i-1][0],ends[i][0]), b = spare(firsts,used[1],ends[i-1][1],ends[i][1]);
        const words = (list,c) => list.every(row=>!/\d/.test(String(row[c]??'')));
        if (a.length===1 && b.length===1 && words(mine,a[0]) && words(firsts,b[0])) place.set(a[0],b[0]);
      }
      // Keep values outside the headings in extra columns, where the checks can see them.
      let extra = width;
      next[top].forEach((_,c)=>{ if (!place.has(c) && body.some(([row])=>String(row[c]??'').trim())) place.set(c,extra++); });
      const start = rows.length+1;
      body.forEach(([row,i])=>{
        const moved = Array(extra).fill('');
        row.forEach((v,c)=>{ if (place.has(c)) moved[place.get(c)] = v; });
        rows.push(moved);
        const flagged = flags.get(i+1);
        if (flagged) formulaWarnings.set(rows.length,flagged.filter(f=>place.has(f.column)).map(f=>({...f,column:place.get(f.column)})));
      });
      if (rows.length>=start) parts.push({name,start,end:rows.length});
    }
    width = Math.max(...rows.map(row=>row.length));
    if (rows.length>maxRows || width>maxCols) throw Error('The combined sheets exceed 25,000 rows or 100 columns. Choose one worksheet.');
    return {rows:rows.map(row=>row.length<width ? [...row,...Array(width-row.length).fill('')] : row),formulaWarnings,parts,left,skipped};
  }

  function csv(table) {
    const lines = table.map(row => row.map(v => {
      if (typeof v === 'number') return String(v);
      const str = String(v ?? '');
      const literal = /^\s*[=+@-]/.test(str) ? "'" + str : str;
      return '"' + literal.replaceAll('"','""') + '"';
    }).join(','));
    return new Blob(['\ufeff',lines.join('\r\n')],{type:'text/csv;charset=utf-8'});
  }
  function formatReportCell(cell, ratios) {
    // Only the Ratios schedule contains computed display strings. Never
    // coerce text supplied by a borrower or a value labelled N/A.
    if (ratios && cell.t==='s' && /^-?\d+\.\d{2}[×%]$/.test(cell.v)) {
      const percent = cell.v.endsWith('%');
      const digits = cell.v.slice(0,-1).replace('.','');
      // Keep an exact literal for extreme ratios beyond Excel precision.
      if (digits.replace(/^-?0*/,'').length>15) return;
      cell.t = 'n';
      cell.v = Number(digits)/(percent ? 10000 : 100);
      cell.z = percent ? '0.00%' : '0.00"×"';
    } else if (cell.t==='n') {
      // The reports are snapshots. Use literal separators for lakh/crore
      // groupings so the reader's locale cannot regroup them in threes.
      const length = String(Math.trunc(Math.abs(cell.v))).length;
      const fmt = length<6 ? '#,##0.00' : '#'+ '","00'.repeat(Math.floor((length-4)/2))+'","000.00';
      cell.z = fmt+';[Red]('+fmt+');0.00';
    }
  }

  function workbook(sheets, {report=false,formats}={}) {
    const book = XLSX.utils.book_new();
    for (const [name,table] of Object.entries(sheets)) {
      // Strings stay literal, including descriptions beginning with '='.
      const sheet = XLSX.utils.aoa_to_sheet(table);
      const range = XLSX.utils.decode_range(sheet['!ref']);
      sheet['!cols'] = Array.from({length:range.e.c+1},(_,i) => ({
        wch:Math.min(52,Math.max(14,...table.slice(0,100).map(r=>String(r[i]??'').length+3)))
      }));
      if (report) {
        for (const [address,cell] of Object.entries(sheet)) {
          if (address.startsWith('!')) continue;
          // Summary metrics run down the first column. Other tables declare
          // units in the header row. Leave text, including evidence, literal.
          if (formats && cell.t==='n') {
            const {r,c} = XLSX.utils.decode_cell(address);
            const key = name==='Summary' ? table[r][0] : table[0][c];
            if (Object.hasOwn(formats,key)) {
              cell.z = formats[key];
              continue;
            }
          }
          formatReportCell(cell,name==='Ratios');
        }
        for (const col of sheet['!cols']) col.wch = Math.max(col.wch,26);
        if (name==='Summary') sheet['!cols'][1].wch = 90;
      } else if (name!=='Summary' && table.length>1) sheet['!autofilter'] = {ref:sheet['!ref']};
      XLSX.utils.book_append_sheet(book,sheet,name);
    }
    const buffer = XLSX.write(book,{type:'array',bookType:'xlsx',compression:true});
    return new Blob([buffer],{type:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'});
  }
  const download = (name,blob) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = name;
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(()=>URL.revokeObjectURL(a.href),30000);
  };
  return {readFile, readRows, headerRow, guess, combine, csv, workbook, download};
})();
