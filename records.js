'use strict';

// The calculations operate on mapped rows, independent of the spreadsheet reader.
const OfficeRecords = (() => {
  const text = value => String(value ?? '').trim();
  const key = value => text(value).toLowerCase().replace(/[^a-z0-9]/g,'');
  const clean = value => text(value).toUpperCase();
  const rupees = n => n == null ? null : n / 100;
  const money = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'});
  const format = n => money.format(rupees(n));
  function sum(a,b) {
    const total = a+b;
    if (!Number.isSafeInteger(total)) throw Error('These totals are too large. Use smaller batches.');
    return total;
  }

  function paise(value) {
    if (typeof value === 'number') {
      const n = Math.round(value*100);
      if (Number.isSafeInteger(n) && Math.abs(n - value*100) < .001) return n;
      throw Error('Check amount precision');
    }
    let raw = text(value);
    if (/^\(.*\)$/.test(raw)) raw = '-' + raw.slice(1,-1).trim();
    raw = raw.replace(/^([+-]?)\s*(?:₹|INR|Rs\.?)\s*/i,'$1');
    if (/^\(.*\)$/.test(raw)) raw = '-' + raw.slice(1,-1).trim();
    if (!/^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d\d)*,\d{3})(?:\.\d{1,2})?$/.test(raw)) {
      throw Error('Expected a number with up to two decimal places');
    }
    const [integer,fraction=''] = raw.replaceAll(',','').replace(/^[-+]/,'').split('.');
    const n = Number(integer + fraction.padEnd(2,'0'));
    if (!Number.isSafeInteger(n)) throw Error('Amount out of range');
    return raw.startsWith('-') ? -n : n;
  }

  const months = 'january february march april may june july august september october november december'.split(' ');
  function date(value, order = 'day') {
    // Validate any time suffix but keep the transaction's local calendar date.
    const raw = text(value).replace(/[T ](\d{1,2}):[0-5]\d(?::[0-5]\d(?:\.\d+)?)?(?:\s*(AM|PM))?(?:Z|[+-](?:(?:0\d|1[0-3]):?[0-5]\d|14:?00))?$/i,
      (suffix,hour,period) => (period ? +hour>=1 && +hour<=12 : +hour<24) ? '' : suffix);
    let year, month, day;
    const iso = raw.match(/^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/);
    const local = raw.match(/^(\d{1,2})[-/ .]([A-Za-z]{3,9}|\d{1,2})[-/ ,.]+(\d{2}|\d{4})$/);
    if (iso) [,year,month,day] = iso;
    else if (local) {
      [,day,month,year] = local;
      if (/[a-z]/i.test(month)) {
        const word = month.toLowerCase();
        month = 1 + months.findIndex(m=>word===m || word===m.slice(0,3) || (word==='sept' && m==='september'));
      }
      else if (order === 'month') [month,day] = [day,month];
      if (year.length === 2) year = Number(year) + (Number(year) >= 70 ? 1900 : 2000);
    } else throw Error('Missing or unrecognised date');
    const d = new Date(Date.UTC(+year,+month-1,+day));
    if (+year < 1900 || d.getUTCFullYear() !== +year || d.getUTCMonth()+1 !== +month || d.getUTCDate() !== +day) throw Error('Invalid date');
    return d.toISOString().slice(0,10);
  }

  // Only exact header aliases auto-map. Users can select any other source column.
  const bankFields = {
    date:['Transaction date','date','txn date','tran date','posting date','trans date','transaction dt','txn posted date','value date'],
    description:['Description','narration','transaction details','particulars','remarks','transaction remarks','details','transaction description','narrative'],
    reference:['Reference','ref no','cheque no','chq ref no','ref number','reference no','chq no','utr','transaction id','cheque reference no','ref no cheque no','cheque number','cheque no ref no','chq no ref no','chq ref number'],
    debit:['Debit','debit amount','debit amt','withdrawal','withdrawals','withdrawal amt','withdrawal amount','dr','dr amount','paid out'],
    credit:['Credit','credit amount','credit amt','deposit','deposits','deposit amt','deposit amount','cr','cr amount','paid in'],
    amount:['Amount','transaction amount','txn amount','signed amount','amount inr'],
    direction:['Dr / Cr','cr dr','type','debit credit','debit credit indicator','txn type','transaction type'],
    balance:['Balance','closing balance','running balance','available balance','balance amount','closing bal','balance after transaction']
  };
  const gstFields = {
    gstin:['GSTIN','GSTIN UIN','party GSTIN','party GSTIN UIN','GSTIN of supplier','supplier GSTIN','GSTIN UIN of recipient','recipient GSTIN','customer GSTIN','GSTIN of recipient','vendor GSTIN','GSTIN of the supplier'],
    invoice:['Invoice number','invoice no','invoice','inv no','document number','document no','bill no','voucher no','voucher number','supplier invoice no','invoice details invoice number','invoice details number'],
    date:['Invoice date','date','inv date','document date','bill date','voucher date','invoice details invoice date','invoice details date'],
    taxable:['Taxable value','taxable amount','taxable','taxable value of supply','assessable value','taxable amt','taxable sales'],
    total:['Total tax','total GST','GST amount','tax amount','tax total','total tax amount'],
    igst:['IGST','integrated tax','igst amount','integrated tax amount','integrated tax igst'],
    cgst:['CGST','central tax','cgst amount','central tax amount','central tax cgst'],
    sgst:['SGST / UTGST','sgst','utgst','state ut tax','state tax','state tax amount','sgst amount','state ut tax amount','state tax sgst'],
    cess:['Cess','cess amount','GST compensation cess']
  };
  function guess(header, bank, purchases = false) {
    const mapping = {};
    const labels = header.map(v => key(text(v).replace(/\b(?:inr|rs)\b[.)\s]*$/i,'')));
    for (const [name,aliases] of Object.entries(bank ? bankFields : gstFields)) {
      for (const alias of aliases) {
        const i = labels.indexOf(key(alias));
        if (i >= 0) {mapping[name] = i; break;}
      }
    }
    // A purchase register can also list the buyer's own voucher or invoice.
    // The return reports the supplier's number and date, so use them together.
    if (purchases) {
      const invoice = labels.findIndex(label => /^(?:supplier|vendor|party)s?(?:invoice|inv|bill)(?:no|num|number)$/.test(label));
      const day = labels.findIndex(label => /^(?:supplier|vendor|party)s?(?:invoice|inv|bill)(?:date|dt)$/.test(label));
      if (invoice >= 0) mapping.invoice = invoice;
      if (invoice >= 0 && day >= 0) mapping.date = day;
    }
    return mapping;
  }

  function validate(mapping, bank) {
    const mapped = Object.values(mapping);
    if (new Set(mapped).size !== mapped.length) throw Error('Use each source column only once.');
    const fields = bank ? bankFields : gstFields;
    const required = bank ? ['date'] : ['gstin','invoice','date','taxable'];
    for (const k of required) if (!(k in mapping)) throw Error('Choose a column for '+fields[k][0]+'.');
    if (bank && !['debit','credit','amount'].some(k => k in mapping)) throw Error('Map debit or credit columns, or choose one amount column.');
    if (bank && 'amount' in mapping && ('debit' in mapping || 'credit' in mapping)) throw Error('Use either debit and credit or a single amount column.');
    if (bank && 'direction' in mapping && !('amount' in mapping)) throw Error('Dr / Cr is for a single amount column. Leave it unmapped for separate debits and credits.');
  }

  function mapped(source, bank) {
    const {rows,header,mapping} = source;
    if (!Number.isInteger(header) || header<0 || header>=rows.length-1) throw Error('Choose a header row with data below it.');
    validate(mapping,bank);
    const items = [];
    for (let i=header+1; i<rows.length; i++) {
      if (!rows[i]?.some(v => text(v))) continue;
      const entry = {line:i+1};
      for (const [name,col] of Object.entries(mapping)) entry[name] = rows[i][col] ?? '';
      items.push(entry);
    }
    if (!items.length) throw Error('No data below this header. Check the sheet and header row.');
    if (bank) {
      // Banks print rules and closing remarks without a date or any amount.
      const isDated = row => {
        try { return !!date(row.date,source.dates); } catch { return false; }
      };
      const rule = row => rows[row.line-1].every(v => !/[\p{L}\d]/u.test(text(v)));
      // An amount in any column, even an unmapped one, may be a transaction.
      const money = v => typeof v === 'number' || /^[^\p{L}\d]*(?:(?:INR|Rs\.?)\s*)?[^\p{L}\d]*(?:\d[\d,]*\.\d{1,2}|\d{1,3}(?:,\d{2,3})+)\D*$/iu.test(text(v));
      const remark = row => ['debit','credit','amount','balance'].every(k => blank(row[k])) && !isDated(row) && !rows[row.line-1].some(money);
      // Each combined page has its own closing lines.
      const parts = source.parts || [{start:1,end:rows.length}];
      const lasts = parts.map(({start,end}) => items.findLast(row => row.line>=start && row.line<=end && isDated(row))?.line);
      const kept = items.filter(row => !rule(row) &&
        !(row.line > (lasts[parts.findIndex(({end}) => row.line<=end)] ?? Infinity) && remark(row)));
      source.remarks = kept.length ? items.length-kept.length : 0;
      if (kept.length) return kept;
    }
    return items;
  }
  const blank = v => !text(v) || text(v) === '-';
  // Use the same calendar validation for both ends of a balance label.
  // A numeric reference followed by narration is part of the transaction.
  const dateToken = /\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/ .](?:[a-z]{3,9}|\d{1,2})[-/ ,.]+(?:\d{4}|\d{2})|[a-z]{3,9}[-/ .]\d{1,2}[-/ ,.]+(?:\d{4}|\d{2})/;
  const dateTail = new RegExp('\\b(?:'+dateToken.source+')$','i');
  const dateStart = new RegExp('^(?:'+dateToken.source+')','i');
  function validLabelDate(value) {
    const day = value.replace(/^([a-z]+)[-/ .](\d{1,2})[-/ ,.]+(\d+)$/i,'$2-$1-$3');
    try { date(day); } catch {
      try { date(day,'month'); } catch { return false; }
    }
    return true;
  }
  function stripDate(label) {
    const match = label.match(dateTail);
    if (!match || !validLabelDate(match[0])) return label;
    return label.slice(0,match.index).replace(/\b(?:as\s*(?:on|of|at)|dated|on)\W*$/i,'');
  }
  // Consume a complete leading date and its matching wrapper before
  // skipping punctuation. Keep the original narration for review and export.
  function afterDatePrefix(raw) {
    const prefix = raw.replace(/^(?:as\s*(?:on|of|at)|dated|on)\b[\s:\p{Pd}−]*/iu,'');
    const close = prefix[0]==='(' ? ')' : prefix[0]==='[' ? ']' : '';
    const value = close ? prefix.slice(1).trimStart() : prefix;
    const match = value.match(dateStart);
    if (!match || !validLabelDate(match[0])) return '';
    let rest = value.slice(match[0].length);
    if (close) {
      rest = rest.trimStart();
      if (!rest.startsWith(close)) return '';
      rest = rest.slice(1);
    } else if (!/^[\s\p{P}|−]/u.test(rest)) return '';
    return rest.replace(/^[\s\p{P}|−]+/u,'');
  }
  function balanceLabel(value) {
    const raw = text(value);
    if (!raw || raw.length>160) return '';
    const suffix = /(?:\b(?:in\s+)?(?:inr|rs|dr|cr)\b[\s.():-]*)+$/i;
    const bare = raw.replace(suffix,'').replace(/[\s.():-]+$/,'');
    const label = stripDate(bare).replace(suffix,'').replace(/^(?:by|to)\b/i,'')
      .toLowerCase().replace(/[^\p{L}\p{N}]/gu,'')
      .replace(/(?:from|to)(?:previous|prev|next)?(?:page|pg)(?:no)?\d*$/,'');
    const summary = label.match(/^(.+?)(?:subtotal|totals?|summary)$/) ||
      label.match(/^(?:subtotal|totals?|summary)(?:for)?(.+)$/);
    if (summary) {
      // Punctuation has been removed, so FY26, FY2026, FY25-26 and
      // FY2025-26 have two, four or six digits. Only accept a whole period.
      const scope = summary[1];
      if (/^(?:page|pg|sheet)(?:no)?\d+$/.test(scope) ||
          /^(?:fy|financialyear)(?:\d{2}){1,4}$/.test(scope) ||
          /^(?:(?:q|qtr|quarter)[1-4]|(?:h|half)[12]|(?:week|wk)\d{1,2}|halfyearly)(?:(?:fy)?(?:\d{2}){1,4})?$/.test(scope))
        return 'Total';
    }
    if (/^(?:period|page|monthly|quarterly|statement|annual|yearly|daily|weekly|transaction)summary$/.test(label)) return 'Total';
    if (/^(?:grand|sub|page|statement|daily|weekly|monthly|quarterly|annual|yearly)?totals?$/.test(label)) return 'Total';
    // An exact month or period is a summary. A payee starting with Total
    // (e.g. Total Energies) must remain available as a transaction.
    const period = label.match(/^(?:sub)?totals?(?:for)?([a-z]+?)(?:\d{2}|\d{4})?$/) ||
      label.match(/^([a-z]+?)(?:\d{2}|\d{4})?(?:sub)?totals?$/);
    if (period && (months.some(m=>m===period[1] || m.slice(0,3)===period[1]) ||
        /^(?:sept|day|week|month|quarter|year|period|page|statement)$/.test(period[1]))) return 'Total';
    if (/^(?:(?:opening|op|previous|beginning|laststatement)bal(?:ance)?|opening)(?:bf|bfwd|bd|bo|brought(?:forward|fwd|down|over))?$/.test(label) ||
        /^(?:bal(?:ance)?)?(?:bf|bfwd|bd|bo|brought(?:forward|fwd|down|over)?|forward|fwd)(?:bal(?:ance)?)?$/.test(label))
      return 'Opening balance';
    if (/^(?:(?:closing|cl|ending)bal(?:ance)?|closing)(?:cf|cfwd|cd|co|carried(?:forward|fwd|down|over))?$/.test(label) ||
        /^(?:bal(?:ance)?)?(?:cf|cfwd|cd|co|carried(?:forward|fwd|down|over)?|carryforward)(?:bal(?:ance)?)?$/.test(label))
      return 'Closing balance';
    if (/^bal(?:ance)?(?:ason|asof|asat|transferred|asperstatement)?$/.test(label)) return 'Statement balance';
    return '';
  }
  // Preserve punctuation: C/O can indicate a carry, but Co. in a company
  // name must never cancel B/F. Bare codes in extra columns are weaker
  // evidence than an explicit balance phrase in a narration.
  function balanceClue(value,secondary) {
    if (typeof value!=='string' || blank(value)) return null;
    const raw = text(value);
    const code = key(raw);
    const compact = /^(?:cd|bd|co|bo|bf|cf|cfwd|bfwd|fwd)$/.test(code);
    if (secondary && compact) {
      // C/D and B/D may be cash deposit and bank draft transaction codes.
      // Standalone C/F and B/F only matter beside an offsetting movement.
      const slash = raw.match(/^([bc])\s*[/.]\s*f(?:wd)?\.?$/i);
      return {weak:true,direction:slash ? (slash[1].toLowerCase()==='c' ? 'out' : 'in') : '',
        ambiguous:/[/.]/.test(raw)};
    }
    if (secondary && /^(?:forward|opening|closing|balance|total)$/.test(code))
      return {weak:true,ambiguous:true};

    const exact = balanceLabel(raw);
    if (exact==='Total') return {total:true};
    // A dated/page-prefixed balance with no movement can still establish
    // the first or last balance. A movement on it must go through review.
    const dated = afterDatePrefix(raw);
    const remainder = dated || raw.match(/^(?:p|pg|page)\.?\s*\d+[\s\p{P}|−]+(.+)$/iu)?.[1];
    const prefixed = !exact && remainder && /^(?:opening|closing|beginning|previous|ending)\b/i.test(remainder) ?
      balanceLabel(remainder) : '';
    const anchor = secondary ? '' : prefixed;
    // Do not read the middle of a name like U.C.O. or C.F.O. as a code.
    const label = raw.replace(/\b[a-z](?:\s*\.\s*[a-z]){2,}\b\.?/gi,' ');
    const words = label.toLowerCase().replace(/[^a-z0-9]+/g,' ');
    const context = /\b(?:bal(?:ance)?|page|pg|sheet|folio|p *\d+)\b/.test(words);
    const closing = prefixed==='Closing balance' || /\b(?:closing|ending|cl) +bal(?:ance)?\b/.test(words);
    const opening = prefixed==='Opening balance' || /\b(?:opening|beginning|previous|op|last statement) +bal(?:ance)?\b/.test(words);
    // C/D and B/D may be transaction codes, C/O can mean care of, and
    // dotted initials often belong to a payee. Require a standalone code,
    // a date or balance context for these weaker clues.
    const standalone = /^[bc]\s*[/.]\s*(?:fwd|f|d|o)\.?(?:\s+\(contd\.?\))?$/i.test(dated || label);
    const abbreviation = context || standalone || exact;
    const out = closing || /\b(?:carried(?:forward|fwd|over|down)?|carry *(?:forward|fwd|over|down))\b/.test(words) ||
      /\bc\s*\/\s*f(?:wd)?\b/i.test(label) || (abbreviation && /\bc\s*[/.]\s*(?:fwd|f|d|o)\b/i.test(label)) ||
      (context && /\bc *f(?:wd)?\b/.test(words));
    const incoming = opening || /\bbrought(?:forward|fwd|over|down)?\b/.test(words) ||
      /\bb\s*\/\s*f(?:wd)?\b/i.test(label) || (abbreviation && /\bb\s*[/.]\s*(?:fwd|f|d|o)\b/i.test(label)) ||
      (context && /\bb *f(?:wd)?\b/.test(words)) ||
      (!out && /\bbal(?:ance)? +(?:forward|fwd)\b/.test(words));
    let direction = '';
    if (out!==incoming) direction = out ? 'out' : 'in';
    else if (!out && exact==='Opening balance') direction = 'in';
    else if (!out && exact==='Closing balance') direction = 'out';
    const summary = /\b(?:(?:sub *)?totals?|summary|(?:next|previous|prev) +(?:page|sheet)|(?:page|pg|sheet) *(?:no *)?\d+)\b/.test(words);
    return {exact,anchor,direction,ambiguous:out || incoming || summary,carry:out || incoming};
  }

  // Classify each cell once. Pairing and single-row review must use the
  // same evidence, including references beside a populated description.
  function classifyStatementRow(raw,source,mappedColumns) {
    const row = {raw};
    function inspect(value,field) {
      const clue = balanceClue(value,field!=='description');
      if (!clue) return;
      if (clue.total) { row.total = true; return; }
      if (clue.weak) {
        if (clue.direction && !row.direction) {
          row.direction = clue.direction;
          row.wording = text(value);
          row.weak = true;
        }
        if (clue.ambiguous && (blank(raw.description) || (field==='reference' && key(value)==='total'))) {
          const detail = field==='reference' ? raw.description : raw.reference;
          row.hint ||= blank(detail) ? text(value) : text(detail)+' · '+text(value);
        }
        return;
      }
      if (field==='description') {
        row.label = clue.exact;
        row.anchor = clue.anchor;
      }
      else if (clue.exact) row.misplaced = true;
      if (clue.carry) row.carry = true;
      if (clue.direction && (!row.direction || row.weak)) {
        row.direction = clue.direction;
        row.wording = text(value);
        row.weak = false;
      }
      if (clue.ambiguous) row.hint ||= text(value);
    }
    inspect(raw.description,'description');
    inspect(raw.reference,'reference');
    source.rows[raw.line-1].forEach((v,i)=>{ if (!mappedColumns.has(i)) inspect(v,'extra'); });
    return row;
  }

  function reviewMovements(items,source,mappedColumns) {
    const rows = items.map(raw=>{
      const row = classifyStatementRow(raw,source,mappedColumns);
      if (row.total) return row;
      try {
        row.day = date(raw.date,source.dates);
        row.balance = blank(raw.balance) ? null : bankAmount(raw.balance).value;
        const movement = readMovement(raw);
        if (!movement.value) throw Error('Missing or zero movement');
        row.unsigned = movement.unsigned;
        row.movement = movement.value;
      } catch (error) { row.error = error; }
      return row;
    });
    // Resolve complementary pairs before checking one-sided hints. An
    // equal payment or refund beside a complete page break stays independent.
    for (let i=1;i<rows.length;i++) {
      const a=rows[i-1], b=rows[i];
      if (!a.movement || a.movement!==-b.movement || !a.direction || !b.direction ||
          a.direction===b.direction) continue;
      a.matchesNext = true;
    }
    function describe(row) {
      return [...new Set([text(row.raw.description),text(row.raw.reference),row.wording].filter(Boolean))].join(' · ');
    }
    for (let i=0;i<rows.length-1;i++) {
      const a=rows[i], b=rows[i+1];
      // A chain of three markers has no unique pair in either source order.
      if (!a.matchesNext || rows[i-1]?.matchesNext || b.matchesNext) continue;
      a.pair = b.pair = {line:a.raw.line,second:b.raw.line,description:describe(a),
        other:describe(b),otherDay:b.day,otherBalance:b.balance};
    }
    // Across a subtotal, repeated header or intervening transaction, ask
    // about complementary markers individually. Never bind separated rows.
    let lastMarker;
    for (let i=0;i<rows.length;i++) {
      const b=rows[i];
      if (!b.movement) continue;
      const a=rows[i-1];
      if (!b.pair && !a?.pair && a?.movement===-b.movement && (a.carry || b.carry || a.direction || b.direction)) {
        a.neighbours ||= [];
        b.neighbours ||= [];
        a.neighbours.push(b.raw.line);
        b.neighbours.push(a.raw.line);
      }
      if (!b.direction) continue;
      if (lastMarker && lastMarker!==a && !lastMarker.pair && !b.pair &&
          lastMarker.direction!==b.direction && lastMarker.movement===-b.movement) {
        (lastMarker.neighbours ||= []).push(b.raw.line);
        (b.neighbours ||= []).push(lastMarker.raw.line);
      }
      lastMarker=b;
    }
    return rows;
  }
  function boundaryReason(raw,items,movement,balance) {
    if (balance===0) return 'Balance reaches zero';
    if (balance!==null && Math.abs(movement)===Math.abs(balance)) return 'Amount equals balance';
    if (balance===null && items.length>1) {
      const adjacent = raw===items[0] ? items[1] : items.at(-2);
      if (!blank(adjacent.balance)) {
        try {
          if (bankAmount(adjacent.balance).value===-movement) return 'Amount offsets the adjacent balance';
        } catch { /* The adjacent row reports its own invalid balance. */ }
      }
    }
    return '';
  }
  function ambiguousDate(value) {
    const match = text(value).match(/^(\d{1,2})[-/ .](\d{1,2})[-/ ,.]+(?:\d{2}|\d{4})(?=$|[ T])/i);
    return !!match && +match[1]!==+match[2] && +match[1]>=1 && +match[2]>=1 && +match[1]<=12 && +match[2]<=12;
  }
  function bankAmount(value, flag) {
    const raw = clean(value);
    const suffix = raw.match(/\s*(DR|CR)\.?$/);
    const amount = paise(suffix ? raw.slice(0,suffix.index) : value);
    let direction = '';
    if (!blank(flag)) {
      const indicator = clean(flag);
      if (/^(?:D|D\.?R|DEBIT|WITHDRAWAL)\.?$/.test(indicator)) direction = 'DR';
      else if (/^(?:C|C\.?R|CREDIT|DEPOSIT)\.?$/.test(indicator)) direction = 'CR';
      else throw Error('Unknown Dr / Cr indicator');
    }
    if (suffix && direction && suffix[1] !== direction) throw Error('Conflicting Dr / Cr indicators');
    direction ||= suffix?.[1];
    // An unmapped column is undefined. A mapped blank or dash needs an inline direction.
    if (flag !== undefined && !direction) throw Error('Missing Dr / Cr indicator');
    if (direction === 'CR' && amount < 0) throw Error('Negative credit');
    if (direction === 'DR' && raw.includes('+')) throw Error('Conflicting sign and Dr / Cr indicator');
    return {value:amount===0 ? 0 : direction === 'DR' ? -Math.abs(amount) : amount, unsigned:amount>0 && !direction};
  }
  function readMovement(raw) {
    if ('amount' in raw) return bankAmount(raw.amount,raw.direction);
    const debit = blank(raw.debit) ? 0 : paise(raw.debit);
    const credit = blank(raw.credit) ? 0 : paise(raw.credit);
    if (debit<0 || credit<0 || debit && credit) throw Error('Use one positive debit or credit');
    return {value:credit-debit,unsigned:false};
  }

  // Work in chronological order and integer paise. A blank running balance
  // delays the comparison, but its transaction still changes the expected sum.
  function checkBalances(sequence,net) {
    let previousDay, base, expected, checked=0, differences=0, firstDifference='';
    const interval = [];
    for (const entry of sequence) {
      if (!entry.day && !entry.anchor) {
        // The movement is unknown. Restart at the next trustworthy balance.
        for (const movement of interval)
          movement.notes.push('Balance not checked. An invalid row interrupted the comparison');
        base = null;
        interval.length = 0;
        continue;
      }
      const day = entry.day || entry.anchorDate;
      if (day && previousDay>day) entry.notes.push('Check date order');
      if (day) previousDay = day;
      // The row establishing the first balance is not checked by that balance.
      if (entry.day) {
        entry.coverage = 'Not checked';
        if (base) {
          interval.push(entry);
          expected = sum(expected,entry.movement);
        }
      }
      if (entry.balance!=null) {
        if (base) {
          checked++;
          entry.gap = sum(entry.balance,-expected);
          for (const movement of interval)
            movement.coverage = entry.gap ? 'Difference in interval' : 'Compared';
          interval.length = 0;
          if (entry.gap) {
            differences++;
            const from = base.raw.line, to = entry.raw.line;
            const span = 'source rows '+Math.min(from,to)+'–'+Math.max(from,to);
            const detail = 'Balance difference of '+format(entry.gap)+' across '+span;
            firstDifference ||= detail;
            entry.notes.push(detail);
          }
        } else if (base===null) entry.notes.push('Balance unchecked after invalid row');
        base = entry;
        expected = entry.balance;
      }
    }
    for (const entry of interval) entry.notes.push('Balance not checked. No later balance supplied');
    const unchecked = sequence.filter(e=>e.coverage==='Not checked').length;
    const start = sequence[0], end = sequence.at(-1);
    const complete = start?.anchor==='Opening balance' && end?.anchor==='Closing balance';
    const summary = [['Running balance differences',differences],['Movements without a balance comparison',unchecked],
      ['Statement net movement (INR)',rupees(net)]];
    const warnings = [];
    let blocked = differences>0;
    if (differences) warnings.push(firstDifference+(differences>1 ? '. '+differences+' differences in total.' : '.'));
    if (complete) {
      const closing = sum(start.balance,net);
      const gap = sum(end.balance,-closing);
      summary.push(['Opening balance (INR)',rupees(start.balance)],
        ['Expected closing balance (INR)',rupees(closing)],['Reported closing balance (INR)',rupees(end.balance)],
        ['Closing difference (INR)',rupees(gap)]);
      if (gap) {
        blocked = true;
        const detail = 'Closing difference of '+format(gap)+' between source rows '+start.raw.line+' and '+end.raw.line+
          '. Expected '+format(closing)+', reported '+format(end.balance)+'.';
        end.notes.push(detail);
        warnings.push(detail);
      }
    } else summary.push(['Opening to closing check','Requires both opening and closing balance rows']);
    if (unchecked) warnings.push(unchecked+' '+(unchecked===1?'movement lacks':'movements lack')+' a balance comparison. Review the Not checked rows.');
    return {checked,summary,warnings,blocked,unchecked};
  }

  function statement(source, order, fields = bankFields) {
    const items = mapped(source,true);
    const entries = [], decisions = [];
    const seen = new Map();
    const mappedColumns = new Set(Object.values(source.mapping));
    const classified = reviewMovements(items,source,mappedColumns);
    const now = new Date();
    const today = [now.getFullYear(),String(now.getMonth()+1).padStart(2,'0'),String(now.getDate()).padStart(2,'0')].join('-');
    const oldest = (now.getFullYear()-10)+today.slice(4);
    let debits=0, credits=0, pending=false;
    for (const row of classified) {
      const {raw,pair,hint,day,movement,balance,neighbours} = row;
      const entry = {raw, notes:[]};
      for (const cell of source.formulaWarnings?.get(raw.line) || []) {
        if (mappedColumns.has(cell.column)) entry.notes.push((cell.boolean ? 'Check FALSE formula result in ' : 'Blank formula result in ')+cell.address+'. Recalculate and check the source');
      }
      entries.push(entry);
      try {
        const edge = raw===items[0] || raw===items.at(-1);
        if (row.total) throw Error('Statement total. Remove this summary row before export.');
        let transfer = false;
        if ((row.label || row.anchor) && !pair && !neighbours) {
          const hasAmount = [raw.amount,raw.debit,raw.credit].some(v=>!blank(v) && bankAmount(v).value!==0);
          transfer = hasAmount && /^bal(?:ance)?transferred$/.test(key(raw.description));
          if (row.label && hasAmount && !transfer)
            throw Error(row.label+' has a transaction amount. Keep the value in Balance only or remove the row.');
          if (!hasAmount) {
            if (blank(raw.balance) || !edge)
              throw Error('Place the balance at the start or end and map the Balance column.');
            if (!blank(raw.date)) entry.anchorDate = date(raw.date,source.dates);
            entry.balance = bankAmount(raw.balance).value;
            entry.anchor = row.label || row.anchor;
            continue;
          }
        }
        if (!pair && !neighbours && row.misplaced)
          throw Error('Possible balance or total row. Check the Description mapping or correct the source.');
        if (row.error) throw row.error;
        entry.unsigned = row.unsigned;
        const reason = pair ? 'Possible page carry-over' : neighbours ?
          'Possible carry-over. Check the opposite amount on '+(neighbours.length===1?'row ':'rows ')+neighbours.join(' and ') :
          (hint || transfer) ? 'Possible statement summary' :
          edge && boundaryReason(raw,items,movement,balance);
        if (reason) {
          const line = pair?.line ?? raw.line;
          // A joint choice applies to both rows. A split decision stores
          // independent choices by source line, never by chronological order.
          const decision = source.decisions?.get(line);
          const split = pair && decision && typeof decision==='object';
          const choice = split ? decision[raw.line] : decision;
          if (choice!=='keep' && choice!=='exclude') pending=true;
          if (line===raw.line) decisions.push({line,pair,day,description:pair?.description || row.wording || hint || text(raw.description) || text(raw.reference),movement,balance,reason,choice:decision});
          if (choice==='exclude') {
            entry.excluded = true;
            entry.notes.push(pair ? 'Excluded as page carry-over by user' : 'Excluded as summary by user');
            continue;
          }
          entry.notes.push(reason+(choice==='keep' ? '. Confirmed as transaction' : pair && !split ? '. Confirm both rows' : '. Confirm this is a transaction'));
        }
        if (day>today) entry.notes.push('Future date');
        if (day<oldest) entry.notes.push('Date over 10 years ago');
        Object.assign(entry,{day,movement,balance});
      } catch (error) { entry.notes.push(error.message); continue; }
      if (entry.movement<0) debits = sum(debits,-entry.movement);
      else credits = sum(credits,entry.movement);
      const id = JSON.stringify([entry.day,entry.movement,clean(raw.reference),clean(raw.description)]);
      const prior = seen.get(id);
      if (prior) {
        if (!prior.notes.includes('Possible duplicate')) prior.notes.push('Possible duplicate');
        entry.notes.push('Possible duplicate');
      } else seen.set(id,entry);
    }
    const valid = entries.filter(e => e.day);
    const needsConfirmation = !debits && valid.some(e=>e.unsigned);
    if (!source.confirmCredits && needsConfirmation) {
      const err = Error('No debits found. Map Dr / Cr or confirm the unsigned amounts are credits.');
      err.code = 'CONFIRM_CREDITS';
      throw err;
    }
    const active = entries.filter(e=>!e.excluded);
    const invalid = active.filter(e=>!e.day && !e.anchor).length;
    const first = active[0] || {}, last = active.at(-1) || {};
    const firstDay = first.anchorDate || valid[0]?.day;
    const lastDay = last.anchorDate || valid.at(-1)?.day;
    const descending = order === 'newest' || (order === 'auto' && (
      last.anchor==='Opening balance' || first.anchor==='Closing balance' ||
      (first.anchor!=='Opening balance' && last.anchor!=='Closing balance' && firstDay>lastDay)));
    const sequence = descending ? active.reverse() : active;
    for (const [index,e] of sequence.entries()) {
      if (e.anchor==='Statement balance') e.anchor = index===0 ? 'Opening balance' : 'Closing balance';
      if (e.anchor==='Opening balance' && index!==0) throw Error('Choose a statement order that starts with the opening balance.');
      if (e.anchor==='Closing balance' && index!==sequence.length-1) throw Error('Choose a statement order that ends with the closing balance.');
    }
    const balances = checkBalances(sequence,sum(credits,-debits));
    const checked = balances.checked;
    const columns = ['Status','Source row','Date','Description','Reference','Debit','Credit','Balance','Balance difference','Notes','Balance check'];
    const rows = entries.map(e => [
      e.excluded ? 'Excluded' : !e.day && !e.anchor ? 'Invalid' : e.notes.length ? 'Review' : e.anchor || 'Parsed', e.raw.line, e.day || e.anchorDate || text(e.raw.date),
      text(e.raw.description), text(e.raw.reference),e.movement<0 ? rupees(-e.movement) : null,
      e.movement>0 ? rupees(e.movement) : null,rupees(e.balance),rupees(e.gap), e.notes.join(' · '),e.coverage || ''
    ]);
    const exceptions = rows.filter(r=>r[0]==='Invalid' || r[0]==='Review');
    const orderName = descending ? 'Newest first':'Oldest first';
    const warnings = [...balances.warnings];
    if (source.remarks) warnings.push(source.remarks+' undated text '+(source.remarks===1?'line':'lines')+' without amounts ignored.');
    if (source.unused) warnings.push(source.unused);
    if (order==='auto' && valid.length>1 && valid.every(e=>e.day===valid[0].day))
      warnings.push('Confirm statement order for same-day entries.');
    if (valid.some(e=>ambiguousDate(e.raw.date)))
      warnings.push('Check ambiguous text dates. Using '+(source.dates==='month'?'month':'day')+' first.');
    const summary = [
      ['Source rows',entries.length],['Parsed (including review)',valid.length],['Invalid rows',invalid],
      ['Rows to review including invalid',exceptions.length],['Debit',rupees(debits)],['Credit',rupees(credits)],
      ['Net movement',rupees(credits-debits)],['Balance pairs checked',checked],['Source order',orderName],
      ['Unsigned credits confirmed',needsConfirmation?'Yes':'No'],...balances.summary,...warnings.map(w=>['Check',w])
    ];
    const report = {
      metrics:[['Transactions',valid.length],['Debits',format(debits)],['Credits',format(credits)],['Net movement',format(credits-debits)]],
      description:entries.length+' source rows · '+invalid+' invalid rows excluded from totals · '+checked+' balance pairs checked, '+(descending?'newest':'oldest')+' first. Possible duplicates remain in totals.'+
        (warnings.length ? ' '+warnings.join(' ') : ''),
      columns, rows, exceptions, summary, balances, needsConfirmation, details:{'Source rows':sourceSheet(items,fields)},
      clean:'Parsed', decisions, pending
    };
    const anchors = [['Opening rows skipped',entries.filter(e=>e.anchor==='Opening balance').length],
      ['Closing rows skipped',entries.filter(e=>e.anchor==='Closing balance').length],
      ['Summary rows excluded by user',entries.length-active.length]];
    if (decisions.length) report.description += ' '+(entries.length-active.length)+' summary rows excluded by you.';
    summary.push(...anchors);
    return {report,entries,debits,credits,invalid,descending,checked,orderName,warnings,anchors};
  }
  const bank = (source,order) => statement(source,order).report;

  function sourceSheet(items,fields) {
    const keys = Object.keys(fields).filter(k=>k in items[0]);
    return [['Row',...keys.map(k=>fields[k][0])],...items.map(item=>[item.line,...keys.map(k=>item[k])])];
  }

  const heads = ['igst','cgst','sgst','cess'];
  const taxHead = key => gstFields[key][0];

  function gstSide(source) {
    const items = mapped(source,false);
    const components = heads.filter(k=>k in source.mapping);
    const groups = new Map(), invalid = [], incomplete = new Set(), months = new Map();
    const uncertainInvoices = new Set(), uncertainParties = new Set();
    let taxable = 0, tax = 0, taxes = 0;
    for (const raw of items) {
      const gstin = clean(raw.gstin), invoice = clean(raw.invoice);
      const id = JSON.stringify([gstin,invoice]);
      const readableParty = /^\d{2}[A-Z0-9]{13}$/.test(gstin);
      let row;
      try {
        if (!readableParty) throw Error('Check GSTIN format');
        if (!invoice) throw Error('Missing invoice number');
        const day = date(raw.date,source.dates);
        row = {line:raw.line,day,gstin,invoice,base:paise(raw.taxable),tax:null};
        if (row.base < 0) throw Error('Use positive B2B invoice values');
        if (!blank(raw.total)) row.tax = paise(raw.total);
        if (row.tax < 0) throw Error('Negative tax');
        if ('cess' in raw) {
          row.cess = blank(raw.cess) ? 0 : paise(raw.cess);
          if (row.cess < 0) throw Error('Negative cess');
          if (row.tax != null && source.excludeCess) row.tax = sum(row.tax,row.cess);
          if (row.tax != null && row.tax < row.cess) throw Error('Total tax is smaller than cess');
        }
        // A GSTR-1 rate sheet can list just taxable value, rate and cess.
        // Cess alone does not establish a total tax amount.
        if (components.some(k=>k!=='cess' && !blank(raw[k]))) {
          let subtotal=0;
          for (const k of components) {
            row[k] = blank(raw[k]) ? 0 : paise(raw[k]);
            if (row[k] < 0) throw Error('Negative tax component');
            subtotal = sum(subtotal,row[k]);
          }
          if (row.tax != null && row.tax !== subtotal) throw Error('Total tax differs from mapped components. Check the cess setting.');
          row.tax = subtotal;
        }
      } catch (error) {
        if (readableParty && invoice) incomplete.add(id);
        else if (invoice) uncertainInvoices.add(invoice);
        else if (readableParty) uncertainParties.add(gstin);
        invalid.push({raw,reason:error.message});
        continue;
      }
      if (!groups.has(id)) groups.set(id, []);
      groups.get(id).push(row);
      taxable = sum(taxable,row.base);
      if (row.tax != null) { tax=sum(tax,row.tax); taxes++; }
      const month = row.day.slice(0,7);
      const m = months.get(month) || {rows:0,taxable:0,tax:0,taxes:0};
      m.rows++;
      m.taxable = sum(m.taxable,row.base);
      if (row.tax != null) { m.tax = sum(m.tax,row.tax); m.taxes++; }
      months.set(month,m);
    }
    const uncertain = row => uncertainInvoices.has(row.invoice) || uncertainParties.has(row.gstin);
    return {items,groups,invalid,incomplete,uncertain,months,taxable,tax,taxes,valid:items.length-invalid.length,rollup:source.rollup};
  }
  function combine(rows,rollup) {
    if (!rows) return null;
    const lines = rows.length>3000 ? rows.length+' rows (see source sheets)' : rows.map(row=>row.line).join(', ');
    const unique = new Set(rows.map(row=>JSON.stringify([row.day,row.base,row.tax,...heads.map(k=>row[k])])));
    const duplicate = rows.length>1 && (!rollup || unique.size<rows.length || rows.some(r=>r.day!==rows[0].day));
    const all = {...rows[0],lines,duplicate};
    for (const name of ['base','tax',...heads]) {
      all[name] = rows.every(r=>r[name]!=null) ? rows.reduce((v,r)=>sum(v,r[name]),0) : null;
    }
    return all;
  }
  function compare(a,b,tolerance,label) {
    if (a?.duplicate || b?.duplicate) return ['Duplicate','Repeated key in '+[a?.duplicate && 'books',b?.duplicate && label].filter(Boolean).join(' and ')+'. Check source rows.'];
    if (!a) return ['Return only','Missing from books'];
    if (!b) return ['Books only','Missing from '+label];
    const differences = [], unchecked = [];
    let approximate=false;
    if (a.day !== b.day) differences.push('Date');
    const test = (key,title) => {
      const delta = Math.abs(sum(a[key],-b[key]));
      if (delta > tolerance) differences.push(title);
      else if (delta) approximate=true;
    };
    test('base','Taxable value');
    if (a.tax == null || b.tax == null) unchecked.push('Tax unavailable');
    else {
      test('tax','Total tax');
      for (const k of heads) {
        if (a[k]!=null && b[k]!=null) test(k,taxHead(k));
        // Registers without cess often omit the column. The total tax already agrees or is reported.
        else if (k==='cess' && !(a[k] || b[k])) continue;
        else if (a[k]!=null || b[k]!=null) unchecked.push(taxHead(k)+' unavailable on one side');
      }
    }
    if (differences.length) return ['Mismatch',[...differences,...unchecked].join(' · ')];
    if (unchecked.length) return ['Partial check',unchecked.join(' · ')];
    if (approximate) return ['Within tolerance','Non-zero difference within the selected tolerance'];
    return ['Matched',''];
  }

  function reconcile(left,right,toleranceText,label) {
    const tolerance = paise(toleranceText);
    if (tolerance < 0) throw Error('Tolerance must be zero or positive.');
    const books = gstSide(left), filing = gstSide(right);
    const columns = ['Status','GSTIN','Invoice','Notes','Books taxable',label+' taxable','Taxable difference',
      'Books tax',label+' tax','Tax difference','Books date',label+' date','Books rows',label+' rows',
      ...heads.flatMap(k=>['Books '+taxHead(k),label+' '+taxHead(k)])];
    const rows = [];
    const ids = new Set([...books.groups.keys(), ...filing.groups.keys()]);
    for (const id of ids) {
      const a = combine(books.groups.get(id),books.rollup);
      const b = combine(filing.groups.get(id),filing.rollup);
      const incomplete = books.incomplete.has(id) || filing.incomplete.has(id);
      const uncertain = books.uncertain(a||b) || filing.uncertain(a||b);
      const [status,note] = incomplete
        ? ['Incomplete','Invalid lines for this invoice. Amounts show valid rows only. Check the source rows.']
        : uncertain ? ['Check key','An invalid row shares the invoice number or GSTIN but lacks a usable full key. Check the source rows.']
        : compare(a,b,tolerance,label);
      const difference = k => !incomplete && !uncertain && a?.[k]!=null && b?.[k]!=null ? rupees(sum(a[k],-b[k])) : null;
      rows.push([status,(a||b).gstin,(a||b).invoice,note,
        rupees(a?.base),rupees(b?.base),difference('base'),rupees(a?.tax),rupees(b?.tax),difference('tax'),
        a?.day,b?.day,a?.lines,b?.lines,...heads.flatMap(k=>[rupees(a?.[k]),rupees(b?.[k])])]);
    }
    for (const side of [books,filing]) {
      for (const {raw,reason} of side.invalid) {
        const row = Array(columns.length).fill(null);
        const isBook = side===books;
        row[0]='Invalid'; row[1]=text(raw.gstin); row[2]=text(raw.invoice);
        row[3]=(isBook?'Books':label)+' · '+reason;
        row[isBook?12:13]=String(raw.line);
        rows.push(row);
      }
    }
    const exceptions = rows.filter(r=>r[0]!=='Matched');
    const gap = sum(books.taxable,-filing.taxable);
    const taxTotal = side => side?.taxes && side.taxes===side.valid ? rupees(side.tax) : null;
    const summary = [
      ['Measure','Books',label,'Books less return'],
      ['Source rows',books.items.length,filing.items.length],
      ['Invalid rows',books.invalid.length,filing.invalid.length],
      ['Valid source rows',books.valid,filing.valid],
      ['Unique keys',books.groups.size,filing.groups.size],
      ['Taxable value on valid rows',rupees(books.taxable),rupees(filing.taxable),rupees(gap)],
      ['Rows with tax',books.taxes,filing.taxes],
      ['Tax on all valid rows',taxTotal(books),taxTotal(filing),
        taxTotal(books)!=null && taxTotal(filing)!=null ? rupees(sum(books.tax,-filing.tax)) : null],
      ['Combine distinct tax lines',left.rollup?'Yes':'No',right.rollup?'Yes':'No'],
      ['Total tax excludes cess',left.excludeCess?'Yes':'No',right.excludeCess?'Yes':'No'],
      ['Tolerance per amount',rupees(tolerance)],[],
      ['Result','Count']
    ];
    const counts = new Map();
    for (const row of rows) counts.set(row[0],(counts.get(row[0])||0)+1);
    for (const pair of counts) summary.push(pair);
    const months = [...new Set([...books.months.keys(),...filing.months.keys()])].sort();
    const years = new Set(months.map(m=>Number(m.slice(0,4)) - (Number(m.slice(5)) < 4 ? 1 : 0)));
    const periodWarning = years.size>1 ? ' Invoice dates span multiple financial years. Check the selected period.' : '';
    if (periodWarning) summary.push([],['Period warning',periodWarning.trim()]);
    const monthly = [['Invoice month','Books rows',label+' rows','Books taxable',label+' taxable','Taxable difference','Books tax',label+' tax']];
    for (const month of months) {
      const a = books.months.get(month), b = filing.months.get(month);
      const x = a?.taxable || 0, y = b?.taxable || 0;
      monthly.push([month,a?.rows||0,b?.rows||0,rupees(x),rupees(y),rupees(sum(x,-y)),
        a?.taxes===a?.rows && a ? rupees(a.tax) : null,b?.taxes===b?.rows && b ? rupees(b.tax) : null]);
    }
    return {
      metrics:[['Exact matches',rows.length-exceptions.length],['Review items',exceptions.length],
        ['Books taxable',format(books.taxable)],[books.invalid.length+filing.invalid.length?'Valid rows difference':'Taxable difference',format(gap)]],
      description:'Books '+books.items.length+' rows · '+label+' '+filing.items.length+' rows · '+(books.invalid.length+filing.invalid.length)+
        ' invalid rows excluded. Totals include possible duplicates. Differences are books less return.'+periodWarning,
      columns, rows, exceptions, summary, clean:'Matched',
      details:{'Monthly totals':monthly,'Books rows':sourceSheet(books.items,gstFields),'Return rows':sourceSheet(filing.items,gstFields)}
    };
  }
  return {date,ambiguousDate,paise,bankFields,gstFields,guess,bank,statement,reconcile};
})();
if (typeof module !== 'undefined') module.exports = OfficeRecords;
