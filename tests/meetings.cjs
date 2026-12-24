'use strict';
const assert=require('node:assert/strict');
const {agm,notice,roc,fees,adt,mgt,voting}=require('../meetings.js');
const iso=d=>new Date(d).toISOString().slice(0,10);
const day=86400000;

const sample={agmDue:'2026-09-30',held:'2026-09-30',filed:'2026-12-16',documentType:'AOC-4',basis:'fy26',band:'5to25'};
const data=result=>Object.fromEntries(result.rows);
assert.equal(fees(sample).value,400);
assert.equal(fees({...sample,basis:'standard'}).value,5100);
assert.equal(fees({...sample,filed:'2027-01-01'}).value,6700);
let feeCases=0;
for (const [documentType,due,cutoff] of [
  ['AOC-4','2026-10-30','2026-12-31'],['MGT-7','2026-11-29','2027-01-31'],['MGT-7A','2026-11-29','2027-01-31']
]) {
  for (const [band,normal] of Object.entries({none:200,under1:200,'1to5':300,'5to25':400,'25to100':500,'100plus':600})) {
    for (const basis of ['fy26','standard']) for (let delta=-1;delta<=65;delta++) {
      const filed=iso(Date.parse(due)+delta*day);
      const result=fees({...sample,documentType,band,basis,filed}), rows=data(result);
      const extra=basis==='fy26' && filed<=cutoff?0:100*Math.max(0,delta);
      assert.equal(rows['Standard due date'],due);
      assert.equal(rows['Days past due'],Math.max(0,delta));
      assert.equal(rows['Normal fee (INR)'],normal);
      assert.equal(rows['Additional fee (INR)'],extra);
      assert.equal(result.value,normal+extra);
      assert.equal(result.warning,extra>0);
      feeCases++;
    }
  }
}
for (const [documentType,basis,filed,deadline,delay,value] of [
  ['AOC-4','standard','2026-12-14','2026-10-30',45,4900],
  ['AOC-4','fy26','2027-01-01','2026-10-30',63,6700],
  ['MGT-7','fy26','2027-02-01','2026-11-29',64,6800],
  ['MGT-7A','fy26','2027-02-01','2026-11-29',64,6800],
  ['MGT-7','fy26','2027-01-31','2026-11-29',63,400],
  ['AOC-4','fy26','2026-12-31','2026-10-30',62,400]
]) {
  const result=fees({...sample,held:'2026-11-15',documentType,basis,filed});
  assert.equal(result.value,value);
  assert.equal(data(result)['Fee reference date'],sample.agmDue);
  assert.equal(data(result)['Standard due date'],deadline);
  assert.equal(data(result)['Days past due'],delay);
  assert(result.warning);
  assert.match(result.verdict,/Late AGM/);
}
for (const [documentType,filed] of [['AOC-4','2027-01-14'],['MGT-7','2027-02-13'],['MGT-7A','2027-02-13']]) {
  const first={...sample,agmDue:'2026-12-31',held:'2026-12-15',documentType,filed};
  const result=fees(first);
  assert.equal(result.value,400);
  assert.equal(data(result)['Fee reference date'],first.held);
  assert(!('Relief through' in data(result)) && !result.warning);
  assert.equal(fees({...first,filed:iso(Date.parse(filed)+day)}).value,500);
}
assert.equal(fees({...sample,agmDue:'2026-11-30',held:'2026-11-15',filed:'2027-01-01'}).value,2100);
assert.equal(fees({...sample,agmDue:'2026-09-15',basis:'standard',filed:'2026-10-16'}).value,500);
assert.equal(fees({...sample,held:'2027-01-01',filed:'2027-01-01'}).value,6700);
assert.deepEqual(fees({...sample,agmDue:' 2026-09-30 ',held:' 2026-09-30 ',filed:' 2026-12-16 '}),fees(sample));
for (const [documentType,firstDay] of [['AOC-4','2018-06-01'],['MGT-7','2018-05-02'],['MGT-7A','2018-05-02']]) {
  const historical={...sample,basis:'standard',documentType,agmDue:firstDay,held:firstDay,filed:'2018-07-02'};
  assert.equal(fees(historical).value,500);
  assert.throws(()=>fees({...historical,agmDue:iso(Date.parse(firstDay)-day)}));
}
for (const bad of [{held:'2025-09-30'},{agmDue:'2027-01-01'},{filed:'2026-09-29'},
  {agmDue:''},{agmDue:undefined},{agmDue:'2026-02-29'},{held:'2026-11-15',filed:'2026-11-14'},
  {documentType:'ADT-1'},{band:''},{basis:'waive'},{filed:'2026-02-29'},
  {basis:'standard',held:'2018-05-31'}]) assert.throws(()=>fees({...sample,...bad}));

const appointment={held:'2024-02-15'};
assert.deepEqual(adt({held:' 2024-02-15 ',filed:'  '}),adt(appointment));
assert.deepEqual(mgt({regime:'standard',resolution:' 2024-02-15 ',filed:'  '}),
  mgt({regime:'standard',resolution:'2024-02-15'}));
assert.match(roc(appointment).scope,/Producer Companies/);
assert.equal(adt(appointment).value,'2024-02-29');
assert.equal(data(adt(appointment))['15 days after AGM'],'2024-03-01');
assert(!adt({...appointment,filed:'2024-02-29'}).warning);
assert(adt({...appointment,filed:'2024-03-01'}).warning);
assert.throws(()=>adt({...appointment,filed:'2024-02-14'}));
assert.throws(()=>adt({held:'2025-02-29'}));
for (const regime of ['standard','ifsc']) {
  const expected=regime==='standard'?'2024-01-30':'2024-02-29';
  for (const field of ['resolution','ballot','agreement']) {
    const entry={regime,[field]:'2023-12-31'};
    assert.equal(mgt(entry).value,expected);
    assert(!mgt({...entry,filed:expected}).warning);
    assert(mgt({...entry,filed:iso(Date.parse(expected)+day)}).warning);
    assert.throws(()=>mgt({...entry,filed:'2023-12-30'}));
  }
  const multi={regime,resolution:'2024-01-01',agreement:'2024-02-02',ballot:'2023-12-31'};
  assert.equal(mgt(multi).value,expected);
  assert.equal(mgt(multi).warning,regime==='standard');
  assert.throws(()=>mgt({...multi,filed:'2024-01-31'}));
}
assert.throws(()=>mgt({regime:'standard'}));
assert.throws(()=>mgt({regime:'x',agreement:'2026-10-15'}));
console.log(feeCases+' annual fee checks, ADT-1 targets and MGT-14 event checks passed.');

for (const [held,accounts,annual] of [
  ['2026-09-30','2026-10-30','2026-11-29'],
  ['2023-12-31','2024-01-30','2024-02-29'],
  ['2024-02-29','2024-03-30','2024-04-29'],
  ['2025-01-31','2025-03-02','2025-04-01'],
  ['9998-12-31','9999-01-30','9999-03-01']
]) {
  const plan=roc({held});
  assert.equal(plan.value,accounts);
  assert.equal(plan.second,annual);
  assert.deepEqual(plan.rows,[['AGM held',held]]);
  for (const a of [-1,0,1]) for (const b of [-1,0,1]) {
    const report=roc({held,accounts:iso(Date.parse(accounts)+a*day),annual:iso(Date.parse(annual)+b*day)});
    const data=Object.fromEntries(report.rows);
    const states=['1 day early','On deadline','1 day late'];
    assert.equal(data['AOC-4 timing'],states[a+1]);
    assert.equal(data['MGT-7 / 7A timing'],states[b+1]);
    assert.equal(report.warning,a>0 || b>0);
  }
}
for (const bad of [{held:''},{held:'2025-02-29'},{accounts:'2026-09-29'},
  {annual:'2026-09-29'},{annual:'2026-11-31'},{accounts:'30/10/2026'}])
  assert.throws(()=>roc({held:'2026-09-30',...bad}));

const annual={cycle:'later',year:'2026',previous:'2025-06-15'};
assert.equal(agm({...annual,year:' 2026 ',previous:' 2025-06-15 ',proposed:' '}).value,'2026-09-15');
for (const previous of ['2025-01-31','2025-02-01','2025-03-31']) {
  const result=agm({...annual,previous,proposed:'2026-04-02'});
  assert(result.warning);
  assert.match(result.verdict,/Check the cycle/);
}
assert(!agm({...annual,previous:'2025-04-01'}).warning);
assert.equal(agm({...annual,cycle:'first',previous:'invalid'}).value,'2026-12-31');
assert.equal(agm({...annual,previous:'2025-06-30'}).value,'2026-09-30');
assert.equal(agm({...annual,previous:'2025-09-30'}).value,'2026-09-30');
assert.equal(agm({...annual,previous:'2025-01-31'}).value,'2026-04-30');
assert.equal(agm({...annual,previous:'2025-05-31'}).value,'2026-08-31');
assert.equal(agm({...annual,year:'2025',previous:'2024-02-29'}).value,'2025-05-29');
for (const change of [{year:'2026.0'},{year:'026'},{cycle:'other'},{previous:''},{previous:'2025-02-29'},
  {previous:'2026-01-01'},{previous:'2024-12-31'},{proposed:'2026-03-31'},{proposed:'2026-04-31'}])
  assert.throws(()=>agm({...annual,...change}));
for (const [date,warn] of [['2026-09-14',false],['2026-09-15',false],['2026-09-16',true]]) {
  const result=agm({...annual,proposed:date});
  assert.equal(result.warning,warn);
  assert.equal(result.value,'2026-09-15');
}

const send={delivery:'electronic',meeting:'2026-09-30',period:'21'};
assert.equal(notice({...send,period:' 21 ',sent:' '}).value,'2026-09-08');
assert.match(notice({...send,sent:'2010-01-01'}).verdict,/^\d,\d{3} days to spare$/);
assert.equal(notice(send).value,'2026-09-08');
assert.equal(notice({...send,delivery:'post'}).value,'2026-09-06');
for (const change of [{meeting:'2026-02-29'},{meeting:'1901-01-01'},{delivery:'fax'},{period:'20'},
  {period:'21.5'},{period:'1000'},{sent:send.meeting},{sent:'2026-10-01'}])
  assert.throws(()=>notice({...send,...change}));
let dates=0;
for (let t=Date.UTC(2024,0,1);t<Date.UTC(2026,0,1);t+=day) {
  for (const delivery of ['electronic','post']) for (const period of [21,30]) {
    const input={meeting:iso(t),period,delivery};
    const result=notice(input);
    const last=Date.parse(result.value);
    assert.equal((t-last)/day-1,period+(delivery==='post'?2:0));
    for (const delta of [-1,0,1]) {
      const checked=notice({...input,sent:iso(last+delta*day)});
      assert.equal(checked.warning,delta>0);
      assert.equal(Object.fromEntries(checked.rows)['Earliest meeting'],iso(t+delta*day));
      dates++;
    }
  }
}
let pairs=0;
for (const resolution of ['ordinary','special']) for (let favour=0;favour<=100;favour++) {
  for (let against=0;against<=100;against++) {
    if (!favour && !against) continue;
    const result=voting({resolution,favour,against,abstain:'1,00,000'});
    const passes=(a,b)=>resolution==='ordinary'?a>b:a>=3*b;
    assert.equal(result.warning,!passes(favour,against));
    const min=result.value, rest=favour+against-min;
    assert(passes(min,rest) && !passes(min-1,rest+1));
    const extra=Object.fromEntries(result.rows)['New votes needed if opposition stays fixed'];
    assert(passes(favour+extra,against) && (!extra || !passes(favour+extra-1,against)));
    pairs++;
  }
}
const ballot={resolution:'special',favour:'74',against:'26'};
assert.deepEqual(voting({...ballot,abstain:'  '}),voting(ballot));
assert.equal(Object.fromEntries(voting({...ballot,abstain:0}).rows)['Abstentions excluded'],0);
for (const bad of ['00,002','00,00,000','0,001']) assert.throws(()=>voting({...ballot,against:bad}));
assert.equal(voting({...ballot,favour:'74,99,99,99,999',against:'25,00,00,00,001'}).warning,true);
assert.equal(voting({...ballot,favour:'999,999,999,999',against:'999,999,999,999'}).value,1499999999999);
for (const change of [{favour:0,against:0,abstain:10},{against:''},{resolution:'board'},{abstain:'-1'},
  {favour:'1,2'},{favour:'1e5'},{favour:'4.0'},{favour:'1000000000000'}])
  assert.throws(()=>voting({...ballot,...change}));
console.log('ROC dates, AGM limits, '+dates+' dispatch comparisons and '+pairs+' resolution checks passed.');
