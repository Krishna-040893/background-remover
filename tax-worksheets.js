'use strict';

const TaxWorksheets = (() => {
  const {amount, check, inr, positive} = typeof module==='undefined' ? Calculations : require('./calculations.js');
  // Examples go directly to the report. They never populate working inputs.
  function example(kind) {
    if (kind==='salaryTds') return salaryTds({regime:'new',runs:12,gross:1500000,withheld:0,newRelief:0,oldRelief:150000});
    if (kind==='gstRefund') return gstRefund({route:'export',supply:600000,total:1000000,credit:150000,closing:100000,current:85000});
    const values = {books:5000000,draft:4950000,plus:60000,minus:10000};
    const local = [70000,70000,70000,70000,0,90000,20000,70000];
    const entries = [[120000,120000,125000,118000,5000,160000,40000,120000],local,local,Array(8).fill(0)];
    entries.forEach((row,i) => {
      ['itc','six','a','b','c','due','cash','used'].forEach((key,j) => values[key+i]=row[j]);
    });
    return annualReturn(values);
  }
  const rs = paise => paise / 100;
  const nearestTen = paise => Math.floor((paise + 500) / 1000) * 1000;

  function salaryTds(d) {
    check(['new','old'].includes(d.regime),'Choose a payroll regime.');
    const gross = positive(d.gross,'annual salary');
    check(gross <= 500000000,'Use this estimate for gross salary up to ₹50 lakh.');
    const withheld = amount(d.withheld,'salary TDS already deducted');
    check(withheld <= gross,'TDS already deducted cannot exceed salary.');
    check(/^(?:[1-9]|1[012])$/.test(String(d.runs)),'Choose 1 to 12 remaining pay runs.');
    const runs = Number(d.runs);
    const detail = [['Regime','Band start (INR)','Band end (INR)','Rate','Taxed (INR)','Tax (INR)']];
    function calculate(modern) {
      const name = modern ? 'New' : 'Old';
      const deductions = amount(modern ? d.newRelief : d.oldRelief, name.toLowerCase()+' regime reductions');
      check(deductions <= gross,name+' regime reductions cannot exceed gross salary.');
      const standard = Math.min(gross,modern ? 7500000 : 5000000);
      const income = nearestTen(Math.max(0,gross-standard-deductions));
      const limits = modern ? [4,8,12,16,20,24,50] : [2.5,5,10,50];
      const rates = modern ? [0,5,10,15,20,25,30] : [0,5,20,30];
      let start = 0, tax = 0;
      for (const [i,limit] of limits.entries()) {
        const end = limit*10000000;
        const portion = Math.max(0,Math.min(income,end)-start);
        const charge = portion*rates[i]/100;
        detail.push([name,rs(start),rs(end),rates[i]+'%',rs(portion),rs(charge)]);
        tax += charge;
        start = end;
      }
      const rebate = income <= (modern ? 120000000 : 50000000) ? tax : 0;
      const marginal = modern && income>120000000 ? Math.max(0,tax-(income-120000000)) : 0;
      const cess = (tax-rebate-marginal)*4/100;
      const annual = nearestTen(tax-rebate-marginal+cess);
      return {name,standard,deductions,income,tax,rebate,marginal,cess,annual};
    }
    const fresh = calculate(true), old = calculate(false);
    const [chosen,other] = d.regime==='new' ? [fresh,old] : [old,fresh];
    const left = Math.max(0,chosen.annual-withheld);
    const extra = Math.max(0,withheld-chosen.annual);
    // Whole rupees on earlier runs. Keep any paise from prior withholding on the final run.
    const each = Math.floor(left/(100*runs))*100;
    const last = left-each*(runs-1);
    const next = runs===1 ? last : each;
    let note = 'Recalculate if salary or deductions change.';
    if (extra) note = 'Already deducted '+inr(extra)+' above this estimate. Ask payroll to review the excess.';
    else if (!left) note = 'No further deduction is estimated for these figures.';
    else if (!next) note = 'The balance is less than ₹1 per run. The full '+inr(last)+' falls in the final run.';
    else if (runs===1) note = 'The final pay run takes the full remaining estimate.';
    else if (each!==last) note = 'The final run includes the rounding balance.';
    if (last%100) note += ' The last run keeps the paise left after earlier withholding.';
    const comparison = [['Annual calculation (INR)','New regime','Old regime'],['Gross salary',rs(gross),rs(gross)]];
    for (const [key,label] of Object.entries({standard:'Standard deduction',deductions:'Other reductions',income:'Rounded taxable income',tax:'Slab tax',rebate:'Section 156 rebate',marginal:'Marginal relief',cess:'Health and education cess',annual:'Annual tax'}))
      comparison.push([label,rs(fresh[key]),rs(old[key])]);
    const schedule = [['Remaining run','TDS (INR)','Balance after run (INR)']];
    for (let i=1;i<=runs;i++) schedule.push([i,rs(i===runs ? last : each),i===runs ? 0 : rs(left-i*each)]);
    return {label:'Next salary TDS · '+chosen.name.toLowerCase()+' regime',value:inr(next),
      rows:[['Taxable income',inr(chosen.income)],[chosen.name+' regime tax',inr(chosen.annual)],[other.name+' regime tax',inr(other.annual)],
        ['TDS still to deduct',inr(left)],['Final pay run',inr(last)]],
      note,adjusted:extra>0,formats:{'Remaining run':'0'},
      sheets:{Summary:[['Salary TDS','Tax year 2026–27'],['Scope','Resident under 60, salary only, up to INR 50 lakh'],['Selected regime',chosen.name],
        ['Annual tax (INR)',rs(chosen.annual)],['Already deducted (INR)',rs(withheld)],['Remaining (INR)',rs(left)],['Excess (INR)',rs(extra)],
        ['Next run (INR)',rs(next)],['Planning note',note]],Comparison:comparison,'Pay runs':schedule,'Tax bands':detail}};
  }

  const heads = ['IGST','CGST','SGST or UTGST','Cess'];
  function annualReturn(d) {
    const books = amount(d.books,'book turnover',true);
    const draft = amount(d.draft,'Table 5N turnover',true);
    const plus = amount(d.plus,'Table 10 additions'), minus = amount(d.minus,'Table 11 reductions');
    const turnover = draft+plus-minus;
    const gap = books-turnover;
    const turnoverRows = [['Turnover','Amount (INR)'],['Books',rs(books)],['Table 5N',rs(draft)],['Add Table 10',rs(plus)],
      ['Subtract Table 11',rs(minus)],['Adjusted return',rs(turnover)],['Books less adjusted return',rs(gap)]];
    const credit = [['Tax head','GSTR-3B 4A','GSTR-9 6A','3B less 6A','8A','8B','8C','8D']];
    const tax = [['Tax head','Table 9 payable','Paid in cash','Paid by ITC','Payable less paid']];
    const headCounts = [];
    const review = [['Check','Difference (INR)','Review']];
    const flag = (label,diff,reason) => {
      if (diff) review.push([label,rs(diff),reason]);
    };
    flag('Turnover',gap,'Trace book adjustments and Tables 5N, 10 and 11.');
    let unpaid=0, excess=0, itcCount=0;
    for (const [i,head] of heads.entries()) {
      const field = (key,label,signed=true) => amount(d[key+i],head+' '+label,signed);
      const filed = field('itc','GSTR-3B credit'), six = field('six','6A'), a = field('a','8A'), b = field('b','8B'), c = field('c','8C');
      const payable = field('due','tax payable'), cash = field('cash','cash paid',false), used = field('used','ITC used',false);
      const eight = a-b-c, diff = payable-cash-used;
      credit.push([head,...[filed,six,filed-six,a,b,c,eight].map(rs)]);
      tax.push([head,...[payable,cash,used,diff].map(rs)]);
      itcCount += Number(filed!==six)+Number(eight!==0);
      headCounts.push([filed-six,eight,diff].filter(Boolean).length);
      flag(head+' · 6A',filed-six,'Compare filed GSTR-3B totals with 6A.');
      flag(head+' · 8D',eight,'Trace timing, eligibility and missing documents.');
      flag(head+' · Table 9',diff,'Compare liability with payments for this head.');
      unpaid += Math.max(0,diff);
      excess += Math.min(0,diff);
    }
    check(-excess<1e15,'Reduce the inputs to keep the total within Excel precision.');
    const count = review.length-1;
    if (!count) review.push(['No differences in these checks',0,'Verify all remaining tables separately.']);
    const note = 'Review each difference separately. Timing and classification can explain a gap. No amount here establishes tax due or ITC eligibility.';
    return {headCounts,label:'Differences to review · FY 2025–26',value:count+' of 13',adjusted:count>0,note,
      rows:[['Adjusted turnover',inr(turnover)],['Books less return',inr(gap)],['ITC differences',String(itcCount)],
        ['Table 9 positive gaps',inr(unpaid)],['Table 9 negative gaps',inr(excess)]],
      sheets:{Summary:[['GSTR-9 helper','FY 2025–26'],['Scope','One GSTIN, selected checks in INR'],['Differences',count+' of 13'],['Table 9 positive gaps',rs(unpaid)],
        ['Table 9 negative gaps',rs(excess)],['Note',note]],Review:review,Turnover:turnoverRows,'ITC (INR)':credit,'Tax payments (INR)':tax}};
  }

  // Evaluate the difference as one fraction before rounding to the nearest paisa.
  const rounded = (numerator,denominator) => Number((2n*numerator+denominator)/(2n*denominator));
  function gstRefund(d) {
    check(['export','inverted'].includes(d.route),'Choose a refund category.');
    const inverted = d.route==='inverted';
    const supply = positive(d.supply,'qualifying turnover'), total = positive(d.total,'adjusted total turnover');
    check(supply<=total,'Qualifying turnover cannot exceed adjusted total turnover.');
    const credit = amount(d.credit,'Net ITC');
    const all = inverted ? amount(d.all,'ITC on inputs and input services') : 0;
    const output = inverted ? amount(d.output,'tax on inverted supplies') : 0;
    if (inverted) check(all>=credit && all>0,'Combined ITC must be positive and at least the Net ITC on inputs.');
    const closing = amount(d.closing,'period-end credit balance'), current = amount(d.current,'credit balance at filing');
    const [q,t,n,v,o] = [supply,total,credit,all,output].map(BigInt);
    const weighted = rounded(q*n,t);
    const offset = inverted ? rounded(o*n,v) : 0;
    const raw = inverted ? (q*v-o*t)*n : q*n;
    const formula = raw>0n ? rounded(raw,inverted ? t*v : t) : 0;
    const ceiling = Math.min(formula,closing,current);
    const limits = [[inverted?'Rule 89(5)':'Rule 89(4)',formula],['Period-end ledger',closing],['Filing ledger',current]];
    const binding = limits.filter(([,value])=>value===ceiling).map(([name])=>name).join(' · ');
    const note = (raw<0n ? 'The formula is negative, so the estimate is zero. ' : '')+
      'Check eligibility, head-wise balances and portal rounding before filing.';
    const inputs = [['Turnover and credit','Amount (INR)'],['Qualifying turnover',rs(supply)],['Adjusted total turnover',rs(total)],['Net ITC',rs(credit)]];
    if (inverted) inputs.push(['ITC on inputs and input services',rs(all)],['Tax on inverted supplies',rs(output)]);
    const steps = [['Calculation','Amount (INR)'],['Turnover share of Net ITC',rs(weighted)],
      ...(inverted ? [['Tax offset',rs(offset)]] : []),
      ...limits.map(([label,value])=>[label,rs(value)]),['Estimated ceiling',rs(ceiling)]];
    return {label:'Estimated refund ceiling',value:inr(ceiling),note,adjusted:raw<0n||ceiling<formula,
      rows:[['Turnover share of ITC',inr(weighted)],...(inverted?[['Tax offset',inr(offset)]]:[]),
        ['Formula maximum',inr(formula)],['Lower ledger balance',inr(Math.min(closing,current))],['Limited by',binding]],
      sheets:{Summary:[['GST refund',inverted?'Inverted duty':'Exports without payment of IGST'],['Scope','One period, no cess or capital goods'],
        ['Estimated ceiling (INR)',rs(ceiling)],['Limited by',binding],['Calculation',inverted ? 'Round once after subtracting the offset.' : 'Round the export share of Net ITC to paise.'],['Review',note]],Inputs:inputs,Calculation:steps}};
  }
  return {salaryTds,annualReturn,gstRefund,example};
})();
if (typeof module!=='undefined') module.exports = TaxWorksheets;
