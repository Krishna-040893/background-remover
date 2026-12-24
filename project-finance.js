'use strict';

const ProjectFinance = (() => {
  const {amount,positive,rate,portion,whole,check,inr} =
    typeof module === 'undefined' ? Calculations : require('./calculations.js');
  function rupees(paise) {
    check(Number.isSafeInteger(paise) && Math.abs(paise) < 1e15,
      'Reduce the amounts or duration to keep workbook totals within 15 digits including paise.');
    return paise/100;
  }
  const moneyRows = rows => rows.map(([label,n])=>[label+' (INR)',rupees(n)]);
  const display = rows => rows.map(([label,n])=>[label,inr(n)]);
  const pct = n => (n>0?'+':'')+n+'%';

  function idc(d) {
    const months = whole(d.months,'construction months',1,120);
    const apr = rate(d.apr,100,'an annual interest rate');
    const opening = amount(d.opening,'opening principal');
    check(['cash','roll'].includes(d.payment),'Select how interest is paid.');
    check(['start','end'].includes(d.timing),'Select when draws occur.');
    check(Array.isArray(d.draws) && d.draws.length>=1 && d.draws.length<=24,'Enter one to 24 draw rows.');
    const draws = Array(months).fill(0);
    const inputs = [['Draw','Construction month','Disbursed (INR)']];
    d.draws.forEach((row,i)=>{
      const m = whole(row.month,'the month for draw '+(i+1),1,months);
      const draw = amount(row.draw,'the amount for draw '+(i+1));
      draws[m-1] += draw;
      inputs.push(['Draw '+(i+1),m,rupees(draw)]);
    });
    const total = draws.reduce((a,b)=>a+b,0);
    check(opening+total>0,'Enter an opening principal or a positive draw.');
    const roll = d.payment==='roll', start = d.timing==='start';
    let debt = opening, interest = 0, simple = 0, principal = opening;
    const schedule = [['Month','Opening (INR)','Draw (INR)','Interest base (INR)','Interest (INR)',
      'Paid in cash (INR)','Added to debt (INR)','Closing (INR)']];
    const monthly = base => portion(base,apr,1200000);
    draws.forEach((draw,i)=>{
      const base = debt+(start?draw:0);
      const charge = monthly(base);
      simple += monthly(principal+(start?draw:0));
      interest += charge;
      principal += draw;
      const close = debt+draw+(roll?charge:0);
      schedule.push([i+1,...[debt,draw,base,charge,roll?0:charge,roll?charge:0,close].map(rupees)]);
      debt = close;
    });
    const figures = [['Opening principal',opening],['New draws',total],['Interest paid in cash',roll?0:interest],
      ['Interest added to debt',roll?interest:0],['Closing loan balance',debt],
      ['Extra interest vs paying monthly',interest-simple]];
    const note = (roll?'Each month’s interest increases the following month’s opening balance.':
      'Monthly interest is paid separately and leaves principal unchanged.')+
      ' The estimate uses equal months and assumes no principal repayments.';
    return {label:'Interest during construction',value:inr(interest),rows:display(figures),note,
      barTitle:'Principal and interest over the build',bars:[['Principal',principal],['Interest',interest]],
      formats:{Months:'0',Month:'0','Construction month':'0'},
      sheets:{Summary:[['Construction loan','Value'],['Months',months],['Nominal annual rate',apr/1000+'%'],
        ['Draw timing',start?'Start of month':'End of month'],['Interest treatment',roll?'Added to debt':'Paid monthly'],
        ['Total interest (INR)',rupees(interest)],...moneyRows(figures),['Method',note],
        ['Rounding','Annual rate divided by 12. Round interest to paise each month, with ties up.']],
        'Monthly schedule':schedule,Draws:inputs}};
  }

  // All annual receipts and costs recur at year end. Use an exact rational
  // annuity factor, including at zero discount, and round NPV just once.
  function presentValue(years,discount) {
    const scale = 100000n, factor = scale+BigInt(discount);
    const denominator = factor**BigInt(years), end = scale**BigInt(years);
    const annuity = discount ? (denominator-end)*scale/BigInt(discount) : BigInt(years)*denominator;
    return (initial,annual,terminal) => {
      const n = BigInt(annual)*annuity+BigInt(terminal)*end-BigInt(initial)*denominator;
      const absolute = ((n<0n?-n:n)+denominator/2n)/denominator;
      return Number(n<0n?-absolute:absolute);
    };
  }
  function sensitivity(d) {
    const initial = positive(d.initial,'the initial investment');
    const sales = positive(d.sales,'annual cash receipts');
    const cost = amount(d.cost,'annual operating costs');
    const terminal = amount(d.terminal,'the final extra cash flow',true);
    const years = whole(d.years,'project life in years',1,50);
    const discount = rate(d.discount,100,'a discount rate');
    const step = whole(d.step,'the change per step in percent',1,50);
    const selected = whole(d.scenario??12,'the scenario',0,24);
    const npv = presentValue(years,discount);
    const axis = [-2,-1,0,1,2].map(i=>i*step);
    const grid = [['Receipts ↓ / Costs →',...axis.map(pct)]];
    const cases = [];
    for (const change of axis) {
      const income = portion(sales,100+change,100);
      const row = [pct(change)];
      for (const shift of axis) {
        const expenses = portion(cost,100+shift,100);
        const value = npv(initial,income-expenses,terminal);
        row.push(rupees(value));
        cases.push({change,shift,income,expenses,value});
      }
      grid.push(row);
    }
    const pick = cases[selected], base = cases[12].value;
    const annual = pick.income-pick.expenses;
    const scenario = 'Receipts '+pct(pick.change)+' · Costs '+pct(pick.shift);
    const figures = [['Base NPV',base],['Change from base',pick.value-base],['Selected annual net cash flow',annual],
      ['Lowest NPV',cases[4].value],['Highest NPV',cases[20].value]];
    const below = cases.filter(c=>c.value<0).length;
    const flows = [['Year','Investment (INR)','Receipts (INR)','Costs (INR)','Extra cash flow (INR)','Net cash flow (INR)'],
      [0,-rupees(initial),0,0,0,-rupees(initial)]];
    for (let y=1;y<=years;y++) {
      const last = y===years?terminal:0;
      flows.push([y,0,rupees(pick.income),rupees(pick.expenses),rupees(last),rupees(annual+last)]);
    }
    const note = 'Select a cell in the NPV grid to inspect that scenario. The 25 cases are equally spaced tests, not probabilities.';
    return {label:'NPV · '+scenario,value:inr(pick.value),note,mismatch:pick.value<0,
      rows:[...display(figures),['Negative NPV cases',below+' of 25']],
      formats:{Year:'0'},
      sheets:{Summary:[['Project sensitivity','Value'],['Selected scenario',scenario],['Selected NPV (INR)',rupees(pick.value)],
        ...moneyRows(figures),['Negative NPV cases',String(below)+' of 25'],['Project life',years+(years===1?' year':' years')],
        ['Annual discount rate',discount/1000+'%'],['Step',step+'%'],
        ...moneyRows([['Initial investment',initial],['Base annual receipts',sales],['Base annual costs',cost],['Final extra cash flow',terminal]]),
        ['Timing','Investment at year zero. Constant year-end flows plus the final extra amount once.'],
        ['Method','Round each adjusted receipt and cost to paise, then discount. Round final NPV to paise.'],
        ['Scope','The grid shows scenarios in INR. Case counts do not estimate likelihood.']],
        'NPV grid (INR)':grid,'Selected cash flows':flows}};
  }

  const factors = ['Market demand','Technical feasibility','Execution capacity','Financial resilience','Approvals and risks'];
  const cleanEvidence = value => String(value??'').replace(/[\u0000-\u001f\u007f\ufffe\uffff]/g,' ');
  function viability(d) {
    const target = whole(d.target,'the score target',0,100);
    const floor = whole(d.floor,'the minimum rating',0,5);
    let total = 0, points = 0;
    const weak = [];
    const scorecard = [['Criterion','Weight (%)','Rating out of 5','Points','Minimum check']];
    const evidence = [['Criterion','Evidence or action to review']];
    factors.forEach((name,i)=>{
      const weight = whole(d['weight'+i],'the weight for '+name,1,100);
      const rawRating = String(d['rating'+i]??'');
      check(/^[0-5]$/.test(rawRating),'Select a rating for '+name+'.');
      const rating = Number(rawRating);
      const note = cleanEvidence(d['note'+i]);
      check(note.length<=180,'Limit the note for '+name+' to 180 characters.');
      total += weight;
      points += weight*rating;
      if (rating<floor) weak.push(name);
      scorecard.push([name,weight,rating,weight*rating/5,rating<floor?'Below minimum':'Meets minimum']);
      evidence.push([name,note.trim()?note:'No note entered']);
    });
    check(total===100,'Weights total '+total+'%. Adjust them to add up to 100%.');
    const score = points/5, short = points<target*5;
    const status = short?'Below score target':'Score target met';
    const overall = status+' · '+(weak.length ?
      weak.length+(weak.length===1?' area':' areas')+' below minimum' : 'All minimum ratings met');
    const note = (weak.length?'Below your minimum rating of '+floor+' · '+weak.join(', ')+'. ':
      'All ratings meet your minimum. ')+'Review the evidence behind each rating before drawing conclusions.';
    return {label:'Weighted project score',value:score.toFixed(1)+' / 100',mismatch:short||weak.length>0,note,
      rows:[['Overall review',overall],['Your target',target+' / 100'],['Minimum rating',floor+' / 5'],
        ['Below minimum',weak.length+' of 5']],
      formats:{'Weight (%)':'0"%"','Rating out of 5':'0',Points:'0.0',
        'Weighted score out of 100':'0.0',Target:'0','Minimum rating':'0'},
      sheets:{Summary:[['Project viability review','Value'],['Weighted score out of 100',score],['Target',target],
        ['Overall review',overall],['Score check',status],['Minimum rating',floor],['Criteria below minimum',weak.join(', ')||'None'],
        ['Review',note],['Method','Points equal weight in percent times rating divided by five. Weights total 100%.'],
        ['Scope','User-defined screening only. Separate evidence and lender review are required.']],
        Scorecard:scorecard,'Review notes':evidence}};
  }
  return {idc,sensitivity,viability,cleanEvidence};
})();
if (typeof module !== 'undefined') module.exports = ProjectFinance;
