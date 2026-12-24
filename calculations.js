'use strict';

// All monetary inputs and the loan ledger use integer paise. Discounting uses real rates.
const Calculations = (() => {
  const currency = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
  const inr = paise => currency.format(paise / 100);
  const count = n => n.toLocaleString('en-IN');
  const percent = n => n.toFixed(2) + '%';
  const ratio = n => n.toFixed(2) + '×';
  const check = (condition, message) => { if (!condition) throw new Error(message); };

  function amount(value, label, signed = false) {
    let raw = String(value ?? '').trim();
    if (/^\(.*\)$/.test(raw)) raw = '-' + raw.slice(1,-1).trim();
    raw = raw.replace(/^([+-]?)\s*(?:₹|INR|Rs\.?)\s*/i,'$1');
    if (/^\(.*\)$/.test(raw)) raw = '-' + raw.slice(1,-1).trim();
    const valid = /^[+-]?(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d\d)*,\d{3})(?:\.\d{1,2})?$/;
    check(valid.test(raw), 'Enter ' + label + ' with up to two decimal places.');
    const [whole, frac = ''] = raw.replaceAll(',', '').replace('-', '').split('.');
    const cents = Number(whole) * 100 + Number(frac.padEnd(2,'0'));
    check(cents <= 99999999999999, 'Reduce ' + label + ' to below ₹10,00,00,00,00,000.');
    check(signed || !raw.startsWith('-'), 'Enter a non-negative value for ' + label + '.');
    return raw.startsWith('-') && cents ? -cents : cents;
  }
  function positive(value, label) {
    const n = amount(value, label);
    check(n > 0, 'Enter a positive value for ' + label + '.');
    return n;
  }
  function rate(value, max = 100, label = 'a rate') {
    const text = String(value ?? '').trim();
    check(/^\d+(\.\d{1,3})?$/.test(text) && Number(text) <= max,
      'Enter ' + label + ' from 0 to ' + max + '% with up to three decimal places.');
    return Math.round(Number(text)*1000);
  }
  function whole(value, label, min, max) {
    check(/^\d+$/.test(String(value).trim()) && Number(value) >= min && Number(value) <= max,
      'Enter ' + label + ' as a whole number from ' + min + ' to ' + count(max) + '.');
    return Number(value);
  }
  function portion(base, numerator, denominator) {
    const product = BigInt(base) * BigInt(numerator);
    const divisor = BigInt(denominator);
    return Number((product + divisor/2n) / divisor);
  }

  function gst(d) {
    const input = positive(d.amount, 'the invoice amount');
    const r = rate(d.rate);
    const inclusive = d.price === 'inclusive';
    const tax = portion(input, r, 100000 + (inclusive ? r : 0));
    const net = inclusive ? input-tax : input;
    const total = net + tax;
    const split = d.supply !== 'inter';
    const half = Math.floor(tax / 2);
    const rows = [['Taxable value', inr(net)]];
    if (split) {
      rows.push(['CGST · '+r/2000+'%', inr(half)],
        [(d.supply === 'ut' ? 'UTGST' : 'SGST')+' · '+r/2000+'%', inr(tax-half)]);
    } else rows.push(['IGST · '+r/1000+'%', inr(tax)]);
    rows.push(['Total GST', inr(tax)]);
    return {
      label: 'Invoice total', value: inr(total), rows,
      bars: [['Taxable value',net],['GST',tax]],
      note: (inclusive ? 'GST is included in the entered amount.' : 'GST is added to the entered amount.') +
        (split && tax % 2 ? ' The second component includes the odd paisa so the total reconciles.' : '')
    };
  }

  // Tax year 2026–27. Income-tax Act 2025, section 393(1), resident table.
  const rules = {
    professional: ['Professional fees', '6(iii)', 10, 50000],
    technical: ['Technical fees, excluding professional services', '6(iii)', 2, 50000],
    director: ['Director fees, excluding salary', '6(iii)', 10, 0],
    individual: ['Contractor · individual or HUF', '6(i)', 1, 100000],
    other: ['Contractor · other resident', '6(i)', 2, 100000],
    commission: ['Commission or brokerage, excluding insurance', '1(ii)', 2, 20000],
    rent: ['Rent · land, building, furniture or fittings', '2(ii)', 10, 50000],
    equipment: ['Rent · plant, machinery or equipment', '2(ii)', 2, 50000]
  };
  function tds(d) {
    const [,section,pct,limit] = rules[d.category];
    const base = positive(d.amount, 'the current TDS base');
    const previous = amount(d.previous, 'the earlier base');
    const withheld = amount(d.withheld, 'earlier TDS');
    check(withheld <= previous, 'Earlier TDS cannot exceed the earlier base.');
    const combined = previous + base;
    const contract = section === '6(i)';
    const period = section === '2(ii)' ? 'month' : 'tax year';
    const aggregate = combined > limit*100;
    // Before the aggregate is crossed, contractor deductions are per qualifying sum.
    const single = contract && !aggregate && base > 3000000;
    const taxable = aggregate ? combined : single ? base : 0;
    const gross = portion(taxable, pct, 100);
    const credit = aggregate ? withheld : 0;
    const due = Math.max(0, gross-credit);
    const rows = [
      ['Total base this ' + period, inr(combined)],
      ['Base used for this calculation', inr(taxable)],
      ['Tax at '+pct+'%', inr(gross)]
    ];
    if (aggregate) rows.push(['Less TDS already deducted',inr(withheld)]);
    if (due <= base) rows.push(['Current base after TDS', inr(base-due)]);
    else rows.push(['Shortfall against current base',inr(due-base)]);
    let note = aggregate ? 'The full '+period+' base is in scope. Earlier TDS has been credited.' :
      single ? 'Only this payment exceeds the single-payment limit. Prior deductions are handled separately.' :
      'The entered amounts do not exceed the applicable limits.';
    if (aggregate && !limit) note = 'There is no threshold for these director fees. Check that the payment is outside salary.';
    if (credit > gross || (!taxable && withheld && !contract)) note = 'Earlier TDS exceeds this estimate. Reconcile the difference separately. No refund is calculated.';
    if (due > base) note = 'The amount due exceeds the current base. Review prior payments and deductions before acting.';
    return {label:'Estimated TDS due now', value:inr(due), rows, note};
  }

  function emi(d) {
    const principal = positive(d.principal, 'the loan amount');
    const annual = rate(d.rate);
    const n = whole(d.term, 'the loan term in months', 1, 600);
    const r = annual / 1200000;
    const payment = r ? Math.round(principal * r / -Math.expm1(-n * Math.log1p(r))) : portion(principal,1,n);
    const schedule = [];
    let balance = principal, cost = 0;
    for (let i=1; i<=n; i++) {
      const interest = portion(balance,annual,1200000);
      const capital = i===n ? balance : payment-interest;
      check(capital > 0 && (i===n || capital < balance),
        'Rounding prevents repayment over this term. Try a shorter term or a larger principal.');
      schedule.push([i,balance,capital+interest,capital,interest,balance-capital]);
      balance -= capital;
      cost += interest;
    }
    const regular = schedule[0][2], last = schedule.at(-1)[2];
    // Surface a large adjustment alongside the headline amount, before export.
    const adjusted = Math.abs(last-regular) >= regular * 0.01;
    return {
      label:adjusted ? 'Regular EMI · Final payment '+inr(last) : 'Monthly EMI',value:inr(regular),
      rows:[['Loan amount',inr(principal)],['Total interest',inr(cost)],['Total repayment',inr(principal+cost)],['Final instalment',inr(schedule.at(-1)[2])]],
      adjusted,
      note:adjusted ? 'Check the last payment. After rounding to paise, it is '+inr(Math.abs(last-regular))+
        (last>regular?' more':' less')+' than the regular EMI. Review the schedule before using this estimate.'
        : 'Payments fall at month end. The final instalment adjusts for rounding to paise.',
      bars:[['Principal',principal],['Interest',cost]],
      headings:['Month','Opening balance','Payment','Principal','Interest','Closing balance'],
      schedule
    };
  }

  function dscr(d) {
    const cash = amount(d.cash, 'cash available for debt service', true);
    let principal = 0, interest = 0;
    for (const loan of d.loans) {
      principal += amount(loan.principal,'principal due');
      interest += amount(loan.interest,'interest due');
    }
    const service = principal+interest;
    check(service > 0,'Enter principal or interest due for this period.');
    const surplus = cash-service;
    return {
      label:'Debt service coverage',value:ratio(cash/service),
      rows:[['Principal due',inr(principal)],['Interest due',inr(interest)],['Total debt service',inr(service)],
        [surplus < 0 ? 'Cash shortfall' : 'Cash remaining',inr(Math.abs(surplus))]],
      note: surplus < 0 ? 'Cash available falls short of the entered debt payments.' :
        'Cash available covers the principal and interest entered for this period.',
      bars:[['Principal',principal],['Interest',interest]]
    };
  }

  function breakeven(d) {
    const fixed = amount(d.fixed,'fixed costs');
    const price = positive(d.price,'selling price');
    const variable = amount(d.variable,'variable cost');
    const target = amount(d.target,'target profit');
    const margin = price-variable;
    check(margin > 0,'Selling price must exceed variable cost to cover fixed costs.');
    const units = Math.ceil(fixed/margin);
    const goal = Math.ceil((fixed+target)/margin);
    check(Number.isSafeInteger(goal*price),'The implied sales amount is too large. Reduce your inputs.');
    return {
      label:'Break-even volume',value: count(units) + (units === 1 ? ' unit' : ' units'),
      rows:[['Contribution per unit',inr(margin)],['Contribution margin',percent(100*margin/price)],
        ['Sales at '+count(units)+' units',inr(units*price)],['Units for target profit',count(goal)],['Sales for target profit',inr(goal*price)]],
      bars:[['Variable cost',variable],['Contribution',margin]],
      note:'Whole units are rounded up. The target profit does not change the break-even point.'
    };
  }

  function ratios(d) {
    const assets = amount(d.assets,'current assets');
    const excluded = amount(d.excluded,'inventory and other non-quick assets');
    const liabilities = positive(d.liabilities,'current liabilities');
    const debt = amount(d.debt,'total debt');
    const equity = positive(d.equity,'equity');
    const sales = positive(d.sales,'net sales');
    const profit = amount(d.profit,'net profit', true);
    check(excluded <= assets, 'Non-quick assets cannot exceed total current assets.');
    return {
      label:'Current ratio',value:ratio(assets/liabilities),
      rows:[['Quick ratio',ratio((assets-excluded)/liabilities)],['Net working capital',inr(assets-liabilities)],
        ['Debt to equity',ratio(debt/equity)],['Net profit margin',percent(100*profit/sales)]],
      note:'Use balances from the same reporting date and profit and sales from the same period.'
    };
  }

  // One sign change gives one positive discount factor. Avoid choosing an arbitrary
  // root when a project switches repeatedly between receipts and outgoings.
  function irr(flows) {
    const signs = flows.filter(Boolean).map(Math.sign);
    const changes = signs.slice(1).filter((s,i) => s !== signs[i]).length;
    if (changes !== 1) return null;
    const sign = signs[0];
    function value(rate) {
      let sum = 0;
      for (let i=flows.length-1; i>=0; i--) sum = flows[i] + sum/(1+rate);
      return sign * sum;
    }
    let low = -0.999999, high = 1;
    while (value(high) < 0 && high < 1e8) high *= 2;
    if (value(low) > 0 || value(high) < 0) return null;
    for (let i=0; i<100; i++) {
      const mid = (high+low)/2;
      if (value(mid) < 0) low=mid;
      else high=mid;
    }
    const result = (low+high)/2;
    return Math.abs(result)<1e-12 ? 0 : result;
  }

  function investment(d) {
    const r = rate(d.rate,1000)/100000;
    const lines = d.flows.trim().split(/\r?\n/);
    check(lines.length >= 2 && lines.length <= 120,'Enter 2 to 120 cash flows, one per line, including period zero.');
    const flows = lines.map((v,i) => amount(v,'cash flow for period '+i,true));
    const returns = irr(flows);
    let pv = 0, total = 0;
    const schedule = flows.map((value,i) => {
      const discounted = value/Math.pow(1+r,i);
      pv += discounted;
      total += value;
      check(Math.abs(pv) <= Number.MAX_SAFE_INTEGER && Number.isSafeInteger(total),'Reduce the size of the cash flows.');
      return [i,value,Math.round(discounted),Math.round(pv)];
    });
    return {
      label:'Net present value',value:inr(Math.round(pv) || 0),
      rows:[['IRR per period',returns === null ? 'Unavailable' : percent(returns*100)],
        ['Period zero',inr(flows[0])],['Undiscounted net flow',inr(total)],['Discount rate per period',percent(r*100)]],
      note: returns === null ? 'NPV is shown. A single IRR needs one change of sign and a rate within the supported range.' :
        'The first flow is at period zero. NPV uses unrounded cash flows at equal intervals.',
      headings:['Period','Cash flow','Present value','Running NPV'],schedule
    };
  }

  // A full-year illustration. Round cumulative straight-line charges so the
  // last balance is the residual even when the annual amount is fractional.
  function depreciation(d) {
    const cost = positive(d.cost, 'asset cost');
    const residual = amount(d.residual, 'residual value');
    check(residual <= cost, 'Residual value cannot exceed asset cost.');
    check(['slm','wdv'].includes(d.method), 'Choose a depreciation method.');
    const reducing = d.method === 'wdv';
    const years = whole(d.years, reducing ? 'projection years' : 'useful life', 1, 100);
    const annual = reducing ? rate(d.rate) : null;
    const headings = ['Year','Opening value','Depreciation','Accumulated','Closing value'];
    const schedule = [];
    let balance = cost;
    for (let year=1; year<=years; year++) {
      const closing = reducing
        ? Math.max(residual, balance - portion(balance,annual,100000))
        : cost - portion(cost-residual,year,years);
      schedule.push([year,balance,balance-closing,cost-closing,closing]);
      balance = closing;
    }
    const method = reducing ? 'Written-down value' : 'Straight line';
    return {
      label:'First-year depreciation', value:inr(schedule[0][2]), headings, schedule,
      bars:[['Depreciation',cost-balance],['Book value',balance]],
      rows:[['Method',method],['Total depreciation',inr(cost-balance)],['Book value after year '+years,inr(balance)]],
      note: reducing ? 'Each year uses '+annual/1000+'% of opening value. The balance can stay above residual value at the end of the projection.' :
        'The schedule spreads the depreciable amount over '+years+' full years. Annual charges may differ by a paisa.',
      csvRows:[
        ['Method',method],['Asset cost (INR)',decimal(cost)],['Residual value (INR)',decimal(residual)],
        [reducing ? 'Projection years' : 'Useful life (years)',years],
        ...(reducing ? [['Annual rate (%)',annual/1000]] : []), [],
        headings.map((h,i)=>i ? h+' (INR)' : h),
        ...schedule.map(([year,...values])=>[year,...values.map(decimal)])
      ]
    };
  }

  const decimal = paise => (paise/100).toFixed(2);

  // Keep the ratio calculation exact even for a one-paisa denominator.
  function collateral(d) {
    const loan = positive(d.loan,'the loan amount');
    check(Array.isArray(d.assets) && d.assets.length >= 1 && d.assets.length <= 8,
      'Enter between one and eight assets.');
    let gross = 0, eligible = 0, after = 0, prior = 0;
    const schedule = [], warnings = [], csvRows = [
      ['RemovePaper','Collateral coverage calculator'], ['Loan amount (INR)',decimal(loan)],
      ['Asset','Appraised value (INR)','Haircut (%)','After haircut (INR)','Prior claims (INR)','Available collateral (INR)']
    ];
    d.assets.forEach((asset,i) => {
      const label = 'asset '+(i+1);
      const value = positive(asset.valuation,'the appraised value of '+label);
      const claims = amount(asset.claims,'prior claims on '+label);
      const haircut = rate(asset.haircut,100,'a haircut for '+label);
      const adjusted = portion(value,100000-haircut,100000);
      // A senior claim can exhaust its own asset, never another asset.
      const net = Math.max(0,adjusted-claims);
      gross += value;
      after += adjusted;
      eligible += net;
      prior += claims;
      if (claims>adjusted) {
        warnings.push('Asset '+(i+1)+' prior claims exceed its value after haircut by '+inr(claims-adjusted)+'.');
      }
      schedule.push([i+1,value,haircut/1000+'%',adjusted,claims,net]);
      csvRows.push([i+1,decimal(value),haircut/1000,decimal(adjusted),decimal(claims),decimal(net)]);
    });
    const rounded = (n,scale,divisor) => {
      const den = BigInt(divisor);
      const hundredths = (BigInt(n)*BigInt(scale)*100n+den/2n)/den;
      return String(hundredths/100n)+'.'+String(hundredths%100n).padStart(2,'0');
    };
    const cover = rounded(eligible,1,loan), ltv = rounded(loan,100,gross);
    const combined = rounded(loan+prior,100,gross);
    const gap = eligible-loan;
    const status = gap < 0 ? 'Collateral shortfall' : gap > 0 ? 'Collateral surplus' : 'Surplus or shortfall';
    const values = [['Appraised value',gross],['After haircuts',after],['Total prior claims',prior],
      ['Available collateral',eligible],['Loan amount',loan],[status,Math.abs(gap)]];
    const comparison = (gap < 0 ? 'Available collateral falls short of the loan.' :
      gap > 0 ? 'Available collateral exceeds the loan.' : 'Available collateral equals the loan.')+
      ' This comparison uses amounts in paise. Confirm the required cover with your lender.';
    const note = warnings.length ? warnings.join('\n')+'\nExcess claims do not reduce other assets in this estimate.\n'+comparison : comparison;
    csvRows.push([],['Total appraised value (INR)',decimal(gross)],['Total after haircuts (INR)',decimal(after)],
      ['Total prior claims (INR)',decimal(prior)],['Available collateral (INR)',decimal(eligible)],
      ['Gross LTV (%)',ltv],['Combined LTV (%)',combined],['Adjusted coverage (x)',cover],
      ...warnings.map(w=>['Asset warning',w+' Excess claims do not reduce other assets.']),
      [status+' (INR)',decimal(Math.abs(gap))],['Check',comparison],
      ['Method','Gross LTV divides the loan by total appraisal. Combined LTV adds all prior claims to the loan first. Count each claim once. For coverage, round each discounted value to paise, deduct its prior claims and floor at zero.']);
    return {label:'Adjusted collateral coverage',value:cover+'×',note,mismatch:gap<0||warnings.length>0,
      barTitle:'Share of appraised value',bars:[['Available',eligible],['Haircuts and claims',gross-eligible]],
      rows:[['Gross loan-to-value',ltv+'%'],['Combined LTV',combined+'%'],...values.map(([key,n])=>[key,inr(n)])],
      headings:['Asset','Appraisal','Haircut','After haircut','Prior claims','Available'],schedule,csvRows};
  }

  function cashflow(d) {
    const opening = amount(d.opening,'opening cash',true);
    const observed = String(d.observed ?? '').trim() ? amount(d.observed,'recorded closing cash',true) : null;
    const categories = ['Operating','Investing','Financing'].map(name => {
      const key = name.toLowerCase();
      const received = amount(d[key+'In'],key+' receipts');
      const paid = amount(d[key+'Out'],key+' payments');
      return [name, received, paid, received-paid];
    });
    const totals = [1,2,3].map(i=>categories.reduce((sum,row)=>sum+row[i],0));
    const closing = opening+totals[2];
    const difference = observed === null ? null : closing-observed;
    const note = difference === null ? 'Enter the recorded closing balance to check the statement.' :
      difference === 0 ? 'Calculated and recorded closing balances match.' :
      'Calculated cash is '+inr(Math.abs(difference))+(difference>0 ? ' above' : ' below')+' the recorded balance. Review the entries.';
    return {
      label:'Calculated closing cash', value:inr(closing),
      rows:[['Opening cash',inr(opening)], ...categories.map(([name,,,net])=>[name+' cash flow',inr(net)]),
        ['Net change',inr(totals[2])], ...(difference === null ? [] : [['Difference',inr(difference)]])],
      note, mismatch: difference !== null && difference !== 0,
      csvRows:[
        ['Activity','Receipts (INR)','Payments (INR)','Net (INR)'],
        ...categories.map(([name,...values])=>[name,...values.map(decimal)]),
        ['Total',...totals.map(decimal)], [], ['Balance','Amount (INR)'],
        ['Opening cash',decimal(opening)],['Net change',decimal(totals[2])],['Calculated closing cash',decimal(closing)],
        ...(observed === null ? [] : [['Recorded closing cash',decimal(observed)],['Calculated less recorded',decimal(difference)]]),
        ['Check',note]
      ]
    };
  }

  function calendarDay(value, message = 'Enter a valid due date and filing date.') {
    const ms = Date.parse(value+'T00:00:00Z');
    check(/^\d{4}-\d{2}-\d{2}$/.test(value) && !value.startsWith('0000') && Number.isFinite(ms) &&
      new Date(ms).toISOString().slice(0,10) === value, message);
    return ms / 86400000;
  }

  // One cash credit facility. Deduct unpaid goods before applying the stock margin.
  function drawingPower(d, today = new Date()) {
    const statementDay = calendarDay(d.asOf,'Enter a valid stock statement date.');
    const age = Date.UTC(today.getFullYear(),today.getMonth(),today.getDate())/86400000-statementDay;
    const warning = age<0 ? 'Future statement date. Confirm the balances before using this estimate.' :
      age>31 ? 'The statement is '+age+' days old. Check your bank’s required reporting date.' : '';
    const stock = amount(d.stock,'closing stock');
    const excluded = amount(d.excluded,'ineligible stock');
    const creditors = amount(d.creditors,'creditors for eligible stock');
    const debts = amount(d.debts,'total book debts');
    const overdue = amount(d.overdue,'ineligible book debts');
    const stockRate = rate(d.stockMargin), debtRate = rate(d.debtMargin);
    const limit = positive(d.limit,'sanctioned limit');
    const used = amount(d.used,'cash credit outstanding');
    check(excluded <= stock,'Ineligible stock exceeds closing stock.');
    check(creditors <= stock-excluded,'Creditors exceed eligible stock. Check for double deductions or a different bank method.');
    check(overdue <= debts,'Ineligible book debts exceed total book debts.');
    const paid = stock-excluded-creditors, eligible = debts-overdue;
    const stockDP = portion(paid,100000-stockRate,100000);
    const debtDP = portion(eligible,100000-debtRate,100000);
    const dp = stockDP+debtDP, ceiling = Math.min(limit,dp);
    const available = Math.max(0,ceiling-used), excess = Math.max(0,used-ceiling);
    const note = (excess ? 'Outstanding exceeds the lower of drawing power and the sanctioned limit. ' :
      dp > limit ? 'The sanctioned limit caps the amount you can use. ' : '')+
      'Creditors are deducted before margin. Each component is rounded to paise. Check eligibility, margins and any sublimits with your bank.';
    const components = [['Paid eligible stock',paid],['Stock after margin',stockDP],
      ['Eligible book debts',eligible],['Debts after margin',debtDP]];
    const facility = [['Sanctioned limit',limit],['Lower of DP and limit',ceiling],['Outstanding',used],
      ['Available to draw',available]];
    if (excess) facility.push(['Excess outstanding',excess]);
    const money = (label,value) => [label+' (INR)',decimal(value)];
    return {label:'Estimated drawing power',value:inr(dp),note,warning,mismatch:excess>0,
      bars:dp ? [['Stock',stockDP],['Book debts',debtDP]] : null,
      rows:[...components,...facility].map(([label,value])=>[label,inr(value)]),
      csvRows:[['RemovePaper','Drawing power calculator'],['Stock statement date',d.asOf],
        ...(warning ? [['Date warning',warning]] : []),money('Closing stock',stock),money('Ineligible stock',excluded),
        money('Creditors for eligible stock',creditors),['Stock margin (%)',stockRate/1000],
        money('Total book debts',debts),money('Ineligible book debts',overdue),['Book debt margin (%)',debtRate/1000],
        ...components.map(row=>money(...row)),money('Drawing power',dp),
        ...facility.map(row=>money(...row)),['Method',note]]};
  }

  // GST estimates are kept in paise, before any return-level rounding.
  function gstDelay(d) {
    check(['3b','1'].includes(d.formType) && ['nil','regular'].includes(d.status),
      'Choose a return and late fee category.');
    const due = calendarDay(d.due), filed = calendarDay(d.filed);
    check(d.due >= '2026-02-01' && d.filed >= '2026-02-01',
      'Use this estimate for monthly returns from January 2026, filed from February 2026.');
    const days = Math.max(0, filed-due);
    // Calendar anniversaries, not a fixed number of days. A leap-day due date
    // first passes the three-year window on 1 March in the target year.
    const years = Number(d.filed.slice(0,4)) - Number(d.due.slice(0,4));
    const pastWindow = years > 3 || (years === 3 && d.filed.slice(5) > d.due.slice(5));
    const warning = pastWindow
      ? 'The filing date is beyond the usual three-year window. Check for a notified exception before relying on this estimate.'
      : filed < due ? 'The filing date precedes the due date. Check the date order. No delay charges apply to this estimate.' : '';
    const nil = d.status === 'nil', is3B = d.formType === '3b';
    const prior = nil ? null : amount(d.prior,'preceding financial year aggregate turnover');
    const cap = nil ? 500 : prior <= 1500000000 ? 2000 : prior <= 5000000000 ? 5000 : 10000;
    const daily = nil ? 20 : 50;
    const fee = 100 * Math.min(days*daily, cap);
    const date = new Intl.DateTimeFormat('en-IN',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
    const rows = [['Due date',date.format(due*86400000)],['Filing date',date.format(filed*86400000)],
      ['Days late', count(days)],['Daily late fee',inr(daily*100)],['Fee cap',inr(cap*100)],
      ['Late fee · central',inr(fee/2)],['Late fee · state or UT',inr(fee/2)]];
    const csvRows = [['Return',is3B ? 'GSTR-3B' : 'GSTR-1'],['Late fee category',nil ? 'Nil' : 'Regular'],
      ['Due date',d.due],['Filing date',d.filed],['Days late',days],
      ['Previous FY turnover (INR)',nil ? 'Not needed' : decimal(prior)],
      ['Daily fee (INR)',decimal(daily*100)],['Fee cap (INR)',decimal(cap*100)],['Central fee (INR)',decimal(fee/2)],
      ['State or UT fee (INR)',decimal(fee/2)]];
    let interest = 0, base = 0;
    if (is3B && !nil) {
      csvRows.push([],['Tax head','Cash liability (INR)','Minimum eligible tax balance (INR)','Interest base (INR)','Interest at 18% (INR)']);
      for (const [key, label] of [['igst','IGST'],['cgst','CGST'],['state','SGST / UTGST'],['cess','Cess']]) {
        const cash = amount(d[key],label+' cash liability');
        const minimum = amount(d[key+'Min'],label+' minimum cash balance');
        const headBase = Math.max(0,cash-minimum);
        const charge = portion(headBase,18*days,36500);
        base += headBase;
        interest += charge;
        check(Number.isSafeInteger(interest+fee),'Check the filing dates and cash amounts. The estimate is too large.');
        if (cash || minimum) rows.push([label+' interest',inr(charge)]);
        csvRows.push([label,...[cash,minimum,headBase,charge].map(decimal)]);
      }
      rows.push(['Interest base',inr(base)]);
    }
    rows.push(['Total late fee',inr(fee)]);
    if (is3B) rows.push(['Total interest',inr(interest)]);
    const note = (is3B ? 'Current period only. Assumes cash offset on filing, 18% a year and a 365-day divisor.' :
      'GSTR-1 covers the filing fee only. Check payment interest separately in GSTR-3B.') +
      ' Standard monthly estimate from January 2026. Verify extensions, waivers and final portal rounding.';
    csvRows.push([]);
    if (is3B && !nil) csvRows.push(['Interest base (INR)',decimal(base)]);
    csvRows.push(['Late fee (INR)',decimal(fee)]);
    if (is3B) csvRows.push(['Interest (INR)',decimal(interest)]);
    if (warning) csvRows.push(['Date warning',warning]);
    csvRows.push(['Total (INR)',decimal(fee+interest)],['Scope',note]);
    return {label:is3B ? 'Estimated interest and late fee' : 'Estimated late fee',
      value:inr(fee+interest),rows,note,warning,csvRows,
      bars:fee+interest && is3B ? [['Late fee',fee],['Interest',interest]] : null};
  }

  function rcm(d) {
    check(Array.isArray(d.supplies) && d.supplies.length && d.supplies.length <= 12,
      'Enter between 1 and 12 supplies.');
    check(['state','ut'].includes(d.region),'Choose a state or UT tax component.');
    const local = d.region === 'ut' ? 'UTGST' : 'SGST';
    const csvRows = [['Supply','Tax treatment','Rate (%)','Taxable (INR)','CGST (INR)',local+' (INR)','IGST (INR)','RCM (INR)']];
    const totals = [0,0,0,0,0];
    d.supplies.forEach(({amount:value, rate:inputRate, supply},i) => {
      const base = positive(value,'taxable value for supply '+(i+1));
      const r = rate(inputRate);
      check(r > 0,'Enter a positive GST rate for supply '+(i+1)+'.');
      check(['local','inter'].includes(supply),'Choose the tax treatment for supply '+(i+1)+'.');
      // Round each applicable component once per supply at its own rate.
      const igst = supply === 'inter' ? portion(base,r,100000) : 0;
      const half = supply === 'local' ? portion(base,r,200000) : 0;
      const values = [base,half,half,igst,2*half+igst];
      values.forEach((v,index) => { totals[index] += v; });
      csvRows.push([i+1,supply === 'inter' ? 'Inter-state' : 'Local',r/1000,...values.map(decimal)]);
    });
    const [base,cgst,state,igst,tax] = totals;
    const note = 'Each tax amount is rounded to paise per supply before adding the lines. Local components each use half the rate. IGST uses the full rate. Verify final return rounding. Excludes cess, input credit and ledger adjustments.';
    csvRows.push(['Total','','',...totals.map(decimal)],['Scope',note]);
    return {label:'GST under reverse charge',value:inr(tax),note,csvRows,
      rows:[['Supplies',count(d.supplies.length)],['Taxable value',inr(base)],['CGST',inr(cgst)],
        [local,inr(state)],['IGST',inr(igst)]],
      bars:tax ? [['Local GST',cgst+state],['IGST',igst]] : null};
  }

  // Combined percentages and turnover bases under CGST Rule 7.
  const compositionRules = {
    other:['Trader or other eligible supplier',1,'Taxable supplies in this state or UT'],
    manufacturer:['Eligible manufacturer',1,'Turnover in this state or UT'],
    restaurant:['Eligible restaurant',5,'Turnover in this state or UT'],
    services:['Section 10(2A)',6,'Turnover of supplies in this state or UT']
  };
  function composition(d) {
    check(Object.hasOwn(compositionRules,d.scheme),'Choose a composition category.');
    const [name,r,basis] = compositionRules[d.scheme];
    const services = d.scheme === 'services';
    check(services || ['standard','lower','lowerOther'].includes(d.band),'Choose the applicable turnover limit.');
    check(['state','ut'].includes(d.region),'Choose a state or UT tax component.');
    check(services || d.band !== 'lower' || d.region === 'state',
      'The listed states use SGST. For UTGST, check your PAN registrations and select the applicable limit source.');
    const limit = services ? 500000000 : d.band === 'standard' ? 1500000000 : 750000000;
    const source = services ? 'Section 10(2A)' : d.band === 'standard' ? 'General limit' :
      d.band === 'lower' ? 'This registration in a listed state' : 'Another registration in a listed state under the same PAN';
    const prior = amount(d.prior,'preceding financial year aggregate turnover');
    const ytd = amount(d.ytd,'current financial year aggregate turnover');
    const base = amount(d.base,'quarterly turnover for the levy');
    check(prior <= limit,'Previous financial year turnover exceeds '+inr(limit)+'. Check eligibility before estimating the levy.');
    check(ytd <= limit,'Current turnover exceeds '+inr(limit)+'. Check the date of crossing before calculating tax. This tool cannot split the period.');
    check(base <= ytd,'The quarterly base cannot exceed current all-India turnover including this quarter.');
    const half = portion(base,r,200);
    const tax = 2*half;
    const local = d.region === 'ut' ? 'UTGST' : 'SGST';
    const note = (!services && d.band === 'lowerOther' ? 'Verify the lower limit across registrations under this PAN. ' : '')+
      'Each component uses half the rate on the quarterly base. Both tax amounts are rounded separately to paise. Verify final return rounding and eligibility. Reverse charge is excluded.';
    const rows = [['Quarterly base',inr(base)],['Combined rate',r+'%'],['CGST · '+r/2+'%',inr(half)],
      [local+' · '+r/2+'%',inr(half)],['Annual limit',inr(limit)],['Remaining turnover',inr(limit-ytd)]];
    const csvRows = [['Category',name],['Quarterly basis',basis],['Registration tax','CGST + '+local],
      ['Limit source',source],['Annual limit (INR)',decimal(limit)],
      ['Previous FY turnover (INR)',decimal(prior)],['Current FY turnover (INR)',decimal(ytd)],
      ['Remaining turnover (INR)',decimal(limit-ytd)],['Quarterly base (INR)',decimal(base)],['Combined rate (%)',r],
      ['CGST (INR)',decimal(half)],[local+' (INR)',decimal(half)],['Quarterly levy (INR)',decimal(tax)],['Scope',note]];
    return {label:'Estimated quarterly levy',value:inr(tax),rows,note,csvRows,
      bars:[['Turnover used',ytd],['Remaining',limit-ytd]]};
  }

  return {gst,gstDelay,rcm,composition,compositionRules,tds,emi,dscr,breakeven,ratios,investment,depreciation,cashflow,drawingPower,collateral,inr,rules,
    amount,positive,rate,calendarDay,portion,whole,check};
})();
if (typeof module !== 'undefined') module.exports = Calculations;
