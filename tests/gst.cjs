'use strict';
const assert = require('node:assert/strict');
const {gstDelay, rcm, composition} = require('../calculations.js');
const get = (report, name) => report.csvRows.find(row => row[0] === name)[1];
const delay = overrides => gstDelay({
  formType:'3b',status:'regular',due:'2026-05-20',filed:'2026-05-30',prior:'85,00,000',
  igst:'40000',igstMin:'3500',cgst:0,cgstMin:0,state:0,stateMin:0,cess:0,cessMin:0,...overrides
});
assert.equal(get(delay(),'Total (INR)'),'680.00');
assert.equal(get(delay(),'Interest base (INR)'),'36500.00');
assert.equal(get(delay(),'Daily fee (INR)'),'50.00');
assert.equal(get(delay(),'Fee cap (INR)'),'2000.00');
assert.match(delay({filed:'2026-05-19'}).warning,/precedes/);
for (const formType of ['1','3b']) {
  for (const [due,last,next] of [['2026-05-20','2029-05-20','2029-05-21'],
    ['2028-02-29','2031-02-28','2031-03-01'],['2028-04-30','2031-04-30','2031-05-01']]) {
    const before=new Date(Date.parse(last)-86400000).toISOString().slice(0,10);
    assert.equal(delay({formType,due,filed:before}).warning,'');
    assert.equal(delay({formType,due,filed:last}).warning,'');
    const late=delay({formType,due,filed:next});
    assert.match(late.warning,/three-year/);
    assert.equal(get(late,'Date warning'),late.warning);
  }
}
for (const filed of ['2026-05-19','2026-05-20']) assert.equal(get(delay({filed}),'Total (INR)'),'0.00');
assert.equal(get(delay({due:'2028-02-28',filed:'2028-03-01'}),'Interest (INR)'),'36.00');
assert.equal(get(delay({due:'2026-12-31',filed:'2027-01-01'}),'Total (INR)'),'68.00');
for (const due of ['','2026-01-20','2026-02-29','2026-04-31','2026-13-20']) assert.throws(()=>delay({due}));
for (const formType of ['3b','1']) {
  for (const [prior,cap] of [['0',2000],['15000000',2000],['15000000.01',5000],['50000000',5000],['50000000.01',10000]]) {
    const result = delay({formType,prior,filed:'2027-05-20'});
    assert.equal(get(result,'Late fee (INR)'),cap.toFixed(2));
    assert.equal(get(result,'Central fee (INR)'),(cap/2).toFixed(2));
    assert.equal(get(result,'Total (INR)'),(cap+(formType==='3b'?6570:0)).toFixed(2));
  }
  assert.equal(get(delay({formType,status:'nil',prior:''}),'Total (INR)'),'200.00');
  assert.equal(get(delay({formType,status:'nil',filed:'2026-07-01'}),'Total (INR)'),'500.00');
}
assert.equal(get(delay({igstMin:999999,cgst:3650,state:3650,cess:365}),'Interest (INR)'),'37.80');
assert.equal(get(delay({igst:0}),'Total (INR)'),'500.00');
for (const value of ['-1','1.003','1,2','']) assert.throws(()=>delay({cgst:value}));

const local = {amount:'25000',rate:'18',supply:'local'};
const reverse = supplies => rcm({region:'ut',supplies});
assert.deepEqual(reverse([local,{amount:'1250',rate:'5',supply:'inter'}]).csvRows.at(-2),
  ['Total','','','26250.00','2250.00','2250.00','62.50','4562.50']);
assert.deepEqual(reverse([{...local,amount:'0.05'}]).csvRows[1].slice(-4),['0.00','0.00','0.00','0.00']);
assert.deepEqual(reverse([{...local,amount:'0.05',supply:'inter'}]).csvRows[1].slice(-4),['0.00','0.00','0.01','0.01']);
assert.deepEqual(reverse(Array(12).fill({...local,amount:'55.45',rate:'5'})).csvRows.at(-2).slice(-4),
  ['16.68','16.68','0.00','33.36']);
assert.equal(reverse(Array(12).fill(local)).csvRows.at(-2).at(-1),'54000.00');
for (const supplies of [[],Array(13).fill(local),[{...local,rate:'0'}],[{...local,amount:'-1'}],
  [{...local,rate:'100.1'}],[{...local,supply:'other'}]]) assert.throws(()=>reverse(supplies));

const levy = overrides => composition({scheme:'other',region:'state',band:'standard',
  prior:4500000,ytd:3200000,base:800000,...overrides});
for (const [scheme,total] of [['other',8000],['manufacturer',8000],['restaurant',40000],['services',48000]]) {
  assert.equal(get(levy({scheme}),'Quarterly levy (INR)'),total.toFixed(2));
  assert.equal(get(levy({scheme,region:'ut'}),'UTGST (INR)'),(total/2).toFixed(2));
  for (const band of ['standard','lower','lowerOther']) {
    const limit = scheme==='services'?5000000:band==='standard'?15000000:7500000;
    assert.equal(get(levy({scheme,band,prior:limit,ytd:limit}),'Remaining turnover (INR)'),'0.00');
    for (const field of ['prior','ytd']) assert.throws(()=>levy({scheme,band,[field]:limit+0.01}),/exceeds/);
  }
}
assert.throws(()=>levy({band:'lower',region:'ut'}),/listed states/);
assert.match(get(levy({band:'lowerOther',region:'ut'}),'Limit source'),/Another registration/);
assert.equal(get(levy({base:800001}),'Quarterly levy (INR)'),'8000.02');
for (const [base,expected] of [['10019.79','250.49'],['10019.89','250.50'],['10020.01','250.50']]) {
  const sample=levy({scheme:'restaurant',base});
  for (const head of ['CGST','SGST']) assert.equal(get(sample,head+' (INR)'),expected);
  assert.deepEqual(reverse([{...local,amount:base,rate:'5'}]).csvRows[1].slice(4,6),[expected,expected]);
}
assert.equal(get(levy({base:0,ytd:0}),'Quarterly levy (INR)'),'0.00');
assert.throws(()=>levy({base:100,ytd:99}),/quarterly base/);
assert.throws(()=>levy({scheme:'unknown'}));
console.log('GST delays, head balances, late fee thresholds, RCM lines, composition bases and ceilings passed.');
