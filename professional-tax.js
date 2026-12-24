'use strict';

const ProfessionalTax = (() => {
  const {amount, inr, check} = typeof module === 'undefined' ? Calculations : require('./calculations.js');
  const months = ['Apr 2026','May 2026','Jun 2026','Jul 2026','Aug 2026','Sep 2026',
    'Oct 2026','Nov 2026','Dec 2026','Jan 2027','Feb 2027','Mar 2027'];
  const states = new Map([['KA','Karnataka'],['MH','Maharashtra'],['TS','Telangana'],['GJ','Gujarat']]);
  // Inclusive upper limits in whole rupees, followed by ordinary and February PT.
  const higher = [Infinity,200,300,'Above ₹10,000'];
  const slabs = {
    KA:[[24999,0,0,'Below ₹25,000'],[Infinity,200,300,'₹25,000 or more']],
    men:[[7500,0,0,'Up to ₹7,500'],[10000,175,175,'₹7,501 to ₹10,000'],higher],
    women:[[25000,0,0,'Up to ₹25,000'],[Infinity,200,300,'Above ₹25,000']],
    TS:[[15000,0,0,'Up to ₹15,000'],[20000,150,150,'₹15,001 to ₹20,000'],[Infinity,200,200,'Above ₹20,000']],
    GJ:[[12000,0,0,'Up to ₹12,000'],[Infinity,200,200,'Above ₹12,000']]
  };
  function pay(input, label) {
    const paise = amount(input,label);
    check(paise % 100 === 0,'Enter '+label+' in whole rupees.');
    return paise / 100;
  }
  function professionalTax(d) {
    check(states.has(d.state),'Choose the applicable payroll state.');
    const mh = d.state === 'MH';
    if (mh) check(['men','women'].includes(d.band),'Choose the applicable Maharashtra schedule.');
    check(months.includes(d.period),'Choose a pay month in FY 2026–27.');
    const regular = pay(d.salary,'regular monthly pay');
    const rates = slabs[mh ? d.band : d.state];
    const schedule = months.map((month,i) => {
      const replacement = String(d['pay'+i] ?? '').trim();
      const salary = replacement ? pay(replacement,'pay for '+month) : regular;
      const [,normal,feb,band] = rates.find(([limit]) => salary <= limit);
      return [month,salary*100,band,(i===10 ? feb : normal)*100];
    });
    const selected = schedule[months.indexOf(d.period)];
    const annual = schedule.reduce((sum,row) => sum+row[3],0);
    const state = states.get(d.state);
    const location = mh ? state + (d.band==='women' ? ' · Women' : ' · Men') : state;
    const [,ordinary,february] = rates.find(([limit]) => selected[1]/100 <= limit);
    let rule = ordinary!==february ? 'At this pay, February is ₹300 and other months are ₹200.' :
      ordinary ? 'At this pay, the monthly rate is ₹'+ordinary+', including February.' :
      'The selected month’s pay falls in the zero-tax slab.';
    if (d.state==='GJ') rule += ' Applies only where the Gujarat State Government is the designated authority.';
    const rows = [['Payroll schedule',location],['Pay for '+d.period,inr(selected[1])],['Monthly slab',selected[2]],
      ['February 2027 PT',inr(schedule[10][3])],['FY 2026–27 PT',inr(annual)]];
    const headings = ['Month','Pay for PT','Monthly slab','Professional tax'];
    const csvRows = [['RemovePaper','Professional tax calculator'],['Financial year','2026-27'],
      ['Payroll schedule',location],['Selected month',d.period],['Selected PT (INR)',selected[3]/100],
      ['Annual PT (INR)',annual/100],['Rule',rule],['Scope','One employee, one state, full months, whole rupees. Check exemptions and local rules separately.'],
      [],['Month','Pay for PT (INR)','Monthly slab','Professional tax (INR)'],
      ...schedule.map(([month,salary,band,tax])=>[month,salary/100,band,tax/100])];
    return {label:'Professional tax · '+d.period,value:inr(selected[3]),rows,note:rule,schedule,headings,csvRows};
  }
  function configure(form) {
    const {state,band} = form.elements;
    band.disabled = band.closest('label').hidden = state.value !== 'MH';
    if (band.disabled) band.value = '';
    document.getElementById('gujarat').hidden = state.value !== 'GJ';
    const count = [...form.querySelectorAll('#changes input')].filter(input=>input.value.trim()).length;
    document.getElementById('change-count').textContent = count ? ' · '+count+' entered' : '';
  }
  return {professionalTax,configure};
})();

if (typeof module !== 'undefined') module.exports = ProfessionalTax;
