'use strict';

const assert = require('node:assert/strict');
const {salaryTds,annualReturn,gstRefund} = require('../tax-worksheets.js');
const summary = result => Object.fromEntries(result.sheets.Summary);
const salary = options => salaryTds({gross:'15,00,000',newRelief:0,oldRelief:150000,withheld:0,runs:12,regime:'new',...options});
assert.equal(salary().value,'₹8,125.00');
const jobChange = salary({withheld:60000,runs:5});
assert.deepEqual(jobChange.sheets['Pay runs'].slice(1).map(row=>row[1]),Array(5).fill(7500));
assert.equal(summary(salary({regime:'old'}))['Annual tax (INR)'],210600);
for (const [gross,tax] of [[1275000,0],[1275004.99,0],[1275005,10],[1285000,10400],[1375000,78000],
  [1675000,124800],[2075000,208000],[2475000,312000],[5000000,1099800]]) {
  assert.equal(summary(salary({gross}))['Annual tax (INR)'],tax);
}
assert.equal(summary(salary({gross:550000,regime:'old',oldRelief:0}))['Annual tax (INR)'],0);
assert.equal(summary(salary({gross:550005,regime:'old',oldRelief:0}))['Annual tax (INR)'],13000);
assert.equal(summary(salary({gross:1275005.50}))['Annual tax (INR)'],10);
const relief = salary({gross:1345010,oldRelief:0,runs:4});
assert.equal(Object.fromEntries(relief.sheets.Comparison)['Marginal relief'],491.50);
assert.equal(summary(relief)['Annual tax (INR)'],72810);
assert.deepEqual(relief.sheets['Pay runs'].slice(1).map(row=>row[1]),[18202,18202,18202,18204]);
assert.equal(summary(salary({withheld:100000}))['Excess (INR)'],2500);
for (let runs=1;runs<=12;runs++) {
  const plan=salary({withheld:12000.59,runs}).sheets['Pay runs'].slice(1);
  assert.equal(plan.length,runs);
  assert.equal(plan.reduce((sum,row)=>sum+Math.round(row[1]*100),0),8549941);
  assert.equal(plan.at(-1)[2],0);
}
for (const bad of [{gross:5000000.01},{gross:''},{withheld:-1},{withheld:1600000},{regime:'x'},
  {oldRelief:1500001},{runs:'1.0'},{runs:13},{newRelief:'1,2'}]) assert.throws(()=>salary(bad));

const refund = changes=>gstRefund({route:'export',supply:600000,total:1000000,credit:150000,closing:100000,current:85000,...changes});
assert.equal(refund().value,'₹85,000.00');
assert.equal(refund({closing:70000,current:110000}).value,'₹70,000.00');
assert.equal(refund({current:150000}).value,'₹90,000.00');
assert.equal(refund({closing:0}).value,'₹0.00');
assert.equal(refund({supply:1,total:2,credit:0.01}).value,'₹0.01');
const inverted = {route:'inverted',credit:120000,all:150000,output:30000};
assert.equal(refund(inverted).value,'₹48,000.00');
assert.doesNotMatch(JSON.stringify(refund().sheets),/offset/i);
const capped = refund({...inverted,supply:500000,total:800000,credit:90000,all:100000,output:20000,current:38250});
assert.equal(Object.fromEntries(capped.sheets.Calculation)['Tax offset'],18000);
assert.equal(capped.value,'₹38,250.00');
assert.match(summary(capped).Calculation,/offset/);
assert.equal(refund({...inverted,output:100000}).value,'₹0.00');
assert.equal(refund({...inverted,credit:0.01,all:0.04,output:0.01,supply:1,total:2}).value,'₹0.00');
for (const bad of [{route:''},{supply:1.001},{total:0},{supply:1000001},{closing:-1},{current:''},
  {...inverted,all:0},{...inverted,all:119999.99},{...inverted,output:''}]) assert.throws(()=>refund(bad));

const zero = {books:0, draft:0, plus:0, minus:0};
for (let i=0;i<4;i++) for (const key of ['itc','six','a','b','c','due','cash','used']) zero[key+i]=0;
assert.equal(annualReturn(zero).value,'0 of 13');
const opposing = annualReturn({...zero,due0:18000,cash0:17900,due1:9000,cash1:9100});
assert.equal(opposing.value,'2 of 13');
assert.equal(summary(opposing)['Table 9 positive gaps'],100);
assert.equal(summary(opposing)['Table 9 negative gaps'],-100);
const signedCredit = annualReturn({...zero,a0:100,b0:120,c0:-10});
assert.equal(signedCredit.sheets['ITC (INR)'][1].at(-1),-10);
assert.equal(signedCredit.value,'1 of 13');
assert(!annualReturn(zero).rows.some(([,v])=>v==='-₹0.00'));
const annual = annualReturn({...zero,books:110,draft:100,plus:15,minus:5,due0:500.01,used0:500,due1:500,cash1:500.01,
  a2:100,b2:95,c2:5,itc3:-5,six3:-5});
assert.equal(annual.value,'2 of 13');
assert.equal(summary(annual)['Table 9 positive gaps'],0.01);
assert.equal(summary(annual)['Table 9 negative gaps'],-0.01);
assert.equal(annual.sheets.Review.length,3);
assert.equal(annualReturn({...zero,books:-100,draft:-100}).value,'0 of 13');
for (const bad of [{minus:-1},{itc0:''},{used2:-1},{a3:'1e5'}]) assert.throws(()=>annualReturn({...zero,...bad}));
console.log('Salary tax, rebate and rounding boundaries, 12 pay plans, both refund routes and annual checks passed.');
