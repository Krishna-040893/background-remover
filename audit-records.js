'use strict';

// Pure checks shared by the three single-register review pages.
const AuditRecords = (() => {
  const records = typeof module==='undefined' ? OfficeRecords : require('./records.js');
  const invoice = ['Invoice number','invoice no','invoice','inv no','inv number','document no','document number','bill no','bill number','supplier invoice no'];
  const date = ['Invoice date','bill date','document date','inv date','date'];
  const tools = {
    duplicates:{
      slug:'duplicate-invoice-finder',
      fields:{
        party:['Supplier or GSTIN','supplier','supplier name','party','party name','vendor','vendor name','supplier code','vendor code','GSTIN','supplier GSTIN','GSTIN of supplier','customer','customer name'],
        invoice, date, amount:['Invoice amount','invoice value','invoice total','bill amount','total amount','amount','gross amount']
      },
      required:['party','invoice'],
      hint:'Choose one consistent party identifier. Map invoice date and amount to compare repeated numbers.',
      sample:[
        ['Supplier','Invoice number','Invoice date','Invoice amount'],
        ['Lotus Paper','INV-001','01/04/2026',1800],['Lotus Paper','inv-001','01/04/2026',1800],
        ['Lotus Paper','INV/002','04/04/2026',600],['Lotus Paper','INV/002','05/04/2026',650],
        ['Coast Traders','INV-001','01/04/2026',1800],['Lotus Paper','INV 001','01/04/2026',1800]
      ]
    },
    vouchers:{
      slug:'voucher-sequence-gap-checker',
      fields:{
        voucher:['Voucher number','voucher no','voucher','vch no','vch number','serial no','serial number','receipt no','invoice no','invoice number','document no','document number'],
        series:['Series','voucher type','voucher series','type','branch','book','register']
      },
      required:['voucher'],
      hint:'Map Series if numbering restarts by book or voucher type. Check one numbering period at a time.',
      sample:[['Voucher number','Series'],['PV-0009','Main'],['PV-0012','Main'],['PV-0012','Main'],
        ['PV-0013','Main'],['PV-0009','Branch'],['RV-0014','Main']]
    },
    ageing:{
      slug:'receivables-ageing-analysis',
      fields:{
        party:['Customer','customer name','customer code','party','party name','debtor','debtor name','client','ledger','account name'],
        invoice,date,due:['Due date','payment due date','invoice due date','due on','due'],
        amount:['Outstanding balance','balance due','outstanding amount','outstanding','open balance','amount due','unpaid balance','pending amount','balance']
      },
      required:['party','invoice','date','amount'],
      hint:'Map the unpaid balance at the cut-off. Due date is required for positive balances when ageing by due date.',
      sample:[
        ['Customer','Invoice number','Invoice date','Due date','Outstanding balance'],
        ['Lotus Paper','A-01','01/04/2026','30/04/2026',12000],
        ['Lotus Paper','A-02','15/03/2026','31/03/2026',5000],
        ['Coast Traders','B-05','01/01/2026','15/01/2026',3000],
        ['Lotus Paper','CN-03','20/04/2026','',-500],
        ['Coast Traders','B-06','01/05/2026','15/05/2026',700]
      ]
    }
  };
  const text = value=>String(value??'').trim();
  const fold = value=>text(value).normalize('NFC').replace(/\s+/g,' ').toUpperCase();
  const column = value=>fold(value).replace(/[^A-Z0-9]/g,'').replace(/INR$/,'');
  const money = new Intl.NumberFormat('en-IN',{style:'currency',currency:'INR'});
  const maxPaise = 999999999999999;
  function guess(tool, header, ambiguous = new Set()) {
    const names = header.map(column), mapping = {};
    for (const [key,aliases] of Object.entries(tool.fields)) {
      const options = new Set(aliases.map(column));
      const hits = names.flatMap((label,i)=>options.has(label)?[i]:[]);
      if (hits.length===1) mapping[key] = hits[0];
      if (hits.length>1) ambiguous.add(key);
    }
    return mapping;
  }
  function guessHeader(tool, rows) {
    let best = 0, highest = 0;
    for (let i=0; i<Math.min(40,rows.length-1); i++) {
      const ambiguous = new Set();
      const map = guess(tool,rows[i],ambiguous);
      const score = Object.keys(map).length+ambiguous.size+tool.required.filter(k=>k in map || ambiguous.has(k)).length*10;
      if (score>highest) { highest=score; best=i; }
    }
    return best;
  }
  function identifier(value,label) {
    if (!text(value) || /^[-–—]+$/.test(text(value))) throw Error('Missing '+label);
    if (typeof value==='boolean' || (typeof value==='number' && (!Number.isSafeInteger(value) || Math.abs(value)>=1e15)))
      throw Error('Store '+label+' as text in the source');
    return text(value);
  }
  function amount(value) {
    const n = records.paise(value);
    if (Math.abs(n)>maxPaise) throw Error('Amount exceeds spreadsheet precision');
    return n || 0;
  }
  function group(map,key,make) {
    if (!map.has(key)) map.set(key,make());
    return map.get(key);
  }
  function invoices(items,source,mode) {
    const compact = mode==='compact';
    const groups = new Map(), matches = [];
    for (const r of items) {
      try {
        const party = fold(identifier(r.party,'party'));
        let id = fold(identifier(r.invoice,'invoice number'));
        if (compact) id = id.replace(/[\s./_-]+/g,'');
        if (!id) throw Error('Missing invoice number after removing separators');
        group(groups,JSON.stringify([party,id]),()=>[]).push(r);
      } catch (err) { r.status='Invalid'; r.notes.push(err.message); }
      // Missing comparison data must never hide a repeated invoice key.
      if ('date' in source.mapping) {
        try { r.day=records.date(r.date,source.dates); }
        catch { r.notes.push('Check invoice date'); }
      }
      if ('amount' in source.mapping) {
        try { r.value=amount(r.amount)/100; }
        catch { r.notes.push('Check invoice amount'); }
      }
    }
    let repeated=0, conflicts=0;
    for (const list of groups.values()) {
      if (list.length===1) continue;
      const diff=[];
      for (const [key,label] of [['day','date'],['value','amount']]) {
        if (new Set(list.map(r=>r[key]).filter(v=>v!=null)).size>1) diff.push(label);
      }
      const incomplete=list.some(r=>r.notes.length);
      const complete = !incomplete && 'date' in source.mapping && 'amount' in source.mapping;
      const status=diff.length?'Conflicting':complete?'Matching details':'Repeated key';
      const id = 'G'+(matches.length+1);
      repeated+=list.length;
      if (diff.length) conflicts++;
      for (const r of list) {
        r.group=id;
        r.status=status;
        if (diff.length) r.notes.push('Different '+diff.join(' and '));
        if (compact && fold(r.invoice)!==fold(list[0].invoice)) r.notes.push('Separator variation');
      }
      matches.push([id,text(list[0].party),text(list[0].invoice),list.length,status,list[0].line]);
    }
    const basis=compact?'Ignore spaces and . / _ - in invoice numbers':'Keep invoice separators';
    const rows=items.map(r=>[r.status || (r.notes.length?'Review':'Unique'),r.line,r.group,text(r.party),text(r.invoice),
      r.day??text(r.date),r.value??text(r.amount),r.notes.join(' · ')]);
    return {
      clean:'Unique', columns:['Status','Source row','Group','Party','Invoice number','Invoice date','Invoice amount (INR)','Notes'],rows,
      metrics:[['Repeated groups',matches.length],['Rows in groups',repeated],['Extra occurrences',repeated-matches.length],['Conflicting groups',conflicts]],
      description:basis+'. Each group shares a party and invoice number. Extra occurrences count rows beyond the first in each group. Verify every group before taking action.',
      preview:'Repeated groups',
      details:{'Repeated groups':[['Group','Party','First invoice number','Rows','Result','First source row'],...matches]}
    };
  }

  function vouchers(items,source,mode) {
    const series=new Map(), gaps=[], rows=[], totals=[];
    let missing=0n, repeats=0;
    const offsets={single:0,first:0,last:-1,second:-2,third:-3};
    const labels={single:'Only number',first:'First number',last:'Last number',second:'Second from end',third:'Third from end'};
    for (const r of items) {
      try {
        const id=identifier(r.voucher,'voucher number');
        const book='series' in source.mapping ? identifier(r.series,'series') : '';
        const parts=[...id.matchAll(/[0-9]+/g)];
        if (mode==='single' && parts.length>1) throw Error('Several numbers. Choose the sequence position or separate this series.');
        const token=parts.at(offsets[mode]);
        if (!token || token[0].length>40) throw Error('Expected a sequence of 1 to 40 digits at the chosen position');
        const pre=id.slice(0,token.index), post=id.slice(token.index+token[0].length);
        // Keep spaces next to the number significant, and keep the source spelling for display.
        const key=JSON.stringify([fold(book),pre.normalize('NFC').toUpperCase(),post.normalize('NFC').toUpperCase()]);
        const s=group(series,key,()=>({book,pre,post,entries:[]}));
        s.entries.push({line:r.line,id,number:BigInt(token[0]),padding:token[0].startsWith('0')?token[0].length:0});
      } catch (err) {
        rows.push(['Invalid',r.line,text(r.series),text(r.voucher),'','','','',err.message]);
      }
    }
    for (const s of series.values()) {
      const entries=s.entries.sort((a,b)=>a.number<b.number?-1:a.number>b.number?1:b.padding-a.padding || a.line-b.line);
      let previous, absent=0n, duplicateCount=0;
      for (const [i,e] of entries.entries()) {
        if (previous && e.number-previous.number>1n) {
          const count=e.number-previous.number-1n;
          // Never expand a missing range, even across very large identifiers.
          const width=Math.max(previous.padding,e.padding);
          const format=n=>s.pre+String(n).padStart(width,'0')+s.post;
          const row=['Gap',null,s.book,'',format(previous.number+1n),format(e.number-1n),String(count),
            previous.line+' → '+e.line,'Between '+previous.id+' and '+e.id];
          gaps.push(row);
          rows.push(row);
          absent+=count;
        }
        const repeated=previous?.number===e.number || entries[i+1]?.number===e.number;
        if (previous?.number===e.number) duplicateCount++;
        rows.push([repeated?'Repeated':'Present',e.line,s.book,e.id,'','','','',repeated?'Same series and numeric position':'']);
        // Repeated variants such as 7 and 0007 must not change the display
        // of the next gap when the input order changes.
        if (previous?.number!==e.number || previous.padding<e.padding) previous=e;
      }
      missing+=absent;
      repeats+=duplicateCount;
      totals.push([s.book,s.pre,s.post,entries[0].id,previous.id,entries.length,String(absent),duplicateCount]);
    }
    const columns=['Status','Source row','Series','Voucher','Missing from','Missing through','Missing count','Boundary rows','Notes'];
    return {
      clean:'Present', columns, rows,
      metrics:[['Series count',series.size],['Gap ranges',gaps.length],['Missing numbers',String(missing)],['Extra occurrences',repeats]],
      description:'Sequence position · '+labels[mode]+'. Gaps cover only the numbers between observed vouchers in each series. Check cancelled vouchers and numbering resets.',
      preview:'Series totals',
      details:{'Series totals':[['Series','Prefix','Suffix','First voucher','Last voucher','Rows','Missing','Extra occurrences'],...totals],
        'Gap ranges':[columns,...gaps]}
    };
  }

  function ageing(items,source,mode,asOf) {
    const byDue=mode==='due';
    if (byDue && !('due' in source.mapping)) throw Error('Map Due date or choose Invoice date as the ageing basis.');
    if (!/^\d{4}-\d\d-\d\d$/.test(asOf)) throw Error('Choose the balance date.');
    const cutoff=records.date(asOf);
    const bands=[byDue?'Current':'0–30 days',...(byDue?['1–30 days']:[]),'31–60 days','61–90 days','91+ days'];
    const customers=new Map(), invoices=new Map();
    const empty=()=>({bands:bands.map(()=>0),credit:0,gross:0});
    const total=empty();
    const order=source.dates==='month'?'month first':'day first';
    let future=0, ambiguous=0;
    for (const r of items) {
      // Preserve every usable field in Results even when another field excludes the row.
      const errors=[];
      let customer,id,n;
      try { customer=identifier(r.party,'customer'); } catch (err) { errors.push(err.message); }
      try { id=identifier(r.invoice,'invoice number'); } catch (err) { errors.push(err.message); }
      try { n=amount(r.amount); r.value=n/100; } catch (err) { errors.push('Balance · '+err.message); }
      try { r.day=records.date(r.date,source.dates); } catch { errors.push('Missing or invalid invoice date'); }
      const after=r.day>cutoff;
      const needsDue=byDue && n>0 && !after;
      let dueIssue='';
      if (text(r.due)) {
        try {
          r.dueDay=records.date(r.due,source.dates);
          if (r.dueDay<r.day) dueIssue='Due date before invoice date';
        } catch { dueIssue='Invalid due date'; }
      } else if (needsDue) dueIssue='Missing due date';
      if (dueIssue) (needsDue?errors:r.notes).push(dueIssue);
      const fields=[];
      if (r.day && records.ambiguousDate(r.date)) fields.push('invoice');
      if (r.dueDay && records.ambiguousDate(r.due)) fields.push('due');
      if (fields.length) {
        ambiguous++;
        r.notes.push('Ambiguous '+fields.join(' and ')+' '+(fields.length===1?'date':'dates')+' · using '+order);
      }
      if (errors.length) {
        if (after) r.notes.push('After cut-off');
        r.status='Invalid';
        r.notes.push(...errors);
        continue;
      }
      if (after) { r.status='After cut-off'; future++; continue; }
      const party=fold(customer);
      group(invoices,JSON.stringify([party,fold(id)]),()=>[]).push(r);
      const customerTotal=group(customers,party,()=>({...empty(),customer}));
      let bucket;
      if (n>0) {
        const days=(Date.parse(cutoff)-Date.parse(byDue?r.dueDay:r.day))/86400000;
        r.days=Math.max(0,days);
        bucket=days<=0 ? 0 : (byDue?1:0)+(days<=30?0:days<=60?1:days<=90?2:3);
        r.band=bands[bucket];
      } else r.band=n<0?'Credit':'Settled';
      for (const t of [customerTotal,total]) {
        if (n>0) { t.bands[bucket]+=n; t.gross+=n; }
        else t.credit+=n;
      }
      if (total.gross>maxPaise || total.credit < -maxPaise) throw Error('Totals exceed spreadsheet precision. Use smaller batches.');
    }
    let repeated=0;
    for (const list of invoices.values()) if (list.length>1) {
      repeated+=list.length;
      for (const r of list) r.notes.push('Repeated customer and invoice · included');
    }
    const basis=byDue?'Due date':'Invoice date';
    const rows=items.map(r=>[r.status || (r.notes.length?'Review':'Included'),r.line,text(r.party),text(r.invoice),
      r.day??text(r.date),r.dueDay??text(r.due),r.value??text(r.amount),r.days,r.band,r.notes.join(' · '),cutoff,basis]);
    const values=t=>[...t.bands,t.gross,t.credit,t.gross+t.credit].map(n=>n/100);
    const names=[...bands,'Gross','Credits','Net'].map(s=>s+' (INR)');
    const show=n=>money.format(n/100);
    return {
      clean:'Included',columns:['Status','Source row','Customer','Invoice number','Invoice date','Due date','Balance (INR)',
        byDue?'Days overdue':'Age in days','Band','Notes','Balance date','Basis'], rows,
      metrics:[['Gross receivables',show(total.gross)],[byDue?'Overdue':'Over 30 days',show(total.gross-total.bands[0])],
        ['Credits',show(total.credit)],['Net balance',show(total.gross+total.credit)]],
      description:(ambiguous?'Check ambiguous text dates in '+ambiguous+(ambiguous===1?' row':' rows')+'. Using '+order+'. ':'')+
        'As of '+cutoff+' · '+basis+'. '+future+' after cut-off excluded. '+repeated+' rows with repeated references included. Credits remain separate.',
      summary:[['Balance date',cutoff],['Basis',basis],['Rows with ambiguous text dates',ambiguous],['After cut-off',future],['Repeated rows included',repeated],
        ...names.map((name,i)=>[name,values(total)[i]])],
      preview:'Ageing totals',
      details:{'Ageing totals':[['Measure','Amount (INR)'],...names.map((name,i)=>[name,values(total)[i]])],
        'Customer balances':[['Customer',...names],...Array.from(customers.values(),t=>[t.customer,...values(t)])]}
    };
  }

  function review(kind,source,mode,asOf) {
    const tool=tools[kind], {rows,header,mapping}=source;
    if (!Number.isInteger(header) || header<0 || header>=rows.length-1) throw Error('Choose a header row with data below it.');
    for (const name of tool.required) if (!(name in mapping)) throw Error('Choose a column for '+tool.fields[name][0]+'.');
    if (source.ambiguous?.size) {
      const labels=[...source.ambiguous].map(key=>tool.fields[key][0]);
      throw Error('Several columns match '+labels.join(', ')+'. Select a column or explicitly choose Not mapped.');
    }
    const cols=Object.values(mapping);
    if (new Set(cols).size!==cols.length) throw Error('Use each source column only once.');
    const items=[], raw=[['Source row',...Object.keys(mapping).map(k=>tool.fields[k][0])]];
    for (let i=header+1;i<rows.length;i++) {
      const row=rows[i];
      const missing=source.formulaWarnings?.get(i+1)?.find(w=>cols.includes(w.column));
      if (missing) throw Error('Check formula result in '+missing.address+'. Save a values-only copy.');
      if (!row.some(v=>text(v))) continue;
      const entry={line:i+1,notes:[]};
      for (const [k,col] of Object.entries(mapping)) entry[k]=row[col];
      items.push(entry);
      raw.push([i+1,...cols.map(c=>String(row[c]??''))]);
    }
    if (!items.length) throw Error('No data below this header. Check the sheet and header row.');
    const result={duplicates:invoices,vouchers,ageing}[kind](items,source,mode,asOf);
    result.exceptions=result.rows.filter(row=>row[0]!==result.clean);
    const invalid=result.rows.filter(row=>row[0]==='Invalid').length;
    result.description=items.length+' source rows · '+invalid+' invalid rows excluded. '+result.description;
    if (invalid===items.length) result.description='No usable rows. Check the column mappings and register format. '+result.description;
    result.summary=[['Source rows',items.length],['Invalid rows',invalid],...(result.summary || result.metrics),['Review',result.description]];
    result.details['Mapped source']=raw;
    return result;
  }
  return {tools,guess,guessHeader,review};
})();
if (typeof module!=='undefined') module.exports=AuditRecords;
