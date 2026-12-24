'use strict';

// The source is a bank statement. Its debits are payments and its credits
// are receipts. Keep integer paise up to the workbook or XML boundary.
const Accounting = (() => {
  const ledgerGroups = [
    ['Counter ledger','Counter ledger name','Tally ledger','Tally ledger name'],
    ['Ledger','Ledger name'], ['Category','Account head']
  ];
  const fields = {...OfficeRecords.bankFields, ledger:ledgerGroups.flat()};
  const text = value => String(value ?? '').trim();
  const normal = value => text(value).normalize('NFC').toLowerCase().replace(/\s+/g,' ');
  function ledgerChoices(headers,mapping) {
    const key = s => normal(s).replace(/[^a-z0-9]/g,'');
    const used = new Set(Object.values(mapping));
    for (const [tier,group] of ledgerGroups.entries()) {
      const names = group.map(key);
      const matches = headers.flatMap((h,i)=>!used.has(i) && names.includes(key(h)) ? [i] : []);
      // Only an explicit counter or Tally ledger can resolve a competing account.
      if (tier>0 && matches.length===1) {
        headers.forEach((h,i)=>{
          if (used.has(i) || matches.includes(i)) return;
          const header = key(h);
          if (/ledger|(?:party|contra|counter|tally|expense|gl)(?:ac|account)|^(?:account|accountname|partyname|expensehead|headofaccount|payee)$/.test(header))
            matches.push(i);
        });
      }
      if (matches.length) return matches;
    }
    return [];
  }
  const financialYear = day => Number(day.slice(0,4)) - (Number(day.slice(5,7))<4 ? 1 : 0);
  const sample = [
    ['Date','Narration','Reference','Debit','Credit','Balance','Counter ledger'],
    ['01/04/2025','Opening balance','','','','12000',''],
    ['04/04/2025','Client transfer','R-101','',25000,37000,'Consulting fees'],
    ['30/06/2025','Office rent','P-102',7500,'',29500,'Office rent'],
    ['07/07/2025','Broadband','P-103',1150.50,'',28349.50,'Internet charges'],
    ['10/10/2025','Client transfer','R-104','',18000,46349.50,'Consulting fees'],
    ['31/03/2026','Office rent','P-105',7500,'',38849.50,'Office rent']
  ];
  function parse(source,order) {
    const result = OfficeRecords.statement(source,order,fields);
    if (Math.max(result.debits,result.credits)>999999999999999)
      throw Error('Use a smaller batch to preserve paise in Excel.');
    return result;
  }
  const bucket = () => ({count:0,received:0,paid:0,review:0});
  function add(t,e) {
    t.count++;
    if (e.movement>0) t.received += e.movement;
    else t.paid -= e.movement;
    if (e.notes.length) t.review++;
  }
  const values = t => [t.count,t.received/100,t.paid/100,(t.received-t.paid)/100,t.review];
  function annual(source,order) {
    const {report,entries,invalid,anchors} = parse(source,order);
    const years = new Map();
    const headings = ['Transactions','Receipts (INR)','Payments (INR)','Net (INR)','Review rows'];
    const annual = [['Financial year','First transaction','Last transaction','Months with entries',...headings]];
    const quarters = [['Financial year','Quarter',...headings]];
    const months = [['Financial year','Month',...headings]];
    const ledgers = [['Financial year','Counter ledger',...headings]];
    // Preserve the existing annual columns and keep Balance check last.
    const annualColumn = report.columns.indexOf('Balance check');
    report.columns.splice(annualColumn,0,'Financial year','Counter ledger');
    for (const [i,e] of entries.entries()) {
      const name = text(e.raw.ledger).normalize('NFC');
      if (!e.day) {
        report.rows[i].splice(annualColumn,0,'',name);
        continue;
      }
      const month = Number(e.day.slice(5,7));
      const year = financialYear(e.day);
      const index = (month+8)%12;
      if (!years.has(year)) years.set(year,{
        label:year+'–'+(year+1),first:e.day,last:e.day,total:bucket(),
        months:Array.from({length:12},bucket), quarters:Array.from({length:4},bucket),ledgers:new Map()
      });
      const fy = years.get(year);
      if (e.day<fy.first) fy.first=e.day;
      if (e.day>fy.last) fy.last=e.day;
      if (!fy.ledgers.has(name)) fy.ledgers.set(name,bucket());
      for (const group of [fy.total,fy.months[index],fy.quarters[Math.floor(index/3)],fy.ledgers.get(name)]) add(group,e);
      report.rows[i].splice(annualColumn,0,fy.label,name);
    }
    for (const year of [...years.keys()].sort((a,b)=>a-b)) {
      const fy = years.get(year);
      annual.push([fy.label,fy.first,fy.last,fy.months.filter(m=>m.count).length,...values(fy.total)]);
      fy.quarters.forEach((q,i)=>quarters.push([fy.label,'Q'+(i+1),...values(q)]));
      fy.months.forEach((m,i)=>{
        const month = (i+3)%12+1;
        months.push([fy.label,(i<9?year:year+1)+'-'+String(month).padStart(2,'0'),...values(m)]);
      });
      for (const [ledger,totals] of fy.ledgers) ledgers.push([fy.label,ledger,...values(totals)]);
    }
    const coverage = [['Financial years',years.size],['Coverage','April to March. Zero transactions means no valid entries supplied for that period.'],
      ['Basis','Bank movements only. Opening balances excluded. Closing balances excluded. Flagged transactions and possible duplicates included. Blank ledger means unassigned.']];
    report.summary.push(...coverage);
    // Undated exceptions belong to the file, never to a particular year.
    report.csv = [...annual,[],['Whole file','Count or scope'],['Source rows',entries.length],
      ['Invalid rows excluded',invalid],...anchors,...report.balances.summary,
      ...report.balances.warnings.map(w=>['Check',w]),...coverage];
    report.metrics[1][0] = 'Payments';
    report.metrics[2][0] = 'Receipts';
    report.details = {'Annual totals':annual,'Quarterly totals':quarters,'Monthly totals':months,'Ledger totals':ledgers,...report.details};
    report.description = (years.size ? 'All figures cover the supplied transactions only. Check months without entries. ' :
      'No valid transactions. Check the mapping and invalid rows. ') + report.description;
    return report;
  }

  // XML 1.0 text nodes. Disallow control codes and unpaired surrogates instead of dropping data.
  const unsafe = /[^\u0009\u000A\u000D\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/u;
  const badName = value => !value || value==='-' || unsafe.test(value) || /[\r\n\t]/.test(value);
  function tally(source,order,settings) {
    const company = text(settings.company), bank = text(settings.bank);
    const mapped = 'ledger' in source.mapping;
    const fixed = mapped ? '' : text(settings.counter);
    if (badName(company) || badName(bank)) throw Error('Enter your Tally company and bank ledger names exactly as they appear in Tally.');
    if (!mapped && badName(fixed)) throw Error('Map a counter ledger column or enter one ledger for every transaction.');
    const {report,entries,descending,checked,orderName,warnings,anchors} = parse(source,order);
    const vouchers = [];
    let payments=0, receipts=0;
    const references = new Map();
    for (const e of entries) {
      // Suppress placeholder noise without changing original identifiers in exports.
      if (!e.day || /^(?:|-|0|n\/?a)$/i.test(text(e.raw.reference))) continue;
      const ref = normal(e.raw.reference);
      const prior = references.get(ref);
      if (prior) {
        if (!prior.notes.includes('Repeated reference')) prior.notes.push('Repeated reference');
        e.notes.push('Repeated reference');
      } else references.set(ref,e);
    }
    report.columns = ['Status','Source row','Date','Voucher','Debit ledger','Credit ledger','Amount (INR)','Reference','Narration','Notes','Balance check'];
    report.rows = entries.map(e=>{
      const ledger = mapped ? text(e.raw.ledger) : fixed;
      const narration = text(e.raw.description), reference = text(e.raw.reference);
      const receipt = e.movement>0;
      const type = e.day ? receipt?'Receipt':'Payment' : '';
      const debit = receipt ? bank : ledger, credit = receipt ? ledger : bank;
      let invalid = !e.day && !e.anchor && !e.excluded;
      if (e.day) {
        if (badName(ledger)) { invalid=true; e.notes.push('Missing or invalid counter ledger'); }
        else if (normal(ledger)===normal(bank)) { invalid=true; e.notes.push('Both ledgers are the same'); }
        if (unsafe.test(narration+reference)) { invalid=true; e.notes.push('Unsupported XML character'); }
        if (!invalid) {
          if (receipt) receipts += e.movement;
          else payments -= e.movement;
          vouchers.push({type,day:e.day,line:e.raw.line,debit,credit,amount:Math.abs(e.movement),reference,narration});
        }
      }
      const status = e.excluded?'Excluded':invalid?'Invalid':e.notes.length?'Review':e.anchor || 'Ready';
      return [status,e.raw.line,e.day || e.anchorDate || text(e.raw.date),type,e.day?debit:'',e.day?credit:'',
        e.day ? Math.abs(e.movement)/100 : null,reference,narration,e.notes.join(' · '),e.coverage || ''];
    });
    report.clean = 'Ready';
    report.exceptions = report.rows.filter(r=>r[0]==='Invalid'||r[0]==='Review');
    const invalid = report.rows.filter(r=>r[0]==='Invalid').length;
    const review = report.exceptions.length-invalid;
    // Keep preview rows in source order. For equal dates, honour statement order.
    vouchers.sort((a,b)=>a.day===b.day ? (descending ? b.line-a.line : a.line-b.line) : a.day<b.day ? -1 : 1);
    const range = vouchers.length ? vouchers[0].day+' to '+vouchers.at(-1).day : 'No valid vouchers';
    if (vouchers.length && financialYear(vouchers[0].day)!==financialYear(vouchers.at(-1).day))
      warnings.push('Multiple financial years. Check the company period before importing.');
    const money = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'});
    report.metrics = [['Vouchers',vouchers.length],['Payments',money.format(payments/100)],
      ['Receipts',money.format(receipts/100)],['Rows to check',report.exceptions.length]];
    const canExport = !report.pending && !invalid && !report.balances.blocked && vouchers.length>0;
    report.description = report.pending ? 'Choose how to handle each possible summary row before exporting.' :
      invalid ? 'XML blocked. Correct '+invalid+' invalid '+(invalid===1?'row':'rows')+' and run the preview again. Totals exclude invalid rows.' :
      report.balances.blocked ? 'XML blocked. Resolve the balance differences in your statement or check the column mapping and order.' :
      !vouchers.length ? 'No transactions to export.' : 'Company · '+company+' · Bank · '+bank+'. Opening and closing balances are omitted. '+(review ? 'Review flagged rows. Flagged transactions are included in XML.' : 'Check both ledgers before importing.');
    report.description += ' '+orderName+' in source · '+checked+' balance pairs checked. Voucher dates · '+range+
      '. XML runs oldest first.'+(warnings.length ? ' '+warnings.join(' ') : '');
    report.summary = [['Company',company],['Bank ledger',bank],['Counter ledger',mapped?'By row':fixed],
      ['Source order',orderName],['Balance pairs checked',checked],['Voucher dates',range],['XML order','Oldest first'],
      ...report.balances.summary,...warnings.map(w=>['Check',w]),
      ['Vouchers including review',vouchers.length],['Invalid rows',invalid],['Rows to review',review],
      ...anchors,['Payments (INR)',payments/100],['Receipts (INR)',receipts/100],['Eligible voucher net (INR)',(receipts-payments)/100],
      ['XML available',canExport?'After review':'No'],['Source rows',entries.length],
      ['Unsigned credits confirmed',report.needsConfirmation?'Yes':'No']];
    if (canExport) report.xml = () => xml(company,vouchers);
    return report;
  }
  const escape = s => s.replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('\r','&#13;');
  function posting(name,amount,debit) {
    return '<ALLLEDGERENTRIES.LIST><LEDGERNAME>'+escape(name)+'</LEDGERNAME><ISDEEMEDPOSITIVE>'+
      (debit?'Yes':'No')+'</ISDEEMEDPOSITIVE><AMOUNT>'+(debit?'-':'')+amount+'</AMOUNT></ALLLEDGERENTRIES.LIST>';
  }
  function xml(company,vouchers) {
    const lines = ['<?xml version="1.0" encoding="UTF-8"?>',
      '<ENVELOPE><HEADER><TALLYREQUEST>Import Data</TALLYREQUEST></HEADER><BODY><IMPORTDATA>',
      '<REQUESTDESC><REPORTNAME>Vouchers</REPORTNAME><STATICVARIABLES><SVCURRENTCOMPANY>'+escape(company)+
      '</SVCURRENTCOMPANY></STATICVARIABLES></REQUESTDESC><REQUESTDATA>'];
    for (const v of vouchers) {
      const amount = (v.amount/100).toFixed(2);
      lines.push('<TALLYMESSAGE xmlns:UDF="TallyUDF"><VOUCHER VCHTYPE="'+v.type+'" ACTION="Create">',
        '<DATE>'+v.day.replaceAll('-','')+'</DATE><VOUCHERTYPENAME>'+v.type+'</VOUCHERTYPENAME>',
        '<ISINVOICE>No</ISINVOICE><REFERENCE>'+escape(v.reference)+'</REFERENCE><NARRATION>'+escape(v.narration)+'</NARRATION>',
        posting(v.debit,amount,true),posting(v.credit,amount,false),'</VOUCHER></TALLYMESSAGE>');
    }
    lines.push('</REQUESTDATA></IMPORTDATA></BODY></ENVELOPE>');
    return lines.join('\n');
  }
  return {fields,ledgerChoices,sample,annual,tally};
})();
