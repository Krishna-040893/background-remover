'use strict';

// All sums and comparisons use integer paise. Only the Excel/preview tables use rupees.
const WorkingCapital = (() => {
  const {amount,calendarDay,portion,whole,check,inr} =
    typeof module === 'undefined' ? Calculations : require('./calculations.js');
  function rupees(p) {
    check(Number.isSafeInteger(p) && Math.abs(p) < 1e15, 'Reduce the amounts to keep workbook totals within 15 digits including paise.');
    return p / 100;
  }
  const moneyRows = lines => lines.map(([title,...values])=>[title,...values.map(rupees)]);
  const display = lines => lines.map(([title,value])=>[title,inr(value)]);
  const positive = n => Math.max(n,0);
  const basis = 'Illustrative Tandon methods. Confirm the lender’s own assessment and terms.';

  function limits(assets,other,core) {
    check(core<=assets,'Core current assets cannot exceed total current assets.');
    const finance = n=>portion(positive(n),3,4);
    return [finance(assets-other),positive(finance(assets)-other),positive(finance(assets-core)-other)];
  }

  function mpbf(d) {
    calendarDay(d.asOf,'Enter a valid assessment date.');
    const assets = amount(d.assets,'current assets');
    const other = amount(d.other,'other current liabilities');
    const core = amount(d.core,'core current assets');
    const request = amount(d.request,'the proposed bank limit');
    const values = limits(assets,other,core);
    const methods = ['I','II','III'];
    const index = methods.indexOf(d.method);
    check(index>=0,'Select a Tandon method.');
    const surplus = values[index]-request;
    const inputs = [['Current assets',assets],['Other current liabilities',other],['Core current assets',core],
      ['Working capital gap',assets-other],['Proposed bank limit',request]];
    const note = (surplus<0 ? 'The proposed limit exceeds this estimate by '+inr(-surplus)+'. ' : '')+basis;
    return {
      label:'MPBF · Method '+d.method,value:inr(values[index]),mismatch:surplus<0,note,
      rows:display([inputs[3],...methods.map((m,i)=>['Method '+m,values[i]]),inputs[4],
        [surplus<0?'Above estimate':surplus?'Below estimate':'Difference',Math.abs(surplus)]]),
      sheets:{
        Summary:[['MPBF assessment','Value'],['As of',d.asOf],['Selected method',d.method],
          ['Currency','INR'],...moneyRows(inputs),['Selected MPBF (INR)',rupees(values[index])],['Basis',note],
          ['I','75% of working capital gap'],['II','75% of current assets less other current liabilities'],
          ['III','75% of non-core current assets less other current liabilities'],['Minimum MPBF',0]],
        Comparison:[['Tandon method','MPBF (INR)','Gap less MPBF (INR)','MPBF less proposal (INR)'],
          ...moneyRows(methods.map((m,i)=>[m,values[i],assets-other-values[i],values[i]-request]))]
      }
    };
  }

  function fundFlow(d) {
    const day = v=>calendarDay(v,'Enter both balance sheet dates.');
    check(day(d.end)>day(d.start),'The closing date must be after the opening date.');
    const read = (key,label,signed)=>amount(d[key],label,signed);
    const a = read('startAssets','opening current assets'), b = read('endAssets','closing current assets');
    const c = read('startCL','opening current liabilities'), e = read('endCL','closing current liabilities');
    const change = (b-e)-(a-c);
    const pat = read('profit','profit after tax',true), dep = read('dep','depreciation');
    const gain = read('gain','disposal gain or loss',true), adj = read('adjust','other adjustments',true);
    const operations = pat+dep-gain+adj;
    const sources = [['Funds from operations',positive(operations)],['Capital raised',read('equity','capital raised')],
      ['Long-term borrowing',read('loans','long-term borrowing')],['Sale proceeds',read('sale','sale proceeds')],
      ['Other sources',read('otherIn','other sources')]];
    const uses = [['Funds used in operations',positive(-operations)],['Asset purchases',read('capex','asset purchases')],
      ['Principal repayments',read('repaid','principal repayments')],['Dividends or drawings',read('paid','dividends or drawings')],
      ['Other applications',read('otherOut','other applications')]];
    const sum = list=>list.reduce((s,[,v])=>s+v,0);
    const totalIn = sum(sources), totalOut = sum(uses);
    const diff = totalIn-totalOut-change;
    const status = diff ? 'Unreconciled' : 'Reconciled';
    const note = diff ? 'Unreconciled. Sources less applications differ from the working capital change by '+inr(diff)+'. Check both statements before using this draft.' :
      'The amounts reconcile arithmetically. Check the classification of each entry against your accounts.';
    const rows = [['Funds from operations',operations],['Sources before working capital',totalIn],
      ['Applications before working capital',totalOut],['Expected change',totalIn-totalOut],['Actual change',change],['Difference',diff]];
    return {
      label:'Change in net working capital', value:inr(change),rows:[...display(rows),['Arithmetic check',status]],note,mismatch:!!diff,
      sheets:{
        Summary:[['Fund flow (INR)','Value'],['Opening date',d.start],['Closing date',d.end],['Arithmetic check',status],...moneyRows(rows),['Review',note]],
        'Working capital':[['Balance (INR)',d.start,d.end,'Change'],...moneyRows([
          ['Current assets',a,b,b-a],['Current liabilities',c,e,e-c],['Net working capital',a-c,b-e,change]])],
        Operations:[['Operating funds (INR)','Amount'],...moneyRows([['Profit after tax',pat],['Add depreciation',dep],
          ['Less disposal gain (loss negative)',gain],['Other signed adjustments',adj],['Funds from operations',operations]])],
        'Fund flow':[['Item (INR)','Sources','Applications'],...moneyRows([
          ...sources.map(([name,x])=>[name,x,0]),...uses.map(([name,x])=>[name,0,x]),
          ['Change in working capital',positive(-change),positive(change)],
          ['Total',totalIn+positive(-change),totalOut+positive(change)]]),
          ['Arithmetic check',status,''],['Sources less applications (INR)',rupees(diff),'']]
      }
    };
  }

  // Round the quotient directly, including exact half-way cases and loss margins.
  function ratio(a,b,percent=false) {
    if (b<=0) return 'N/A';
    const scale = percent ? 10000n : 100n;
    const n = (BigInt(Math.abs(a))*scale + BigInt(b)/2n)/BigInt(b);
    return (a<0 && n ? '-' : '') + String(n/100n) + '.' + String(n%100n).padStart(2,'0') + (percent?'%':'×');
  }

  function cma(d) {
    const borrower = d.borrower.replace(/[\x00-\x1f\x7f]/g,' ').trim();
    check(borrower.length>0 && borrower.length<=80,'Enter the borrower’s name (up to 80 characters).');
    check(/^\d{4}$/.test(String(d.year).trim()),'Enter the actual year ending in March as four digits.');
    const year = whole(d.year,'the actual year ending in March',1901,9997);
    const periods = ['Actual','Estimate','Projection'].map((tag,i)=>tag+' '+(year+i-1)+'–'+(year+i));
    const facilities = [['Facility (INR)','Existing limit','Outstanding','Proposed limit']];
    for (const [key,label] of [['cc','Working capital'],['term','Term loans'],['nonFund','Guarantees and letters of credit']]) {
      facilities.push([label,...facilities[0].slice(1).map((name,i)=>amount(d[key+i],label+' · '+name))]);
    }
    const years = periods.map((period,i)=>{
      const read = (key,name,signed=false)=>amount(d[key+i],period+' · '+name,signed);
      const sales = read('sales','net sales'), expenses = read('expenses','operating expenses');
      const dep = read('dep','depreciation'), interest = read('interest','interest'), tax = read('tax','tax');
      const ebitda = sales-expenses, pbt = ebitda-dep-interest, pat = pbt-tax;
      const fixed = read('fixed','net non-current assets'), stock = read('stock','inventory');
      const debtors = read('debtors','trade receivables'), cash = read('cash','cash and bank');
      const other = read('other','other current assets'), creditors = read('creditors','trade payables');
      const due = read('due','remaining current liabilities'), bank = read('bank','working capital borrowing');
      const debt = read('debt','non-current debt'), equity = read('equity','net worth',true);
      const maturities = read('maturities','current maturities of debt');
      const ca = stock+debtors+cash+other, ocl = creditors+due+maturities, cl = ocl+bank;
      const assets = fixed+ca, funding = equity+debt+cl, gap = ca-ocl, nwc = ca-cl;
      check(assets===funding,period+' does not balance. Assets ' +inr(assets)+', liabilities plus net worth '+inr(funding)+'. Difference '+inr(assets-funding)+'.');
      // Keep the same rounded 75% as standalone MPBF. The complementary
      // contribution absorbs any half-paisa tie so both parts sum to CA.
      const [first,second] = limits(ca,ocl,0);
      const minimum = ca-portion(ca,3,4);
      const need = gap-nwc;
      const mpbf = Math.min(second,need);
      const shortfall = positive(minimum-nwc);
      return {sales,expenses,ebitda,dep,interest,pbt,tax,pat,fixed,stock,debtors,cash,other,ca,creditors,due,
        maturities,ocl,bank,cl,debt,equity,assets,funding,gap,nwc,first,minimum,second,need,mpbf,shortfall,room:second-bank};
    });
    const schedule = fields=>[['Item (INR)',...periods],...moneyRows(Object.entries(fields).map(
      ([key,label])=>[label,...years.map(y=>y[key])]))];
    const ratios = [['Ratio',...periods],['Current ratio',...years.map(y=>ratio(y.ca,y.cl))],
      ['Total debt / net worth',...years.map(y=>ratio(y.bank+y.maturities+y.debt,y.equity))],
      ['Net profit margin',...years.map(y=>ratio(y.pat,y.sales,true))]];
    const change = key=>years.slice(1).map((y,i)=>y[key]-years[i][key]);
    const profits = years.slice(1).map(y=>y.pat);
    const netWorthChange = change('equity');
    const flow = [['Net movements (INR)',...periods.slice(1)],...moneyRows([
      ['Profit after tax',...profits],
      ['Net worth change less profit after tax',...netWorthChange.map((v,i)=>v-profits[i])],
      ['Increase in net worth',...netWorthChange],['Increase in non-current debt',...change('debt')],
      ['Less increase in non-current assets',...change('fixed')],['Change in net working capital',...change('nwc')]])];
    const p = years[2];
    const [,existing,outstanding,proposed] = facilities[1];
    const alerts = [];
    if (proposed>p.mpbf) alerts.push('Proposed limit exceeds projected Form V MPBF by '+inr(proposed-p.mpbf)+'.');
    if (p.bank>proposed) alerts.push('Projected borrowing exceeds the proposed limit by '+inr(p.bank-proposed)+'.');
    years.forEach((y,i)=>{
      if (y.room<0) alerts.push(periods[i]+' borrowing exceeds the Method II ceiling by '+inr(-y.room)+'.');
      if (y.gap<y.minimum) alerts.push(periods[i]+' net working capital shortfall is '+inr(y.shortfall)+'.');
      if (i<2 && y.bank>existing) alerts.push(periods[i]+' borrowing is '+inr(y.bank-existing)+' above the existing limit. Check the applicable dates.');
    });
    if (years[0].bank!==outstanding) alerts.push('Actual year-end borrowing differs from Form I outstanding. Check the dates.');
    for (const [label,limit,used] of facilities.slice(1)) if (used>limit) alerts.push(label+' outstanding exceeds the existing limit.');
    const review = alerts.length ? alerts : ['Check the draft against the lender’s required format.'];
    const subtotal = 'Liabilities excluding WC bank debt';
    return {
      label:'Projected Form V MPBF · Method II',value:inr(p.mpbf),mismatch:!!alerts.length,note:review.join('\n'),
      rows:[['Year ending','31 March '+(year+2)],...display([['Method II ceiling',p.second],['Projected borrowing',p.bank],
        ['Proposed limit',proposed],['Projected profit after tax',p.pat],
        ['Net working capital',p.nwc]]),['Current ratio',ratios[1][3]],['Debt / net worth',ratios[2][3]],['Balance sheets','3 balanced']],
      sheets:{
        Summary:[['CMA working draft','Value'],['Borrower',borrower],['Year ends','31 March · INR'],
          ['Periods',periods.join(' / ')],['Projection year end','31 March '+(year+2)],['Balance sheets','3 balanced'],
          ...moneyRows([['Proposed WC limit (INR)',proposed],['Projected borrowing (INR)',p.bank],
            ['Projected Method II ceiling (INR)',p.second],['Projected Form V MPBF (INR)',p.mpbf]]),
          ...review.map((line,i)=>[i?'Review '+(i+1):'Review',line]),
          ['Basis',basis],['Form V','Lower of Method II ceiling and gap less net working capital.'],
          ['Minimum NWC','25% of current assets, subject to rounding.'],
          ['Current assets','No separate adjustment for export receivables.'],
          ['Rounding','Round 75% to paise first. Finance is floored at zero.'],
          ['Form VI','Verify net worth changes beyond profit against capital and reserves.'],
          ['Ratios','N/A means the denominator is zero or negative.']],
        'I Facilities':[facilities[0],...moneyRows(facilities.slice(1))],
        'II Operations':schedule({sales:'Net sales',expenses:'Operating expenses',ebitda:'EBITDA',dep:'Depreciation',interest:'Interest',pbt:'Profit before tax',tax:'Tax',pat:'Profit after tax'}),
        'III Balance sheet':schedule({fixed:'Net non-current assets',ca:'Current assets',assets:'Total assets',equity:'Net worth',debt:'Non-current debt',cl:'Current liabilities',funding:'Liabilities plus net worth'}),
        'IV Working capital':schedule({stock:'Inventory',debtors:'Trade receivables',cash:'Cash and bank',other:'Other current assets',ca:'Current assets',creditors:'Trade payables',maturities:'Current maturities of debt',due:'Remaining current liabilities',ocl:subtotal,bank:'Working capital borrowing',cl:'Current liabilities',nwc:'Net working capital'}),
        'V Bank finance':schedule({ca:'Current assets',ocl:subtotal,gap:'Working capital gap',
          minimum:'Minimum NWC · Method II',nwc:'Net working capital',second:'Method II ceiling',
          need:'Gap less net working capital',mpbf:'Form V MPBF · Method II',shortfall:'NWC shortfall · Method II',
          room:'Method II less borrowing',first:'Method I ceiling for comparison'}),
        'VI Fund flow':flow,Ratios:ratios
      }
    };
  }
  return {mpbf,fundFlow,cma};
})();
if (typeof module !== 'undefined') module.exports = WorkingCapital;
