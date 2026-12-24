'use strict';
const assert = require('node:assert/strict');
const records = require('../records.js');

const sheet = (rows,bank=false,rollup=false) => ({
  header:0,rows,mapping:records.guess(rows[0],bank),dates:'day',rollup
});
assert.deepEqual(records.guess(['Particulars','Debit (Rs.)','Credit (INR)'],true),{description:0,debit:1,credit:2});
assert.equal(records.date('29-Feb-24'),'2024-02-29');
assert.equal(records.date('04/06/2026','month'),'2026-04-06');
assert.equal(records.date('2026-04-06 00:00:00'),'2026-04-06');
assert.throws(()=>records.date('31/04/2026'));
assert.equal(records.paise('₹1,23,456.70'),12345670);
assert.equal(records.paise('(2,345.12)'),-234512);
assert.throws(()=>records.paise('1,23,4567'));
assert.throws(()=>records.paise('1.009'));
for (const v of ['-₹1,000.00','(₹1,000.00)','-Rs. 1000','INR (1,000)']) assert.equal(records.paise(v),-100000);
for (const v of ['-₹-100','(-100)','₹(₹100)','--100','(₹-100)']) assert.throws(()=>records.paise(v));
for (const v of ['01/04/2026 10:30:00 AM','01-04-2026 02:15 PM','2026-04-01T00:02:01.000+05:30','1-April-26']) {
  assert.equal(records.date(v),'2026-04-01');
}
for (const v of ['10-Marchh-26','10-Mar-26 99:99','10-Mar-26 15:03 pm','2026-04-01T10:00+15:30']) assert.throws(()=>records.date(v));
const credits=sheet([['Date','Description','Amount'],['01/04/26','Rent',5000],['02/04/26','Salary',100000]],true);
assert.throws(()=>records.bank(credits,'auto'),{code:'CONFIRM_CREDITS'});
assert.equal(records.bank({...credits,confirmCredits:true},'auto').summary[5][1],105000);
assert.throws(()=>records.bank({...credits,header:99},'auto'),/header/);
const opening=records.bank(sheet([['Date','Description','Amount','Balance'],
  ['','Opening balance','',100],['01/04/26','Salary','500 CR',500],
  ['bad','Unknown',5,505],['02/04/26','Rent',-50,455]],true),'auto');
assert.deepEqual(opening.rows.map(r=>r[0]),['Opening balance','Review','Invalid','Review']);
assert.equal(opening.rows[1][8],-100);
assert.equal(opening.summary[7][1],1);
assert.match(opening.rows.at(-1)[9],/unchecked/);
const zeroOpening=records.bank(sheet([['Date','Description','Debit','Credit','Balance'],
  ['01/04/26','Opening balance',0,'0.00',100],['02/04/26','Expense',20,0,80]],true),'auto');
assert.equal(zeroOpening.rows[0][0],'Opening balance');
assert.equal(zeroOpening.rows[0][2],'2026-04-01');
assert.equal(zeroOpening.rows[1][8],0);
assert.equal(zeroOpening.metrics[0][1],1);
assert.equal(zeroOpening.exceptions.length,0);
for (const label of ['Opening balance','Opening Balance B/F','Brought forward','Balance B/F','B/F Balance','Bal. b/f',
  'B/F','BY B/F','By Balance B/F','Balance b/d','To Balance b/d','Balance as on 01/04/2025',
  'Opening balance (Rs.)','By Balance B/F (INR) Cr','Opening Balance Brought Fwd','Opening Balance Brought Down',
  'Previous balance','Last statement balance','Balance brought over','B/O','Balance B/F from previous page',
  'Opening balance as on Apr 01, 2025','Beginning balance','B/F 01.04.25','Opening Balance on 01-Apr-2025',
  'Balance forward','Balance Fwd','B/Fwd','Brought Fwd','Opening','Opening Balance (Cr.)','Bal. B/F as at 01-04-25']) {
  for (const newest of [true,false]) {
    for (const [cols,amounts,expense] of [
      [['Debit','Credit'],[0,12000],[500,0]], [['Debit','Credit'],[12000,0],[500,0]],
      [['Amount'],[-12000],[-500]], [['Amount'],['12000 CR'],['500 DR']]
    ]) {
      const rows = [['01/04/2025',label,...amounts,12000],['02/04/2025','Rent',...expense,11500]];
      if (newest) rows.reverse();
      const src = sheet([['Date','Narration',...cols,'Balance'],...rows],true);
      const result = records.bank(src,newest?'newest':'oldest');
      assert.equal(result.summary[6][1],-500);
      assert.equal(result.rows[newest?1:0][0],'Invalid');
      assert.match(result.rows[newest?1:0][9],/(?:Opening|Statement) balance has/);
      rows[newest?1:0].fill(0,2,2+cols.length);
      const fixed = records.bank(src,'auto');
      assert.equal(fixed.rows[newest?1:0][0],'Opening balance');
      assert.equal(fixed.summary[7][1],1);
      assert.equal(fixed.exceptions.length,0);
    }
  }
}
for (const label of ['Closing balance','Closing','C/F','C/D','Bal c/f','To Balance c/f','By Balance C/D',
  'Closing balance (Rs.)','Closing Balance Carried Fwd','Closing Balance Carried Down','Balance c/f to next page',
  'Balance carried forward to next page','Closing balance as on Mar 31, 2026','Ending balance','Carry forward',
  'Balance carried over','Balance c/o','Balance transferred','Balance as per statement','Closing Bal. Dr',
  'Carried forward','Balance Carried Fwd','Balance as of 31/03/2026']) {
  for (const newest of [true,false]) {
    for (const [cols,amounts,expense] of [
      [['Debit','Credit'],[0,11500],[500,0]], [['Debit','Credit'],[11500,0],[500,0]],
      [['Amount'],[-11500],[-500]], [['Amount'],['11500 CR'],['500 DR']]
    ]) {
      const rows = [['02/04/2025','Rent',...expense,11500],['31/03/2026',label,...amounts,0]];
      if (newest) rows.reverse();
      const src = sheet([['Date','Description',...cols,'Balance'],...rows],true);
      const index = newest ? 0 : 1;
      const order = newest ? 'newest':'oldest';
      const result = records.bank(src,order);
      if (label==='Balance transferred') {
        assert.equal(result.pending,true);
        assert.equal(records.bank({...src,decisions:new Map([[index+2,'exclude']])},order).summary[6][1],-500);
        assert.equal(records.bank({...src,decisions:new Map([[index+2,'keep']])},order).pending,false);
      } else {
        assert.equal(result.summary[6][1],-500);
        assert.equal(result.rows[index][0],'Invalid');
        assert.match(result.rows[index][9],/(?:Closing|Statement) balance has/);
      }
      rows[index].fill(0,2,2+cols.length);
      rows[index][2+cols.length] = 11500;
      const fixed = records.bank(src,'auto');
      assert.equal(fixed.rows[index][0],'Closing balance');
      assert.equal(fixed.summary[7][1],1);
      assert.equal(fixed.exceptions.length,0);
    }
  }
}
const boundary = [['Date','Description','Amount','Balance'],
  ['01/04/2025','B/F',0,12000],['02/04/2025','Rent',-500,11500],['03/04/2025','C/F',0,11501]];
const gap = records.bank(sheet(boundary,true),'auto');
assert.equal(gap.rows[2][8],1);
assert.match(gap.rows[2][9],/Balance difference/);
assert.equal(gap.summary[6][1],-500);
assert.throws(()=>records.bank(sheet(boundary,true),'newest'),/statement order/);
const deposit = records.bank(sheet([['Date','Description','Credit','Balance'],
  ['01/04/2025','Opening deposit',500,500]],true),'auto');
assert.equal(deposit.summary[6][1],500);
assert.equal(deposit.rows[0][0],'Review');
assert.match(deposit.rows[0][9],/Amount equals balance/);
assert.equal(deposit.pending,true);
const pair=sheet([['Date','Description','Debit','Credit','Balance'],
  ['01/04/25','Deposit','',500,500],['02/04/25','Payment',500,'',0]],true);
assert.equal(records.bank(pair,'auto').decisions.length,2);
assert.equal(records.bank({...pair,decisions:new Map([[2,'keep']])},'auto').pending,true);
const none=records.bank({...pair,decisions:new Map([[2,'exclude'],[3,'exclude']])},'auto');
assert.equal(none.pending,false);
assert.equal(none.summary[1][1],0);
assert.equal(none.summary[2][1],0);
assert.deepEqual(none.rows.map(r=>r[0]),['Excluded','Excluded']);
for (const name of ['CD 101 Cash Deposit at Branch','BD 450123 Bank Draft Issuance','Balance 50% payment to vendor',
  'BY CD 04012025 CASH DEPOSIT','TO BD 88123 DEMAND DRAFT','Balance 2nd invoice settlement','Opening 1st month rent',
  'Closing 2nd installment','CF 2025 Consultancy Fee','BF 2025 Booking Fee','FWD 998123 Forward contract']) {
  const result=records.bank(sheet([['Date','Narration','Debit','Txn code'],['01/04/25',name,500,'CD']],true),'auto');
  assert.equal(result.rows[0][0],'Parsed',name);
  assert.equal(result.summary[6][1],-500);
}
for (const newest of [false,true]) {
  for (const [label,ref] of [['Total',''],['Grand Total',''],['Subtotal',''],['','To Balance c/f']]) {
    const rows=[['01/04/25','Opening balance','','',12000],['02/04/25','Rent','',500,11500],['31/03/26',label,ref,11500,0]];
    const report=records.bank(sheet([['Date','Description','Reference','Debit','Balance'],...(newest?rows.reverse():rows)],true),'auto');
    assert.equal(report.summary[6][1],-500);
    assert.equal(report.rows[newest?0:2][0],'Invalid');
  }
  for (const ending of [0,'']) {
    const rows=[['01/04/25','Opening balance','',12000],['02/04/25','Rent',500,11500],['31/03/26','Final payment',11500,ending]];
    const src=sheet([['Date','Description','Debit','Balance'],...(newest?rows.reverse():rows)],true);
    const line=newest?2:4;
    assert.equal(records.bank(src,'auto').pending,true);
    for (const choice of ['keep','exclude']) {
      const report=records.bank({...src,decisions:new Map([[line,choice]])},'auto');
      assert.equal(report.pending,false);
      assert.equal(report.summary[6][1],choice==='keep'?-12000:-500);
      assert.equal(report.rows[line-2][0],choice==='keep'?'Review':'Excluded');
    }
  }
}
for (const [amount,flag] of [['+500','DR'],['+500 DR',''],['+₹500','Debit'],['Rs. +500','D'],['INR +500','Withdrawal']]) {
  const report=records.bank(sheet([['Date','Amount','Dr / Cr'],['01/04/25',amount,flag]],true),'auto');
  assert.equal(report.rows[0][0],'Invalid');
  assert.match(report.rows[0][9],/Conflicting sign/);
}
for (const marker of ['',' ','-','—','–','/', '?','.', '*', '??DR', 'DR/CR','0']) {
  for (const signed of [500,-500]) {
    const src=sheet([['Date','Amount','Dr / Cr'],['01/04/2025',signed,marker]],true);
    const report=records.bank({...src,confirmCredits:true},'auto');
    assert.equal(report.rows[0][0],'Invalid',marker);
    assert.match(report.rows[0][9],/Dr \/ Cr indicator/);
    assert.equal(report.summary[6][1],0);
  }
}
const explicit=records.bank(sheet([['Date','Amount','Dr / Cr'],
  ['01/04/2025','500 DR','-'],['02/04/2025','200 CR','-'],['03/04/2025','200 CR','DR'],
  ['04/04/2025','200 CR','?'],['05/04/2025',-100,'C.R.'],['06/04/2025',100,'D.R.']],true),'auto');
assert.deepEqual(explicit.rows.map(r=>r[0]),['Parsed','Parsed','Invalid','Invalid','Invalid','Parsed']);
assert.equal(explicit.summary[6][1],-400);
const directions = records.bank(sheet([['Date','Amount','Dr/Cr'],
  ['01/04/25',-5,''],['02/04/25',5,''],['03/04/25','10 DR',''],['04/04/25','10 CR','']],true),'auto');
assert.deepEqual(directions.rows.map(r=>r[0]),['Invalid','Invalid','Parsed','Parsed']);
assert.match(directions.rows[0][9],/Missing Dr/);
const unmapped = records.bank(sheet([['Date','Statement text','Credit'],
  ['01/04/2025','Opening balance',12000]],true),'auto');
assert.equal(unmapped.rows[0][0],'Invalid');
assert.match(unmapped.rows[0][9],/Description mapping/);
const unusual = records.bank(sheet([['Date','Description','Debit','Balance'],
  ['31/03/2026','Opening balance',0,1000],['01/04/2025','Rent',100,900],
  ['31/03/9999','Fee',100,800],['01/04/1901','Tax',100,700]],true),'oldest');
assert.match(unusual.rows[1][9],/Check date order/);
assert.match(unusual.rows[2][9],/Future date/);
assert.match(unusual.rows[3][9],/10 years/);
const bank=records.bank(sheet([
  ['Txn Date','Narration','Amount','Dr / Cr','Balance'],
  ['04/05/26','Fee','10','DR','490 Cr'],
  ['03/05/26','Services','500','CR','500 Cr'],
  ['02/05/26','Supplies','210','DR','0'],
  ['01/05/26','Opening deposit','200','CR','200'],
  ['31/02/26','Bad date','1000','CR','300']
],true),'auto');
assert.deepEqual(bank.rows.map(r=>r[0]),['Parsed','Parsed','Review','Review','Invalid']);
assert.match(bank.rows[3][9],/unchecked after invalid row/);
assert.equal(bank.rows[2][8],10);
assert.deepEqual(bank.summary.slice(4,8).map(r=>r[1]),[220,700,480,3]);
const mixed=records.bank(sheet([
  ['Date','Description','Amount'],
  ['01-01-2025','a','(100.50)'],['01-01-2025','b','100 DR'],
  ['01-01-2025','b','100 DR'],['01-01-2025','c','-10 CR']
],true),'auto');
assert.equal(mixed.rows[0][5],100.50);
assert.deepEqual(mixed.rows.map(r=>r[0]),['Parsed','Review','Review','Invalid']);
assert.throws(()=>records.bank(sheet([['Date','Amount','Debit'],['1/4/25',2,3]],true),'auto'));

// Page breaks and missing balances must not erase a discrepancy.
for (const newest of [false,true]) {
  const head=['Date','Narration','Reference','Debit','Credit','Balance','Txn code'];
  const check=(rows,decisions)=>records.statement({
    ...sheet([head,...(newest?rows.slice().reverse():rows)],true),decisions
  },'auto');
  const start=['01/04/2025','Opening balance','','','',12000];
  const rent=['02/04/2025','Rent','R1',500,'',11500];
  const may=['02/05/2025','Rent','R2',500,'',11000];
  const end=['31/03/2026','Closing balance','','','',11000];
  for (const label of ['Total for April','Monthly total','April 2025 total','Total for April 2025','Page total','Subtotal']) {
    const result=check([start,rent,['30/04/25',label,'',500,'',''],may,end]);
    assert.equal(result.invalid,1,label);
    assert.equal(result.debits,100000);
    assert.equal(Object.fromEntries(result.report.summary)['Closing difference (INR)'],0);
  }
  for (const marker of ['Balance c/f to next page','To Balance c/f','Closing balance (in Rs.)']) {
    for (const mapped of [true,false]) {
      const result=check([start,rent,['15/04/25','',mapped?marker:'',11500,'',0,mapped?'':marker],may,end]);
      assert.equal(result.invalid,1);
      assert.equal(result.debits,100000);
      assert.match(result.report.rows.find(r=>r[0]==='Invalid')[9],/Description mapping/);
    }
  }
  for (const code of ['C/D','B/F','FWD','CD','B.D.','C / F']) {
    const result=check([['01/04/25','Cash deposit at branch','','',50000,62000,code],
      ['02/04/25','Rent','R1',500,'',61500,code]]);
    assert.equal(result.credits-result.debits,4950000);
    assert.equal(result.report.exceptions.length,0);
    assert.equal(result.report.pending,false);
  }
  const fee=['05/04/25','Transfer','X1','0.03','',''];
  const refund=['06/04/25','Refund','X2','','0.02',''];
  const settled=check([start,rent,fee,refund,[...may.slice(0,5),'10999.99'],[...end.slice(0,5),'10999.99']]);
  assert.equal(settled.checked,3);
  assert.equal(settled.report.balances.blocked,false);
  assert.equal(settled.report.exceptions.length,0);
  const short=check([start,rent,fee,refund,may,end]);
  assert.equal(short.checked,3);
  assert.equal(short.report.balances.blocked,true);
  assert.equal(Object.fromEntries(short.report.summary)['Closing difference (INR)'],0.01);
  assert.equal(short.report.rows.find(r=>r[4]==='R2')[8],0.01);
  assert.match(short.report.description,/source rows 3–6/);
  const cancel=check([start,[...rent.slice(0,5),11499],may,end]);
  assert.equal(cancel.report.balances.blocked,true);
  assert.equal(Object.fromEntries(cancel.report.summary)['Running balance differences'],2);
  assert.equal(Object.fromEntries(cancel.report.summary)['Closing difference (INR)'],0);
  const ambiguous=[start,rent,['30/04/25','Subtotal for branch A','',500,'',''],may,end];
  assert.equal(check(ambiguous).report.pending,true);
  assert.equal(check(ambiguous,new Map([[4,'keep']])).report.balances.blocked,true);
  const omitted=check(ambiguous,new Map([[4,'exclude']]));
  assert.equal(omitted.report.pending,false);
  assert.equal(omitted.report.balances.blocked,false);
  assert.equal(omitted.checked,3);
  const merchant=check([start,['02/04/25','Total Energies Fuel','R1',500,'',11500],may,end],
    new Map([[newest?4:3,'keep']]));
  assert.equal(merchant.report.pending,false);
  assert.equal(merchant.debits,100000);
  assert.equal(merchant.report.balances.blocked,false);
}
const zeroDr=records.bank(sheet([['Date','Description','Debit','Balance'],
  ['01/04/25','Opening balance','',500],['02/04/25','Final payment',500,'0 DR']],true),'auto');
assert.equal(zeroDr.rows[1][7],0);
assert.equal(zeroDr.rows[1][8],0);

// A balanced page break can still inflate both sides of the statement.
for (const newest of [false,true]) {
  const header=['Date','Narration','Reference','Debit','Credit','Balance','Statement text'];
  const start=['01/04/25','Opening balance','','','',12000];
  const rent=['02/04/25','Rent','P-1',500,'',11500];
  const internet=['16/04/25','Internet','P-2',1000,'',10500];
  const close=['31/03/26','Closing balance','','','',10500];
  const parse=(rows,decisions)=>records.statement({
    ...sheet([header,...(newest?rows.slice().reverse():rows)],true),decisions
  },newest?'newest':'oldest');
  for (const [a,b] of [['Balance carried to next page','Balance brought from previous page'],
    ['Balance c/f to page 2','Balance b/f from page 1'],['Carried','Brought'],
    ['Carried to next page','Brought from previous page'],['Bal. C/F to pg. 12','Bal. B/F from pg. 11'],
    ['Balance C/F to next sheet','Balance B/F from previous sheet'],['Balance C/F to P. 2','Balance B/F from P. 1'],
    ['Balance as on 15-Apr-2025 c/f','Balance as on 15-Apr-2025 b/f'],
    ['Balance on 15/04/2025 carried over','Balance on 15/04/2025 brought over'],
    ['Balance carry forward to next page','Balance brought forward from previous page'],
    ['Closing balance carried to next page','Opening balance brought from previous page'],
    ['Balance c/f (Page 2)','Balance b/f (Page 1)'],['Balance c/f - page 2','Balance b/f - page 1'],
    ['Closing balance c/f (continued on folio 9)','Opening balance b/f (see folio 8)'],
    ['15/04/2025 Closing balance','15/04/2025 Opening balance'],
    ['31/03/2025 Closing','01/04/2025 Opening'],['31-Mar-25 Closing','01-Apr-25 Opening'],
    ['31/03/2025 - Closing','01/04/2025 - Opening'],['31/03/2025: Closing','01/04/2025: Opening'],
    ['(31/03/2025) - Closing','(01/04/2025) - Opening'],
    ['[31/03/2025] - Closing','[01/04/2025] - Opening'],
    ['[ 31-Mar-25 ]:Closing','( 01-Apr-25 ) — Opening'],
    ['(2025-03-31)Closing','[2025-04-01]Opening'],
    ['As on [31.03.2025] Closing','As on (01.04.2025) Opening'],
    ['As on: 31.03.2025 Closing','Dated: [01.04.2025] Opening'],
    ['(Mar 31, 2025) - C/D','[Apr 01, 2025]: B/D'],
    ['2025-03-31:Closing','2025-04-01-Opening'],['31-Mar-25 – Closing','01-Apr-25 — Opening'],
    ['Mar 31, 2025 | Closing','Apr 01, 2025 | Opening'],
    ['31/03/2025 - C/D','01/04/2025: B/D'],['31-Mar-25:C.F.','01-Apr-25-B.F.'],
    ['P. 1 Closing balance','P. 2 Opening balance'],
    ['Balance c/f - Co-op Bank','Balance b/f - Co-op Bank'],
    ['Balance c/f to P. 2','Balance forward from P. 1'],
    ['C/F','B/F'],['C.F.','B.F.'],['C / Fwd','B / Fwd'],['C/F (contd.)','B/F (contd.)'],
    ['As on 15-Apr-2025 C/F','As on 15-Apr-2025 B/F'],['15-Apr-2025 C.F.','15-Apr-2025 B.F.'],
    ['15/04/2025 C/F','15/04/2025 B/F'],['As on 15/04/2025 C/D','As on 15/04/2025 B/D'],
    ['As on 15-Apr-2025 C/O','As on 15-Apr-2025 B/O']]) {
    for (const [column,narration] of [[1,''],[2,''],[6,''],[6,'Page transfer'],[2,'Page transfer']]) {
      const out=['15/04/25',narration,'',11500,'',0,''], incoming=['15/04/25',narration,'','',11500,11500,''];
      out[column]=a;
      incoming[column]=b;
      const rows=[start,rent,out,incoming,internet,close];
      const report=parse(rows).report;
      assert.equal(report.pending,true,a);
      assert.equal(report.decisions.length,1);
      assert.equal(report.decisions[0].pair.second,5);
      const fixed=parse(rows,new Map([[4,'exclude']]));
      assert.equal(fixed.report.pending,false);
      assert.deepEqual([fixed.debits,fixed.credits,fixed.invalid,fixed.checked],[150000,0,0,3]);
      assert.equal(fixed.report.rows.filter(r=>r[0]==='Excluded').length,2);
      assert.equal(fixed.report.balances.unchecked,0);
      assert.equal(fixed.report.balances.blocked,false);
      const kept=parse(rows,new Map([[4,'keep']]));
      assert.deepEqual([kept.debits,kept.credits,kept.invalid,kept.report.pending],[1300000,1150000,0,false]);
      const withoutBalances=parse(rows.slice(1,-1).map(r=>r.map((v,i)=>i===5?'':v)));
      assert.equal(withoutBalances.report.decisions[0].pair.second,4);
      assert.equal(withoutBalances.report.pending,true);
    }
  }
  const real=parse([start,rent,['15/04/25','Deposit paid','P-3',11500,'',0],
    ['15/04/25','Deposit refunded','R-3','',11500,11500],internet,close]);
  assert.deepEqual([real.debits,real.credits,real.invalid,real.report.pending],[1300000,1150000,0,false]);
  const out=['15/04/25','Balance c/f','',11500,'',''];
  const inc=['15/04/25','Balance b/f','','',11500,''];
  const refund=['15/04/25','Refund from B.D. Traders','R-1','',11500,''];
  for (const middle of [[out,refund],[out,refund,inc]]) {
    const rows=[rent,...middle,internet];
    const {decisions}=parse(rows).report;
    assert.equal(decisions.length,middle.length);
    assert.ok(decisions.every(d=>!d.pair));
    const chosen=new Map(decisions.map(d=>[d.line,d.description.includes('Traders')?'keep':'exclude']));
    const result=parse(rows,chosen);
    assert.deepEqual([result.invalid,result.report.pending,result.credits-result.debits],[0,false,1000000]);
  }
  const joint=[rent,out,inc,internet];
  for (const first of ['','keep','exclude']) for (const second of ['','keep','exclude']) {
    const split={[newest?4:3]:first,[newest?3:4]:second};
    const result=parse(joint,new Map([[3,split]]));
    assert.equal(result.report.pending,!first || !second);
    assert.deepEqual([result.debits,result.credits,result.invalid],
      [first==='exclude'?150000:1300000,second==='exclude'?0:1150000,0]);
  }
  for (const [payment,receipt] of [
    ['Payment to C.D. Enterprises','Refund from B.D. Traders'],['C.O.D. Courier Charges','B.O.B. Loan EMI'],
    ['C.F.O. Travel Reimbursement','U.C.O. Bank Transfer'],['Rent c/o Mr. Sharma','B.O.I. Service Charges'],
    ['Cash deposit C/D 101','Bank draft B/D 450'],['Closing fee','Opening ceremony'],
    ['31/03/2025 Closing fee','01/04/2025 Opening ceremony'],
    ['31/03/2025 - Closing fee','01/04/2025: Opening ceremony'],
    ['[31/03/2025] - Closing fee','(01/04/2025) - Opening ceremony'],
    ['(31/02/2025) - Closing','[31/04/2025] - Opening'],
    ['[101] - Closing','(102) - Opening'],
    ['[31/03/2025) - Closing','(01/04/2025] - Opening'],
    ['INV (31/03/2025) - Closing','Ref [01/04/2025] - Opening'],
    ['31/02/2025 - Closing','31/04/2025: Opening'],['Reference 101 - Closing','Ref 102: Opening']
  ]) {
    const result=parse([rent,['15/04/25',payment,'',11500,'',''],['15/04/25',receipt,'','',11500,''],internet]);
    assert.deepEqual([result.report.decisions.length,result.invalid,result.debits,result.credits],[0,0,1300000,1150000],payment);
  }
  for (const interruption of [header,['15/04/25','Page 1 total','',12000,'','']]) {
    const rows=[start,rent,['15/04/25','Page transfer','C/F',11500,'',0],interruption,
      ['15/04/25','Page transfer','B/F','',11500,11500],internet,close];
    const result=parse(rows);
    assert.equal(result.report.decisions.length,2);
    assert.ok(result.report.decisions.every(d=>!d.pair));
    const fixed=parse(rows,new Map([[4,'exclude'],[6,'exclude']]));
    assert.deepEqual([fixed.report.pending,fixed.invalid,fixed.debits,fixed.credits],[false,1,150000,0]);
  }
  for (const [out,inc] of [['CF','BF'],['C/D','B/D'],['CD','BD']]) {
    const ordinary=parse([start,rent,['15/04/25','Balance payment to ABC Co.','P-3',11500,'',0,out],
      ['15/04/25','Refund from ABC Co-op','R-3','',11500,11500,inc],internet,close]);
    assert.equal(ordinary.report.pending,false,out);
    assert.deepEqual([ordinary.debits,ordinary.credits,ordinary.invalid],[1300000,1150000,0]);
  }
  for (const ref of ['NEFT','C/F']) {
    const separate=parse([rent,['15/04/25','Page transfer','C/F',11500,'',''],
      ['15/04/25','Page transfer',ref,'',11500,''],internet]);
    assert.equal(separate.report.decisions.length,2);
    assert.ok(separate.report.decisions.every(d=>!d.pair));
  }
  for (const marker of ['15/04/2025 Closing balance','P. 1 Closing balance','Balance c/f - Co-op Bank','Balance C/F']) {
    const rows=[rent,['15/04/25',marker,'',11500,'',''],['15/04/25','Unlabelled','R-3','',11500,''],internet];
    const asked=parse(rows);
    assert.equal(asked.report.decisions.length,2,marker);
    assert.ok(asked.report.decisions.every(d=>!d.pair && d.reason.includes('opposite amount')));
    for (const line of [3,4]) {
      assert.equal(parse(rows,new Map([[line,'exclude']])).report.pending,true);
    }
    for (const first of ['keep','exclude']) for (const second of ['keep','exclude']) {
      const result=parse(rows,new Map([[newest?4:3,first],[newest?3:4,second]]));
      assert.equal(result.report.pending,false);
      assert.deepEqual([result.debits,result.credits,result.invalid],
        [first==='keep'?1300000:150000,second==='keep'?1150000:0,0]);
    }
  }
  const chain=parse([rent,['15/04/25','Balance C/F','',11500,'',''],
    ['15/04/25','Balance B/F','','',11500,''],['15/04/25','Balance C/F','',11500,'',''],internet]);
  assert.equal(chain.report.decisions.length,3);
  assert.ok(chain.report.decisions.every(d=>!d.pair));
  const bad=parse([rent,['bad','Balance C/F','',11500,'',''],['15/04/25','Balance B/F','','',11500,''],internet]);
  assert.equal(bad.invalid,2);
  assert.equal(bad.report.decisions.length,0);
  const lone=parse([rent,['15/04/25','P. 1 Closing balance','',11500,'',''],internet]);
  assert.equal(lone.report.pending,true);
  assert.equal(lone.report.decisions.length,1);
  const anchors=parse([['01/04/25','01/04/25 Opening balance','','','',12000],rent,internet,
    ['30/04/25','P. 3 Closing balance','','','',10500]]);
  assert.equal(anchors.invalid,0);
  const wrapped=parse([['01/04/25','[01/04/25] - Opening','','','',12000],rent,internet,
    ['30/04/25','(30/04/25): Closing','','','',10500]]);
  assert.equal(wrapped.invalid,0);
  assert.equal(wrapped.report.decisions.length,0);
  assert.equal(Object.fromEntries(wrapped.report.summary)['Closing difference (INR)'],0);
  const dated=parse([['01/04/25','01-Apr-2025 Opening balance (INR)','','','',12000],rent,internet,
    ['30/04/25','30/04/25 Closing balance C/F','','','',10500]]);
  assert.equal(dated.invalid,0);
  assert.equal(Object.fromEntries(dated.report.summary)['Closing difference (INR)'],0);
  assert.equal(Object.fromEntries(anchors.report.summary)['Closing difference (INR)'],0);
  for (const marker of ['Page 1 total','Pg. 2 total','Q1 Total','Q4 subtotal','Quarter 3 Total',
    'Total for page 11','Period summary','Quarterly summary','Q2 FY 2025-26 total',
    'Q1 FY25 total','Quarter 1 FY 26 total','Q1 25 total','FY 2025-26 total','FY26 total',
    'Week 1 total','H1 total','Half-yearly total','Sheet 1 total','Total for week 18']) {
    const result=parse([rent,['15/04/25',marker,'',500,'',''],internet].map(r=>r.slice(0,5)));
    assert.equal(result.invalid,1,marker);
    assert.equal(result.debits,150000);
    assert.equal(result.report.balances.unchecked,2);
  }
  for (const label of ['Department 7 total','North branch totals (revised)','Total Energies Fuel','Depot subtotal']) {
    const rows=[rent,['15/04/25',label,'',500,'',''],internet];
    assert.equal(parse(rows).report.pending,true,label);
    assert.equal(parse(rows,new Map([[3,'exclude']])).debits,150000);
    assert.equal(parse(rows,new Map([[3,'keep']])).debits,200000);
  }
  for (const column of [2,6]) {
    const summary=['15/04/25','Page transfer','',500,'','',''];
    summary[column]='Q1 FY26 total';
    const exact=parse([rent,summary,internet]);
    assert.equal(exact.invalid,1);
    assert.equal(exact.debits,150000);
    summary[column]='Depot total';
    assert.equal(parse([rent,summary,internet]).report.pending,true);
  }
  const unequal=parse([rent,['15/04/25','Balance C/F to next sheet','',100,'',11400],
    ['15/04/25','Balance B/F from previous sheet','','',90,11490],internet]);
  assert.equal(unequal.report.decisions.length,2);
  assert.ok(unequal.report.decisions.every(d=>!d.pair));
  assert.equal(parse([rent,['15/04/25','Page transfer','Total',500,'',''],internet]).report.pending,true);
  const tail=['19/04/25','Phone','P-3',100,'',''];
  const partial=parse([rent,internet,tail]);
  assert.equal(partial.report.balances.unchecked,2);
  assert.equal(partial.report.balances.blocked,false);
  assert.equal(partial.debits,160000);
  for (const [ref,expected] of [['P-1','Not checked'],['P-2','Compared'],['P-3','Not checked']])
    assert.equal(partial.report.rows.find(r=>r[4]===ref)[10],expected);
  const across=parse([start,rent,tail,['20/04/25','Phone 2','P-4',100,'',''],['21/04/25','Final','P-5',300,'',11000]]);
  assert.equal(across.report.balances.unchecked,0);
  assert.equal(across.checked,2);
  assert.equal(across.report.balances.blocked,false);
  const invalid=parse([internet,['bad','Bad date','',20,'',10480],rent]);
  assert.match(invalid.report.rows.find(r=>r[4]==='P-1')[9],/Check date order.*unchecked after invalid/);
  assert.equal(invalid.report.balances.unchecked,2);
  const interrupted=parse([start,rent,tail,['bad','Undated','',20,'',11380]]);
  const interruptedRow=interrupted.report.rows.find(r=>r[4]==='P-3');
  assert.equal(interruptedRow[10],'Not checked');
  assert.match(interruptedRow[9],/invalid row interrupted/);
  for (const mode of ['Forward','Opening','Closing','Balance','Total']) {
    const forex=parse([['01/04/25','Forex settlement','FX','','50000',62000,mode],['02/04/25','Rent','R',500,'',61500]]);
    assert.equal(forex.credits-forex.debits,4950000);
    assert.equal(forex.invalid,0);
    assert.equal(forex.report.pending,false);
    const ambiguous=[['01/04/25','','FX-1','','50000',62000,mode],['02/04/25','Rent','R',500,'',61500]];
    const review=parse(ambiguous);
    assert.equal(review.report.pending,true);
    assert.match(review.report.decisions[0].description,/FX-1/);
    const kept=parse(ambiguous,new Map([[newest?3:2,'keep']]));
    assert.equal(kept.report.pending,false);
    assert.equal(kept.credits-kept.debits,4950000);
    assert.equal(kept.invalid,0);
  }
}

const h = ['GSTIN of supplier','Invoice number','Invoice date','Taxable value (₹)','Integrated Tax','Central Tax','State/UT Tax','Cess'];
const invoice = (id,base,tax) => ['33ABCDE1234F1Z5',id,'05/04/2026',base,tax,0,0,0];
const compare = (a,b,tol=0,rollup=false)=>records.reconcile(sheet([h,...a],false,rollup),sheet([h,...b]),tol,'GSTR-2B');
const line=invoice('A-01',100,18);
for (const label of ['GSTR-1','GSTR-2A','GSTR-2B']) {
  for (const rollup of [true,false]) {
    const good=sheet([h,line],false,rollup);
    const incomplete=sheet([h,line,invoice(' a-01 ','invalid',6)],false,rollup);
    for (const [a,b] of [[good,incomplete],[incomplete,good]]) {
      const report=records.reconcile(a,b,0,label);
      assert.deepEqual(report.rows.map(r=>r[0]),['Incomplete','Invalid']);
      assert.equal(report.exceptions.length,2);
      assert.equal(report.rows[0][6],null);
    }
  }
}
const same=invoice(' a-01 ',100,18);
same[0]=same[0].toLowerCase();
assert.equal(compare([line],[same]).rows[0][0],'Matched');
assert.equal(compare([line],[invoice('A-01',100.01,18)],'0.01').rows[0][0],'Within tolerance');
assert.equal(compare([line],[invoice('A-01',100.02,18)],'0.01').rows[0][0],'Mismatch');
assert.equal(compare([line],[invoice('A-01',100.00,18)]).exceptions.length,0);
assert.equal(compare([line],[invoice('A-01',100,0).slice(0,5).concat(9,9,0)]).rows[0][0],'Mismatch');
assert.deepEqual(compare([line],[invoice('A01',100,18)]).rows.map(r=>r[0]),['Books only','Return only']);
assert.equal(compare([line,line],[same],0,true).rows[0][0],'Duplicate');
const part=invoice('A-01',50,6);
assert.equal(compare([line,part],[invoice('A-01',150,24)]).rows[0][0],'Duplicate');
const combined=compare([line,part],[invoice('A-01',150,24)],0,true);
assert.equal(combined.rows[0][0],'Matched');
assert.equal(combined.rows[0][12],'2, 3');
assert.deepEqual(combined.details['Monthly totals'][1],['2026-04',2,1,150,150,0,24,24]);
const noTax=records.reconcile(sheet([h.slice(0,4),line.slice(0,4)]),sheet([h,line]),0,'GSTR-1');
const rateOnly = sheet([[...h.slice(0,4),'Rate','Cess Amount'],[...line.slice(0,4),18,0]]);
assert.equal(records.reconcile(rateOnly,rateOnly,0,'GSTR-1').rows[0][0],'Partial check');
assert.equal(noTax.rows[0][0],'Partial check');
assert.equal(noTax.summary.find(row=>row[0]==='Tax on all valid rows')[1],null);
const bad=invoice('X',0,0);
bad[0]='';
assert.equal(compare([bad],[line]).rows.at(-1)[0],'Invalid');
assert.deepEqual(compare([line,bad],[line]).rows.map(r=>r[0]),['Matched','Invalid']);
for (const [gstin,number] of [['',' a-01 '],['33ABCDE1234F1Z','A-01'],[line[0],'']]) {
  const invalid = [gstin,number,...line.slice(2)];
  for (const result of [compare([line,invalid],[line]),compare([line],[line,invalid],0,true)]) {
    assert.deepEqual(result.rows.map(r=>r[0]),['Check key','Invalid']);
    assert.equal(result.rows[0][6],null);
    assert.equal(result.metrics[0][1],0);
  }
}
const march=invoice('old',100,18);
march[2]='31/03/2026';
assert.match(compare([march,line],[line]).description,/multiple financial years/);
const cess=sheet([[...h,'Total tax'],[...line.slice(0,-1),2,18]]);
assert.equal(records.reconcile(cess,cess,0,'GSTR-1').rows[0][0],'Invalid');
const exclusive={...cess,excludeCess:true};
const tax=records.reconcile(exclusive,exclusive,0,'GSTR-1');
assert.equal(tax.rows[0][0],'Matched');
assert.equal(tax.rows[0][7],20);
const totalHeaders=[...h.slice(0,4),'Total tax','Cess'];
const totalLine=(base,tax,cess)=>[...line.slice(0,3),base,tax,cess];
const splitCess=sheet([totalHeaders,totalLine(100,20,2),totalLine(50,9,'')],false,true);
const fullCess=sheet([totalHeaders,totalLine(150,29,2)]);
assert.equal(records.reconcile(splitCess,fullCess,0,'GSTR-1').rows[0][0],'Matched');
// A zero cess on one side and no cess column on the other is not a difference.
const noCess=sheet([h.slice(0,-1),line.slice(0,-1)]);
const cessLine=cess=>sheet([h,[...line.slice(0,-1),cess]]);
assert.equal(records.reconcile(cessLine(0),noCess,0,'GSTR-1').rows[0][0],'Matched');
assert.notEqual(records.reconcile(cessLine(5),noCess,0,'GSTR-1').rows[0][0],'Matched');
assert.throws(()=>compare([line],[same],-1));
// A purchase register can list both the internal voucher and the supplier's invoice.
assert.deepEqual(records.guess(['Date','Voucher No.','Supplier Invoice No.','Supplier Invoice Date','GSTIN/UIN','Taxable Value'],false,true),
  {gstin:4,invoice:2,date:3,taxable:5});
const both=['GSTIN','Invoice No','Invoice Date','Supplier Invoice No.','Supplier Invoice Date','Taxable Value'];
assert.deepEqual(records.guess(both,false,true),{gstin:0,invoice:3,date:4,taxable:5});
assert.deepEqual(records.guess(both,false),{gstin:0,invoice:1,date:2,taxable:5});
for (const name of ['Supplier Bill No.','Supplier Inv No','Vendor Invoice No','Party Bill Number'])
  assert.equal(records.guess(['GSTIN','Voucher No.','Date',name,'Taxable Value'],false,true).invoice,3,name);
assert.equal(records.guess(['Txn Date','Ref No./Cheque No.','Debit'],true).reference,1);
assert.equal(records.guess(['Date','Cheque Number','Debit'],true).reference,1);
{
  const head=['Date','Narration','Debit','Credit','Balance'];
  const body=[['01/04/2026','Rent',100,'',900],['02/04/2026','Sale','',50,950]];
  const run=rows=>records.statement(sheet([head,...rows],true));
  const footer=run([['*****','*****','','',''],...body,['****','****','','',''],['This is a computer generated statement','','','','']]);
  assert.equal(footer.invalid,0);
  assert.equal(footer.debits,10000);
  assert.match(footer.report.description,/3 undated text lines without amounts ignored/);
  assert.ok(footer.warnings.includes('3 undated text lines without amounts ignored.'));
  assert.equal(run([['****','****','****','****','****'],...body]).invalid,0);
  const extra=records.statement({...sheet([[...head,'Other'],...body,['31/02/2026','Fee','','','','125.00']],true)});
  assert.equal(extra.invalid,1);
  // However the amount is written, an unmapped one keeps the row for review.
  for (const amount of ['1,500','1250.5','INR 1,500.00','Rs. 1,250.5','1,00,000 Dr'])
    assert.equal(records.statement({...sheet([[...head,'Other'],...body,['','Fee','','','',amount]],true)}).invalid,1,amount);
  // An undated amount, balance or text between transactions still needs review.
  for (const row of [['','Late charge',5,'',''],['','Unknown','','',945],['31/02/2026','Fee',5,'','']]) assert.equal(run([...body,row]).invalid,1);
  assert.equal(run([body[0],['','Continued narration','','',''],body[1]]).invalid,1);
}
console.log('Bank movement, date, tax split, duplicate, tolerance and period checks passed.');
