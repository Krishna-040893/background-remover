'use strict';

const assert = require('node:assert/strict');
const {professionalTax} = require('../professional-tax.js');
const example = {state:'KA', salary:'25,000', period:'Feb 2027'};
const compute = fields => professionalTax({...example,...fields});
const cases = [
  ['KA','',24999,0,0], ['KA','',25000,200,300],
  ['MH','men',7500,0,0], ['MH','men',7501,175,175], ['MH','men',10000,175,175], ['MH','men',10001,200,300],
  ['MH','women',25000,0,0], ['MH','women',25001,200,300],
  ['TS','',15000,0,0], ['TS','',15001,150,150], ['TS','',20000,150,150], ['TS','',20001,200,200],
  ['GJ','',12000,0,0], ['GJ','',12001,200,200]
];
for (const [state,band,salary,ordinary,february] of cases) {
  const r = compute({state,band,salary});
  assert.equal(r.schedule.length,12);
  for (const [month,pay,,tax] of r.schedule) {
    const expected = month==='Feb 2027' ? february : ordinary;
    assert.equal(pay,salary*100);
    assert.equal(tax,expected*100);
    assert.equal(compute({state,band,salary,period:month}).value,'₹'+expected+'.00');
  }
  assert.equal(Object.fromEntries(r.csvRows)['Annual PT (INR)'],ordinary*11+february);
}
const marchRaise = compute({state:'MH',band:'men',salary:10000,pay11:10001});
assert.equal(Object.fromEntries(marchRaise.csvRows)['Annual PT (INR)'],2125);
const changed = compute({salary:'₹25,000',pay0:0,pay1:' ',pay10:'24,999.00',pay11:'1,00,000'});
assert.equal(changed.value,'₹0.00');
assert.equal(changed.schedule[1][1],2500000);
assert.equal(changed.schedule[11][1],10000000);
assert.equal(Object.fromEntries(changed.csvRows)['Annual PT (INR)'],2000);
assert.equal(compute({salary:0}).value,'₹0.00');
for (const input of [{state:'MH'}, {state:'MH',band:'constructor'}, {state:'men'}, {state:'__proto__'},
  {state:''}, {period:'Mar 2026'}, {salary:''}, {salary:'-1'}, {salary:'25000.01'}, {salary:'2,5,00'},
  {pay11:'1e5'}, {pay10:'0.50'}, {pay0:'-1'}, {pay2:'1000000000000'}]) assert.throws(()=>compute(input));
console.log('14 slab boundaries across all 12 pay months, monthly changes and input guards passed.');
