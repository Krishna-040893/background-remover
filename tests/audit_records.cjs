'use strict';
const assert = require('node:assert/strict');
const A = require('../audit-records.js');
const source = (kind,rows) => ({rows, header:0, mapping:A.guess(A.tools[kind],rows[0]), dates:'day'});
const metric = r=>Object.fromEntries(r.metrics);
const run = (kind,rows,mode,when) => A.review(kind,source(kind,rows),mode,when);

const duplicateRows = [
  ['Supplier','Invoice no','Invoice date','Amount'],
  ['Café','X-001','01/04/2026','₹1,20,000.50'],
  ['Cafe\u0301','x-001','2026-04-01',120000.5],
  ['Café','X001','01/04/2026',120000.51],
  ['other','X-001','01/04/2026',120000.50],
  ['Café','X-1','01/04/2026',120000.5],
  ['', 'X-1'],[],['Bin','001','29/02/2025',10],['BIN','001','01/04/2026','1,2']
];
let report=run('duplicates',duplicateRows,'strict');
assert.deepEqual(report.rows.map(r=>r[0]),['Matching details','Matching details','Unique','Unique','Unique','Invalid','Repeated key','Repeated key']);
assert.equal(report.rows.at(-1)[1],10);
assert.equal(report.rows[0][6],120000.50);
assert.equal(report.exceptions.length,5);
report=run('duplicates',duplicateRows,'compact');
assert.equal(metric(report)['Conflicting groups'],1);
assert.equal(metric(report)['Extra occurrences'],3);
assert.equal(report.rows[0][0],'Conflicting');
assert.equal(report.rows[4][0],'Unique');
assert.equal(report.rows[0][2],report.rows[2][2]);
assert.equal(run('duplicates',[['Supplier','Invoice'],['X','001'],['X','001']],'strict').rows[0][0],'Repeated key');
assert.throws(()=>run('duplicates',[['Supplier','Vendor','Invoice'],['X','Y','001']],'strict'),/Choose a column/);
const bad=source('duplicates',duplicateRows);
bad.mapping.invoice=bad.mapping.party;
assert.throws(()=>A.review('duplicates',bad,'strict'),/only once/);
assert.throws(()=>A.review('duplicates',{...source('duplicates',duplicateRows),formulaWarnings:new Map([[8,[{address:'B8',column:1}]]])},'strict'),/B8/);
assert.equal(A.guessHeader(A.tools.duplicates,[['Company'],[],duplicateRows[0],...duplicateRows.slice(1)]),2);
assert.equal(metric(run('duplicates',[['Supplier','Invoice'],['X','INV–1'],['X','INV-1']],'compact'))['Repeated groups'],0);

const v=[['Voucher no','Series'],['PV/0010/25-26','A'],['PV/0007/25-26','a'],['pv/7/25-26','A'],['PV/0013/25-26','B'],['PV/0005/26-27','A']];
assert.equal(run('vouchers',v,'single').rows.filter(r=>r[0]==='Invalid').length,5);
report=run('vouchers',v,'third');
assert.equal(report.details['Gap ranges'].length,2);
assert.deepEqual(report.details['Gap ranges'][1].slice(4,7),['PV/0008/25-26','PV/0009/25-26','2']);
assert.equal(report.rows.filter(r=>r[0]==='Repeated').length,2);
assert.equal(metric(report)['Extra occurrences'],1);
assert.equal(metric(report)['Series count'],3);
for (const prefix of [true,false]) {
  const voucher=(name,n)=>prefix?name+'-'+n:n+'-'+name;
  const ids=[voucher('Café','001'),voucher('Cafe\u0301','003'),voucher('Café','001'),voucher('Cafe\u0301','001')];
  for (const order of [ids,[...ids].reverse()]) {
    const result=run('vouchers',[['Voucher','Series'],...order.map(id=>[id,'Main'])],'single');
    assert.deepEqual(metric(result),{'Series count':1,'Gap ranges':1,'Missing numbers':'1','Extra occurrences':2});
    assert.equal(result.details['Gap ranges'][1][4].normalize('NFC'),voucher('Café','002'));
    assert.deepEqual(result.rows.filter(row=>row[1]).map(row=>row[3]).sort(),[...ids].sort());
  }
}
assert.equal(metric(run('vouchers',[['Voucher'],['PV-001'],['PV- 003'],['PV/005']],'single'))['Series count'],3);
const huge='9'.repeat(40);
assert.equal(metric(run('vouchers',[['Voucher'],['0'],[huge]],'single'))['Missing numbers'],String(BigInt(huge)-1n));
assert.equal(metric(run('vouchers',[['Voucher'],['PV00'],['PV04'],['RV05']],'single'))['Missing numbers'],'3');
assert.equal(run('vouchers',[['Voucher'],[1000000000000000],['no digits']],'single').exceptions.length,2);
assert.equal(run('vouchers',[['Voucher'],['26/001'],['26/003']],'last').details['Gap ranges'][1][4],'26/002');

const asOf='2024-03-01', day=86400000;
const ago=n=>new Date(Date.parse(asOf)-n*day).toISOString().slice(0,10);
const hdr=['Customer','Invoice','Invoice date','Due date','Balance'];
const ar=[hdr,...[-1,0,1,30,31,60,61,90,91].map((days,i)=>['A','R'+i,ago(100),ago(days),100]),
  ['a','CN',ago(2),'','(7.25)'],['A','zero',ago(1),'',0],['A','tomorrow',ago(-1),'',555],
  ['A','missing',ago(1),'',42],['A','wrong',ago(3),ago(5),55],['B','broken','31/04/2024',ago(0),5]];
report=run('ageing',ar,'due',asOf);
assert.deepEqual(report.details['Customer balances'][1],['A',200,200,200,200,100,900,-7.25,892.75]);
assert.equal(report.rows[2][7],1);
assert.equal(report.rows[11][0],'After cut-off');
assert.equal(report.rows[11][6],555);
assert.equal(Object.fromEntries(report.summary)['Rows with ambiguous text dates'],0);
assert.equal(report.rows.filter(row=>row[0]==='Invalid').length,3);
assert.equal(report.rows[10][8],'Settled');
const repeated=run('ageing',[hdr,ar[2],ar[2]],'due',asOf);
assert.equal(repeated.exceptions.length,2);
assert.equal(repeated.details['Customer balances'][1].at(-1),200);
assert.throws(()=>run('ageing',ar,'due','2026-02-29'),/Invalid date/);
assert.throws(()=>run('ageing',[hdr,['A','R1',ago(1),ago(0),'9999999999999.99'],ar[2]],'due',asOf),/precision/);
assert.throws(()=>run('ageing',[hdr.map(c=>c==='Balance'?'Invoice value':c),ar[1]],'invoice',asOf),/Outstanding balance/);

const mixed=[hdr,['A','I-1','03/02/2026','04/01/2026',1000],['A','I-2','02/03/2026','03/04/2026',500]];
for (const dates of ['day','month']) {
  const review=mode=>A.review('ageing',{...source('ageing',mixed),dates},mode,'2026-04-30');
  const due=review('due'), issued=review('invoice');
  for (const result of [due,issued]) {
    assert.equal(Object.fromEntries(result.summary)['Rows with ambiguous text dates'],2);
    assert.ok(result.description.includes('Using '+dates+' first'));
    assert.ok(result.rows.every(r=>r[9].includes('Ambiguous invoice and due dates · using '+dates+' first')));
  }
  assert.equal(Object.fromEntries(due.summary)['Gross (INR)'],dates==='day'?500:1500);
  assert.deepEqual(due.rows.map(r=>r[7]),dates==='day'?[undefined,27]:[29,57]);
  assert.deepEqual(issued.rows.map(r=>r[7]),dates==='day'?[86,59]:[59,86]);
  assert.equal(Object.fromEntries(issued.summary)['Gross (INR)'],1500);
}
const extras=[hdr,['A','later',ago(-1),'15/03/2024','-250.50'],['A','bad',ago(-1),'31/04/2024','bad'],
  ['A','credit',ago(3),'31/04/2024',-100],['A','settled',ago(1),ago(2),0],
  ['A','optional',ago(3),'31/04/2024',120],['A','same','01/01/2024','02/02/2024',10],
  ['A','text time','02/01/2024T12:00','15/02/2024',20]];
for (const mode of ['invoice','due']) {
  const result=run('ageing',extras,mode,asOf);
  const [later,bad,credit,settled,optional,same,time]=result.rows;
  assert.equal(later[0],'After cut-off');
  assert.deepEqual(later.slice(5,7),['2024-03-15',-250.5]);
  assert.equal(bad[0],'Invalid');
  assert.match(bad[9],/Invalid due date.*After cut-off.*number/);
  assert.equal(credit[0],'Review');
  assert.match(credit[9],/Invalid due date/);
  assert.match(settled[9],/Due date before invoice date/);
  assert.equal(optional[0],mode==='due'?'Invalid':'Review');
  assert.equal(same[9],'');
  assert.match(time[9],/Ambiguous invoice date/);
  assert.equal(Object.fromEntries(result.summary)['Net (INR)'],mode==='due'?-70:50);
}

let seed=1651;
function random(n) {
  seed=(Math.imul(1664525,seed)+1013904223)>>>0;
  return Math.floor(seed/4294967296*n);
}
for(let i=0;i<300;i++){
  // Enumerate the integers absent in each series independently of the range algorithm.
  const seq=[['Voucher','Series']], books=[new Set(),new Set(),new Set()],expected=[];
  const ledger=[hdr], groups=new Map(), bills=[['Supplier','Invoice']], counts=new Map();
  for(let j=0;j<100;j++){
    const book=random(3), no=random(100), who='Customer '+book;
    books[book].add(no);
    seq.push(['V'+String(no).padStart(3,'0'),who]);
    bills.push([who,String(no)]);
    const key=book*100+no;
    counts.set(key,(counts.get(key)||0)+1);
    const days=random(125), cents=random(9999999)-100000;
    ledger.push([who,'R'+j,ago(days),ago(days),cents/100]);
    if (!groups.has(who)) groups.set(who,[0,0,0,0,0,0]);
    const idx=cents<0?5:Math.min(4,Math.ceil(days/30));
    groups.get(who)[idx]+=cents;
  }
  const duplicate=metric(run('duplicates',bills,'strict'));
  assert.equal(duplicate['Repeated groups'],[...counts.values()].filter(n=>n>1).length);
  assert.equal(duplicate['Extra occurrences'],100-counts.size);
  const checks=run('vouchers',seq,'single');
  books.forEach((book,i)=>{
    for(let x=Math.min(...book);x<=Math.max(...book);x++) if(!book.has(x)) expected.push(i*100+x);
  });
  const actual=[];
  for(const [, ,who,,a,b] of checks.details['Gap ranges'].slice(1))
    for(let x=+a.slice(1);x<=+b.slice(1);x++) actual.push(Number(who.at(-1))*100+x);
  assert.deepEqual(actual.sort((a,b)=>a-b),expected);
  const aged=run('ageing',ledger,'due',asOf);
  for(const [who,...values] of aged.details['Customer balances'].slice(1)){
    const expected=groups.get(who), gross=expected.slice(0,5).reduce((a,b)=>a+b);
    assert.deepEqual(values,[...expected.slice(0,5),gross,expected[5],gross+expected[5]].map(c=>c/100));
  }
}
console.log('Duplicate, gap and ageing boundaries and 300 independent 100-row registers per tool passed.');
