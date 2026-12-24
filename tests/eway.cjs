'use strict';

const assert = require('node:assert/strict');
const {calculate} = require('../eway.js');
const plan = overrides => calculate({generated:'2026-12-31', distance:'200', cargo:'regular', ...overrides});

// Advance the date one day for every started block, independently of the calculator.
let count = 0;
for (const [cargo, step] of [['regular',200], ['odc',20], ['ship',20]]) {
  const cursor = new Date('2027-12-31T00:00:00Z');
  let days = 0;
  for (let km = 1; km <= 9999; km++) {
    if ((km - 1) % step === 0) {
      cursor.setUTCDate(cursor.getUTCDate()+1);
      days++;
    }
    const result = plan({generated:'2027-12-31', distance:String(km), cargo});
    assert.equal(result.expiry, cursor.toISOString().slice(0,10));
    assert.equal(Object.fromEntries(result.rows)['Validity days'], days);
    count++;
  }
}
assert.equal(plan({distance:'1,000'}).expiry, '2027-01-05');
assert.equal(plan({generated:'2028-02-28'}).expiry, '2028-02-29');
assert.equal(plan({generated:'2021-01-01'}).expiry, '2021-01-02');
assert.equal(plan({arrival:'2027-01-01'}).late, false);
assert.equal(plan({arrival:'2027-01-02'}).late, true);
assert.throws(() => plan({arrival:'2026-12-30'}));
assert.throws(() => plan({generated:'9998-12-31', distance:'9999', cargo:'ship'}));
assert.throws(() => plan({cargo:'toString'}));
for (const invalid of ['0','0000','1,00','01,000','-4','1e3','10.5','1 200','10000','0,000','',null]) {
  assert.throws(() => plan({distance:invalid}));
}
for (const invalid of ['2020-12-31','2026-02-29','2026-04-31','0000-01-01','x']) {
  assert.throws(() => plan({generated:invalid}));
  assert.throws(() => plan({arrival:invalid}));
}
console.log(count, 'distance and date comparisons plus validation checks passed.');
