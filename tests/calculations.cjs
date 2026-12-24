'use strict';

const assert = require('node:assert/strict');
const calc = require('../calculations.js');
const gst = (amount, rate, price = 'exclusive', supply = 'local') => calc.gst({amount, rate, price, supply});

assert.equal(gst(10000,18).value,'₹11,800.00');
assert.deepEqual(gst('₹11,800',18,'inclusive').rows.map(row => row[1]),
  ['₹10,000.00','₹900.00','₹900.00','₹1,800.00']);
assert.equal(gst('1,00,000',12,'exclusive','inter').rows[1][1],'₹12,000.00');
assert.equal(gst('100',0.25,'exclusive','ut').rows[2][1],'₹0.13');
assert.equal(gst('123.45',0,'inclusive').rows[0][1],'₹123.45');
for (const value of ['','1e6','12,1234','-5','1.001','Infinity']) assert.throws(() => gst(value,18));
assert.throws(() => gst(100,'1e1'));

const tds = (category,amount,previous=0,withheld=0) => calc.tds({category,amount,previous,withheld});
for (const [category,limit,expected] of [
  ['professional',50000,'₹5,000.10'],['technical',50000,'₹1,000.02'],['rent',50000,'₹5,000.10'],
  ['equipment',50000,'₹1,000.02'],['commission',20000,'₹400.02'],
  ['individual',30000,'₹300.01'],['other',30000,'₹600.02']
]) {
  assert.equal(tds(category,limit).value,'₹0.00');
  assert.equal(tds(category,limit+1).value,expected);
}
assert.equal(tds('director',1000).value,'₹100.00');
assert.equal(tds('professional',20000,40000).value,'₹6,000.00');
assert.equal(tds('professional',20000,60000,6000).value,'₹2,000.00');
assert.equal(tds('rent',10000,40000).value,'₹0.00');
assert.equal(tds('individual',30000,70000).value,'₹0.00');
assert.equal(tds('other',10000,95000,1000).value,'₹1,100.00');
assert.equal(tds('individual',40000,40000,400).value,'₹400.00');
assert.match(tds('professional',1,50000).note,/exceeds/);
assert.throws(() => tds('professional',1000,0,200));

assert.deepEqual(calc.emi({principal:100,rate:0,term:3}).schedule, [
  [1,10000,3333,3333,0,6667],[2,6667,3333,3333,0,3334],[3,3334,3334,3334,0,0]
]);
for (const [principal,rate,term] of [[100000,10,12],[1000000,9,60],[10000000,8.125,360],[10000,0,600],[2222.5,1.25,1]]) {
  const {schedule} = calc.emi({principal,rate,term});
  assert.equal(schedule.length,term);
  assert.equal(schedule.at(-1)[5],0);
  assert.equal(schedule.reduce((s,row) => s+row[3],0),principal*100);
  for (const [,opening,payment,capital,interest,closing] of schedule) {
    assert.equal(opening-capital,closing);
    assert.equal(capital+interest,payment);
    assert(interest >= 0 && capital > 0);
  }
}
assert.throws(() => calc.emi({principal:10,rate:9,term:0}));
for (const [principal,rate,term,last] of [[300000,42,360,3970415],[500000,24,600,558123]]) {
  const result=calc.emi({principal,rate,term});
  assert(result.adjusted);
  assert.equal(result.schedule.at(-1)[2],last);
  assert.equal(result.schedule.at(-1)[5],0);
}
assert.throws(()=>calc.emi({principal:200000,rate:30,term:480}),/Rounding/);
assert.equal(calc.dscr({cash:150,loans:[{principal:60,interest:20},{principal:30,interest:10}]}).value,'1.25×');
assert.throws(() => calc.dscr({cash:100,loans:[{principal:0,interest:0}]}));
assert.equal(calc.breakeven({price:1,variable:0.7,fixed:10,target:2}).value,'34 units');
assert.throws(() => calc.breakeven({price:1,variable:1,fixed:10,target:0}));
const ratio = {assets:300,excluded:100,liabilities:200,equity:50,debt:150,sales:1000,profit:-50};
for (const profit of ['-₹50','(₹50.00)','-Rs. 50']) assert.equal(calc.ratios({...ratio,profit}).rows.at(-1)[1],'-5.00%');
for (const profit of ['+50','+₹50','+Rs. 50']) assert.equal(calc.ratios({...ratio,profit}).rows.at(-1)[1],'5.00%');
for (const profit of ['++50','+₹-50','-₹+50','(+₹50)']) assert.throws(()=>calc.ratios({...ratio,profit}));
for (const profit of ['-₹-50','(-50)','₹(₹50)']) assert.throws(()=>calc.ratios({...ratio,profit}));
assert.deepEqual(calc.ratios(ratio).rows.map(r=>r[1]),['1.00×','₹100.00','3.00×','-5.00%']);
assert.throws(() => calc.ratios({...ratio,equity:0}));
const npv = flows => calc.investment({rate:10,flows});
assert.equal(npv('-100\n110').value,'₹0.00');
assert.equal(npv('-100\n110').rows[0][1],'10.00%');
assert.equal(npv('-100\n80').rows[0][1],'-20.00%');
assert.equal(npv('-100\n230\n-132').rows[0][1],'Unavailable');
assert.equal(npv('100\n200').rows[0][1],'Unavailable');
assert.equal(npv('-1000\n0\n1210').value,'₹0.00');
assert.throws(() => npv('-100\n\n120'));
const asset = changes => calc.depreciation({cost:100,residual:0,years:3,method:'slm',...changes});
assert.deepEqual(asset().schedule.map(row=>row[2]), [3333,3334,3333]);
assert.equal(asset({cost:'0.01',years:100}).schedule.at(-1)[4],0);
assert.equal(asset({residual:100}).value,'₹0.00');
assert.throws(()=>asset({residual:101}));
assert.throws(()=>asset({years:1.5}));
assert.throws(()=>asset({years:101}));
assert.throws(()=>asset({method:'wdv',rate:''}));
for (const rate of ['0','0.001','19.999','50','100']) {
  const {schedule} = asset({method:'wdv',cost:'999999999999.99',rate,residual:'74.23',years:100});
  let last = 99999999999999;
  for (const [,opening,charge,accumulated,closing] of schedule) {
    assert.equal(opening,last);
    assert.equal(opening-charge,closing);
    assert.equal(accumulated+closing,99999999999999);
    assert.ok(closing>=7423 && charge>=0);
    last = closing;
  }
}
const flow = changes => calc.cashflow({opening:'-0.50',operatingIn:1,operatingOut:0,
  investingIn:0,investingOut:2,financingIn:3,financingOut:2,...changes});
assert.equal(flow().value,'-₹0.50');
assert.equal(flow({observed:0}).mismatch,true);
assert.equal(flow({observed:'(0.50)'}).mismatch,false);
assert.equal(flow({observed:''}).rows.length,5);
assert.throws(()=>flow({operatingOut:-1}));
assert.throws(()=>flow({financingIn:''}));
assert.throws(()=>flow({observed:'1.123'}));
const dp = overrides => calc.drawingPower({asOf:'2026-11-30',stock:2400000,excluded:200000,creditors:600000,
  stockMargin:25,debts:1200000,overdue:200000,debtMargin:40,limit:2000000,used:1550000,...overrides});
const statement = overrides => Object.fromEntries(dp(overrides).csvRows);
assert.equal(statement()['Drawing power (INR)'],'1800000.00');
assert.equal(statement()['Available to draw (INR)'],'250000.00');
assert.equal(statement({limit:1600000})['Available to draw (INR)'],'50000.00');
assert.equal(statement({limit:1550000})['Available to draw (INR)'],'0.00');
assert.equal(dp({used:1800000}).mismatch,false);
assert.equal(statement({used:'1800000.01'})['Excess outstanding (INR)'],'0.01');
assert.equal(statement({stockMargin:100,debtMargin:100})['Drawing power (INR)'],'0.00');
assert.equal(statement({stockMargin:0,debtMargin:0})['Drawing power (INR)'],'2600000.00');
assert.equal(statement({creditors:2200000,overdue:1200000})['Drawing power (INR)'],'0.00');
assert.equal(statement({stock:'0.01',excluded:0,creditors:0,debts:'0.01',overdue:0,
  stockMargin:50,debtMargin:50})['Drawing power (INR)'],'0.02');
assert.equal(statement({asOf:'2028-02-29'})['Stock statement date'],'2028-02-29');
assert.throws(()=>calc.calendarDay('0000-01-01'));
const dated = asOf=>calc.drawingPower({asOf,stock:1,excluded:0,creditors:0,debts:0,overdue:0,
  stockMargin:0,debtMargin:0,limit:1,used:0},new Date(2026,3,1,23,59));
assert.equal(dated('2026-03-01').warning,'');
assert.match(dated('2026-02-28').warning,/32 days old/);
assert.match(dated('2026-04-02').warning,/Future/);
for (const invalid of [{asOf:'2026-02-29'},{stock:-1},{excluded:2400001},{creditors:2200001},
  {stockMargin:'25.0001'},{debtMargin:101},{used:-1},{limit:0},{overdue:1200001},{debts:''}]) {
  assert.throws(()=>dp(invalid));
}
const pledge = (valuation, haircut=0, claims=0) => ({valuation,haircut,claims});
const cover = (loan,...assets) => calc.collateral({loan,assets});
const sample = cover('20,00,000',pledge('40,00,000',25,500000));
assert.equal(sample.value,'1.25×');
assert.equal(sample.rows[0][1],'50.00%');
assert.deepEqual(sample.rows[1],['Combined LTV','62.50%']);
const overClaim = cover(2000000,pledge(4000000,25,500000),pledge(1000000,0,3000000));
assert.equal(overClaim.rows[1][1],'110.00%');
assert.equal(overClaim.value,'1.25×');
assert.equal(overClaim.mismatch,true);
assert.match(overClaim.note,/Asset 2.*₹20,00,000.00/);
assert.equal(sample.rows.at(-1)[1],'₹5,00,000.00');
assert.equal(cover(2000000,pledge(4000000,40,500000)).value,'0.95×');
assert.equal(cover(10,pledge(20,75,100),pledge(10)).value,'1.00×');
assert.equal(cover(10,pledge(20,100)).value,'0.00×');
assert.equal(cover('0.01',pledge('0.01',50)).value,'1.00×');
assert.equal(cover(8,pledge(1)).value,'0.13×');
const tinyGap = cover(100,pledge('99.99'));
assert.equal(tinyGap.value,'1.00×');
assert.equal(tinyGap.mismatch,true);
assert.deepEqual(tinyGap.rows.at(-1),['Collateral shortfall','₹0.01']);
assert.equal(cover('0.01',...Array(8).fill(pledge('999999999999.99'))).value,'799999999999992.00×');
assert.equal(cover('999999999999.99',pledge('0.01')).rows[0][1],'9999999999999900.00%');
for (const bad of [pledge(0),pledge(-1),pledge(1,101),pledge('1,2'),pledge(1,'2%'),pledge(1,0,-1),
  pledge(1,'12.3456'),pledge(1,-1),pledge(1,0,'')]) assert.throws(()=>cover(1,bad));
assert.throws(()=>cover(0,pledge(1)));
assert.throws(()=>cover(1));
assert.throws(()=>cover(1,...Array(9).fill(pledge(1))));

const project = require('../project-finance.js');
const interest = options => project.idc({opening:'0.50',apr:12,months:1,payment:'cash',
  timing:'start',draws:[{month:1,draw:0}],...options});
assert.equal(interest({}).value,'₹0.01');
assert.equal(interest({opening:0,timing:'end',draws:[{month:1,draw:5000}]}).value,'₹0.00');
assert.equal(interest({opening:0,draws:Array(24).fill({month:1,draw:100})}).value,'₹24.00');
for (const options of [{months:0},{months:121},{draws:[]},{draws:Array(25).fill({month:1,draw:1})},
  {draws:[{month:1,draw:-1}]},{draws:[{month:2,draw:100}]},{payment:'other'},{timing:'mid'},
  {opening:0},{opening:'999999999999.99',months:120,payment:'roll',apr:100}]) {
  assert.throws(()=>interest(options));
}
const model = options => project.sensitivity({initial:'0.01',years:1,discount:100,
  sales:'0.01',cost:0,terminal:0,step:50,...options});
assert.equal(model({}).value,'-₹0.01');
assert.equal(Object.fromEntries(model({}).sheets.Summary)['Project life'],'1 year');
assert.equal(Object.fromEntries(model({years:2}).sheets.Summary)['Project life'],'2 years');
assert.equal(model({sales:'0.03'}).value,'₹0.01');
assert.equal(model({discount:0}).value,'₹0.00');
assert.equal(model({discount:0,scenario:0}).value,'-₹0.01');
assert.equal(model({years:50,discount:0,terminal:'(0.10)'}).value,'₹0.39');
for (const options of [{years:0},{years:51},{scenario:25},{step:0},{step:1.5},{terminal:'1,2'},
  {cost:-100},{sales:'999999999999.99',years:50,discount:0}]) assert.throws(()=>model(options));

const review = {target:70,floor:3,weight0:25,weight1:20,weight2:15,weight3:25,weight4:15};
for (let i=0;i<6**5;i++) {
  const ratings = Array.from({length:5},(_,j)=>Math.floor(i/6**j)%6);
  ratings.forEach((v,j)=>review['rating'+j]=v);
  const result = project.viability(review);
  const points = ratings.reduce((sum,v,j)=>sum+v*[5,4,3,5,3][j],0);
  assert.equal(result.value,points.toFixed(1)+' / 100');
  assert.equal(result.mismatch,points<70 || Math.min(...ratings)<3);
  const failed=ratings.filter(v=>v<3).length;
  const overall=Object.fromEntries(result.sheets.Summary)['Overall review'];
  assert.equal(overall,Object.fromEntries(result.rows)['Overall review']);
  assert.equal(overall.startsWith('Score target met'),points>=70);
  assert.equal(overall.endsWith('All minimum ratings met'),failed===0);
  if (failed) assert.ok(overall.includes(failed+' area'));
}
for (const options of [{target:101},{floor:-1},{weight4:0},{weight2:14},{rating0:6},{rating2:''},
  {rating3:2.1},{note1:'text'.repeat(46)}]) assert.throws(()=>project.viability({...review,...options}));
console.log('Calculator tax boundaries, rounding, repayment schedules and finance checks passed.');
