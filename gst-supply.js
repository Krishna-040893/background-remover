'use strict';

const GSTSupply = (() => {
  const {amount, positive, portion, inr, check} =
    typeof module === 'undefined' ? Calculations : require('./calculations.js');
  const states = new Map(Object.entries({
    AN:'Andaman and Nicobar Islands', AP:'Andhra Pradesh', AR:'Arunachal Pradesh', AS:'Assam',
    BR:'Bihar', CH:'Chandigarh', CG:'Chhattisgarh', DN:'Dadra and Nagar Haveli and Daman and Diu',
    DL:'Delhi', GA:'Goa', GJ:'Gujarat', HR:'Haryana', HP:'Himachal Pradesh', JK:'Jammu and Kashmir',
    JH:'Jharkhand', KA:'Karnataka', KL:'Kerala', LA:'Ladakh', LD:'Lakshadweep', MP:'Madhya Pradesh',
    MH:'Maharashtra', MN:'Manipur', ML:'Meghalaya', MZ:'Mizoram', NL:'Nagaland', OD:'Odisha',
    PY:'Puducherry', PB:'Punjab', RJ:'Rajasthan', SK:'Sikkim', TN:'Tamil Nadu', TS:'Telangana',
    TR:'Tripura', UP:'Uttar Pradesh', UK:'Uttarakhand', WB:'West Bengal'
  }));
  const ut = new Set(['AN','CH','DN','LA','LD']);
  const decimal = n => (n/100).toFixed(2);
  function state(code, label) {
    check(states.has(code), 'Choose ' + label + '.');
    return states.get(code);
  }
  function route(supplier, place) {
    const from = state(supplier, 'the supplier location');
    const to = state(place, 'the place of supply');
    const interstate = supplier !== place;
    const heads = interstate ? ['IGST'] : ['CGST', ut.has(place) ? 'UTGST' : 'SGST'];
    const nature = interstate ? 'Inter-state' : 'Intra-state';
    return {heads, nature, rows:[['Supplier location',from],['Place of supply',to],['Supply type',nature]]};
  }

  // Rates are basis points per component. Round each component exactly once.
  function withholding(name, flow, base, rate, inputs, amounts, reason, scope, adjusted) {
    const {heads} = flow;
    const component = portion(base, rate, 10000);
    const total = component * heads.length;
    const parts = heads.map(head => [head, component]);
    const split = rate ? heads.map(head => head+' '+rate/100+'%').join(' + ') : 'No deduction';
    const combined = rate*heads.length/100;
    const rows = [...amounts.map(([k,v]) => [k,inr(v)]),['Supply type',flow.nature],['Combined rate',combined+'%'],
      ['Rate split',split], ...parts.map(([k,v]) => [k,inr(v)])];
    const note = reason + ' Each component is rounded separately to paise. Check final return rounding.';
    const csvRows = [['RemovePaper',name],...inputs,...flow.rows,['Combined rate (%)',combined],['Rate split',split],
      ...[...amounts,...parts,[name,total]].map(([k,v]) => [k+' (INR)',decimal(v)]),
      ['Check',note],['Scope',scope]];
    return {label:'Estimated '+name, value:inr(total), rows, note, adjusted, csvRows};
  }

  function gstTds(d) {
    const contract = positive(d.contract,'taxable contract value');
    const payment = positive(d.payment,'taxable payment or credit');
    check(payment <= contract,'The payment cannot exceed the taxable value of this contract.');
    const flow = route(d.supplier,d.place);
    const registration = state(d.deductor,'the deductor registration location');
    check(['covered','excluded'].includes(d.coverage),'Confirm Section 51 coverage before estimating GST TDS.');
    let reason = '';
    if (d.coverage === 'excluded') reason = 'You marked this payment as outside Section 51.';
    else if (contract <= 25000000) reason = 'The taxable contract value does not exceed ₹2,50,000.';
    else if (d.supplier !== d.deductor && d.place !== d.deductor) {
      reason = d.supplier === d.place ?
        'Both the supplier and the place of supply are in the same state or UT outside the deductor’s registration.' :
        'Three different states or UTs. This zero estimate follows CBIC SOP 4(g). This is an inter-state supply. Confirm the Section 51(1) proviso and GSTR-7 treatment before deciding against deduction.';
    }
    const base = reason ? 0 : payment;
    return withholding('GST TDS',flow,base,reason ? 0 : 200/flow.heads.length,
      [['Section 51 coverage',d.coverage === 'covered' ? 'Covered' : 'Excluded'],['Deductor registration',registration]],
      [['Taxable contract',contract],['Payment or credit',payment],['Deduction base',base]],
      reason || 'The contract crosses ₹2,50,000. Deduct on this payment or credit only.',
      'Section 51. One domestic payment to a registered supplier. Excludes GST, cess, reverse charge, SEZ transactions, adjustments and prior deductions. Check notified deductors under Section 51(1)(d) and verify eligibility separately.',
      !!reason);
  }

  function gstTcs(d) {
    const month = String(d.month ?? '').trim();
    check(/^\d{4}-(0[1-9]|1[0-2])$/.test(month) && month >= '2024-08',
      'Choose a full month from August 2024 onwards. July 2024 had a rate change.');
    const sales = amount(d.sales,'taxable sales');
    const returns = amount(d.returns,'taxable returns');
    const flow = route(d.supplier,d.place);
    const base = Math.max(0,sales-returns);
    const excess = Math.max(0,returns-sales);
    return withholding('GST TCS',flow,base,50/flow.heads.length,
      [['Supply month',month]],
      [['Taxable sales',sales],['Returns',returns],['Net collection base',base],['Excess returns',excess]],
      excess ? 'Returns exceed sales. Reconcile this seller GSTIN for the month. Do not carry excess returns forward or offset another seller’s sales.' :
        'The operator collects 0.5% of eligible sales after returns for this month.',
      'Section 52. One registered seller GSTIN and one place of supply. Excludes GST, cess, exempt sales, Section 9(5) services, agency arrangements, own sales, SEZ transactions and amendments.',
      excess > 0);
  }

  // Each variant asks for exactly one legally relevant location. A missing address
  // is an explicit choice, distinct from leaving a required state unanswered.
  const recipient = 'Recipient location';
  const rules = {
    movement: ['10(1)(a)','Delivery destination','Use the location where movement ends for delivery to the recipient.'],
    stationary: ['10(1)(c)','Goods at delivery','Use the location of the goods when delivered without movement.'],
    invoice: ['10(1)(ca)','Invoice address','For sales from 1 October 2023, use the invoice address. If billing and delivery differ, use the delivery address recorded on the invoice.','No address on invoice'],
    third: ['10(1)(b)','Third party’s principal place of business','Use only for delivery directed by a third party. For the first supply, use that party’s principal place of business.'],
    assembly: ['10(1)(d)','Installation site','Use the site where the goods are assembled or installed.'],
    loaded: ['10(1)(e)','Boarding point of goods','Use the point where the goods are taken on board for sale on the conveyance.'],
    general: ['12(2)(a)',recipient,'Use the location of the registered recipient receiving this service.'],
    address: ['12(2)(b)','Recipient address on record','Use the recipient’s address in the supplier’s records.','No address on record'],
    property: ['12(3)','Property location','For a service directly related to immovable property or a hotel stay, use the property’s location.'],
    performed: ['12(4)','Service location','For restaurants, catering, grooming, fitness, beauty or health services, use the place where the service is actually performed.'],
    training: ['12(5)(a)',recipient,'Use the registered recipient’s location for training or performance appraisal.'],
    class: ['12(5)(b)','Training location','Use the place of actual training or performance appraisal.'],
    admission: ['12(6)','Event or park location','Use the venue for admission to an event or amusement park.'],
    event: ['12(7)(i)',recipient,'Use the registered recipient’s location for event organisation.'],
    venue: ['12(7)(ii)','Event location','Use the place where the event takes place in India.'],
    freight: ['12(8)(a)',recipient,'Use the registered recipient’s location for goods transport, including courier services.'],
    handover: ['12(8)(b)','Goods handover point','Use the place where the goods are handed over for transport.'],
    passenger: ['12(9)(a)',recipient,'Use the registered recipient’s location for passenger transport.'],
    embark: ['12(9)(b)','Passenger departure point','Use the point of embarkation for this continuous journey. Treat the return as a separate journey.'],
    onboard: ['12(10)','First scheduled departure','Use the first scheduled point of departure of the conveyance for this journey.'],
    insurance: ['12(13)(a)',recipient,'Use the registered insurance recipient’s location.'],
    policy: ['12(13)(b)','Recipient location on record','Use the insurance recipient’s location in the supplier’s records.']
  };
  const cases = new Map([
    ['movement',['Goods with movement','invoice']],
    ['stationary',['Goods without movement','invoice']],
    ['third',['Bill-to / ship-to']],
    ['assembly',['Assembly or installation']],
    ['loaded',['Goods sold on board']],
    ['general',['General service','address']],
    ['property',['Property or hotel stay']],
    ['performed',['Food or personal services']],
    ['training',['Training or appraisal','class']],
    ['admission',['Event or park admission']],
    ['event',['Event organisation','venue']],
    ['freight',['Goods transport or courier','handover']],
    ['passenger',['Passenger transport','embark']],
    ['onboard',['Service on board']],
    ['insurance',['Insurance','policy']]
  ]);
  function variant(d) {
    const [,alternate] = cases.get(d.category);
    return rules[alternate && d.registration==='unregistered' ? alternate : d.category];
  }
  function placeOfSupply(d) {
    check(cases.has(d.category),'Choose the type of supply.');
    const [type,alternate] = cases.get(d.category);
    if (alternate) check(['registered','unregistered'].includes(d.registration),'Choose the recipient’s GST registration status.');
    const [section,label,reason,missing] = variant(d);
    const fallback = missing && d.location === 'absent';
    const from = state(d.supplier,'the supplier location');
    const selected = fallback ? missing : state(d.location,'the relevant state or UT');
    const place = fallback ? d.supplier : d.location;
    const flow = route(d.supplier,place);
    const subclause = section === '12(2)(b)' ? (fallback ? '(ii)' : '(i)') : '';
    const law = 'IGST Act · Section '+section+subclause;
    const note = fallback ? selected + '. The place of supply is the supplier’s location in '+from+'.' :
      from === selected ? 'The supplier and place of supply are both in '+from+'.' :
      'The supplier is in '+from+' and the place of supply is in '+selected+'.';
    const status = alternate ? [['Recipient',d.registration === 'registered' ? 'Registered' : 'Unregistered']] : [];
    const rows = [['Supply type',flow.nature],['Tax heads',flow.heads.join(' + ')],['Supplier location',from],[label,selected],['Rule',law]];
    const value = states.get(place);
    const dateLimit = section === '10(1)(ca)' ? ' Invoice rule applies from 1 October 2023.' : '';
    return {label:'Place of supply',value,rows,note,adjusted:!!fallback,
      csvRows:[['RemovePaper','GST place of supply'],['Transaction',type],...status,['Place of supply',value],...rows,
        ['Location rule',fallback ? 'Use the supplier’s location when no address is recorded.' : reason],['Reason',note],['Scope','Ordinary domestic taxable supply only. Excludes SEZs, imports, exports, territorial waters, cross-border services and multi-state allocation.'+dateLimit]]};
  }

  function configurePlace(form) {
    const {category,registration,location} = form.elements;
    const item = cases.get(category.value);
    const needsStatus = !!item?.[1];
    registration.disabled = registration.closest('label').hidden = !needsStatus;
    const ready = item && (!needsStatus || registration.value);
    const rule = ready && variant({category:category.value,registration:registration.value});
    location.disabled = location.closest('label').hidden = !rule;
    // Two different goods categories share the unregistered invoice rule.
    // A new transaction must not inherit the previous address or its absence.
    const context = rule ? category.value + '/' + rule[0] : '';
    if (location.dataset.context !== context) {
      location.querySelector('[value="absent"]')?.remove();
      if (rule?.[3]) location.add(new Option(rule[3],'absent'),1);
      location.value = '';
      location.dataset.context = context;
    }
    if (!rule) return;
    const [section,label,reason] = rule;
    document.getElementById('location-label').textContent = label;
    document.getElementById('location-help').textContent = location.value === 'absent' ?
      (section === '10(1)(ca)' ? 'For sales from 1 October 2023, a state name on the invoice counts as an address. Check the invoice before choosing this option.' :
        'Use this option only if the supplier has no recipient address on record.') : reason;
  }
  function reset(form,clear) {
    if (clear && form.elements.coverage) form.elements.coverage.value = 'unknown';
    for (const select of form.querySelectorAll('select[data-state]')) {
      if (select.options.length === 1) {
        for (const [code,name] of states) select.add(new Option(name,code));
      }
    }
    const category = form.elements.category;
    if (category) {
      if (category.options.length === 1) {
        for (const title of ['Goods','Services']) {
          const group = document.createElement('optgroup');
          group.label = title;
          for (const [key,[name]] of cases) {
            if (rules[key][0].startsWith(title==='Goods'?'10':'12')) group.append(new Option(name,key));
          }
          category.append(group);
        }
      }
      category.value = clear ? '' : 'movement';
      if (clear) form.elements.registration.value = '';
      configurePlace(form);
    }
    for (const select of form.querySelectorAll('select[data-state]')) select.value = clear ? '' : select.dataset.state;
  }
  return {gstTds,gstTcs,placeOfSupply,configurePlace,reset};
})();

if (typeof module !== 'undefined') module.exports = GSTSupply;
