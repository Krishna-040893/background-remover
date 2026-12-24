'use strict';
const assert=require('node:assert/strict');
const {calculate}=require('../quorum.js');
const board={meeting:'board',total:10,vacant:2,present:2};
const check=overrides=>calculate({...board,...overrides});
assert.equal(check({}).short,1);
assert.equal(check({articles:5}).short,3);
assert.equal(check({present:''}).short,null);
assert.equal(check({present:0}).short,3);
assert.equal(check({present:3}).short,0);
assert.match(check({articles:9}).verdict,/exceeds/);
assert.throws(()=>check({total:7,vacant:8}),/Vacant seats cannot exceed board seats/);
assert.match(check({articles:4}).rule,/higher minimum of 4 in the articles/);
for (const q of [check({articles:9,present:8}),check({meeting:'public',total:4,present:4})]) {
  assert(q.impossible);
  assert.equal(q.short,null);
  assert.equal(Object.fromEntries(q.csv).Shortfall,'Not achievable');
}
for (const bad of ['00,002','00,00,000','0,001']) assert.throws(()=>check({present:bad}));
assert.equal(check({meeting:'private',total:45,vacant:'bad'}).required,2);
for(const [total,required] of [[7,5],[999,5],[1000,5],['1,001',15],[4999,15],[5000,15],
                              [5001,30],['1,00,000',30],['1,000,000',30],[999999999,30]]) {
  for(const present of [0,required-1,required,required+1]) {
    const q=check({meeting:'public',total,present});
    assert.equal(q.required,required);
    assert.equal(q.short,Math.max(0,required-present));
  }
}
// Count the smallest whole attendance that covers at least a third of filled seats.
let cases=0;
for(let seats=2;seats<=120;seats++){
  for(let vacant=0;vacant<=seats-2;vacant++){
    let expected=2;
    while(expected*3<seats-vacant) expected++;
    const q=check({total:seats,vacant,present:expected-1});
    assert.equal(q.required,expected);
    assert.equal(q.short,1);
    cases++;
  }
}
for(const value of [-1,'-0','2.0','2e1','3,5','1,2,000','+5','1 23','₹10','1000000000','=4+2']){
  for(const key of ['total','vacant','articles','present']) assert.throws(()=>check({[key]:value}));
}
for(const inputs of [{meeting:'other'},{total:0},{total:''},{vacant:''},{vacant:9},{vacant:11},
                     {present:9},{articles:2},{meeting:'public',total:5001,articles:15}])
  assert.throws(()=>check(inputs));
console.log(cases,'board combinations, membership bands, articles and count validation passed.');
