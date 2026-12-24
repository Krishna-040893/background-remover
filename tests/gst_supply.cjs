'use strict';

const assert = require('node:assert/strict');
const {gstTds, gstTcs, placeOfSupply} = require('../gst-supply.js');
const csv = result => Object.fromEntries(result.csvRows);
const tds = {contract:'2,50,000.01', payment:'80,000', coverage:'covered', supplier:'TN', place:'TN', deductor:'TN'};
const tcs = {month:'2024-08', sales:'500000', returns:'40000', supplier:'MH', place:'MH'};
const deduction = overrides => csv(gstTds({...tds,...overrides}))['GST TDS (INR)'];
const collection = overrides => csv(gstTcs({...tcs,...overrides}))['GST TCS (INR)'];

assert.equal(deduction({contract:'250000'}),'0.00');
assert.equal(deduction({}),'1600.00');
assert.equal(deduction({coverage:'excluded'}),'0.00');
for (const override of [{contract:'250000'},{coverage:'excluded'},{deductor:'DL'}]) {
  const skipped = csv(gstTds({...tds,...override}));
  assert.equal(skipped['Rate split'],'No deduction');
  assert.equal(skipped['Combined rate (%)'],0);
}
assert.equal(csv(gstTds({...tds,payment:'0.01'}))['Combined rate (%)'],2);
assert.equal(deduction({contract:'999999999999.99',payment:'999999999999.99'}),'20000000000.00');
for (const bad of [{coverage:'unknown'},{deductor:''},{payment:'0'},{payment:'250000.02'},{contract:'1,2,345'}]) {
  assert.throws(() => deduction(bad));
}
const outside = gstTds({...tds,deductor:'MH'});
assert.doesNotMatch(outside.note,/Three different/);
const three = gstTds({...tds,place:'KA',deductor:'MH'});
assert.match(three.note,/Three different.*CBIC SOP 4\(g\).*Section 51\(1\).*GSTR-7/);
assert.equal(three.adjusted,true);
assert.equal(csv(three).Check,three.note);
assert.equal(csv(three)['GST TDS (INR)'],'0.00');
for (const supplier of ['TN','KA','CH']) {
  for (const place of ['TN','KA','CH']) {
    for (const deductor of ['TN','KA','CH']) {
      assert.equal(deduction({supplier,place,deductor}),[supplier,place].includes(deductor) ? '1600.00' : '0.00');
    }
  }
}

assert.equal(collection({}),'2300.00');
assert.equal(csv(gstTcs({...tcs,month:' 2024-08 '}))['Supply month'],'2024-08');
assert.equal(collection({returns:'500000'}),'0.00');
const excess = gstTcs({...tcs, sales:'0', returns:'1.01'});
assert.equal(csv(excess)['GST TCS (INR)'],'0.00');
assert.equal(csv(excess)['Excess returns (INR)'],'1.01');
assert.equal(excess.adjusted,true);
// Round independently at a half-paisa boundary for each local component.
assert.equal(collection({sales:'2',returns:'0'}),'0.02');
assert.equal(collection({sales:'2',returns:'0',place:'KA'}),'0.01');
for (const bad of [{month:'2024-07'},{month:'2024-13'},{month:''},{sales:'-1'},{returns:'0.001'},{supplier:'XX'}]) {
  assert.throws(() => collection(bad));
}

const states = 'AN AP AR AS BR CH CG DN DL GA GJ HR HP JK JH KA KL LA LD MP MH MN ML MZ NL OD PY PB RJ SK TN TS TR UP UK WB'.split(' ');
const goods = {category:'movement',registration:'registered',supplier:'TN',location:'KA'};
for (const supplier of states) {
  const local = ['AN','CH','DN','LA','LD'].includes(supplier) ? 'UTGST' : 'SGST';
  for (const location of states) {
    const result = csv(placeOfSupply({...goods,supplier,location}));
    assert.equal(result['Tax heads'],supplier === location ? 'CGST + '+local : 'IGST');
    assert.equal(result['Place of supply'],result['Delivery destination']);
  }
}
for (const category of ['movement','stationary','general']) {
  const noAddress = {...goods,category,registration:'unregistered',location:'absent'};
  assert.equal(placeOfSupply(noAddress).value,'Tamil Nadu');
  assert.throws(() => placeOfSupply({...noAddress,location:''}));
  assert.throws(() => placeOfSupply({...noAddress,registration:'registered'}));
}
for (const bad of [{category:'unknown'},{registration:''},{category:'property',location:'absent'}]) {
  assert.throws(() => placeOfSupply({...goods,...bad}));
}
console.log('GST TDS, TCS, 1,296 jurisdiction pairs and missing-address checks passed.');
