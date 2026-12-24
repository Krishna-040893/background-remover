'use strict';

const Meetings=(()=>{
  const day=86400000;
  const displayDate=new Intl.DateTimeFormat('en-GB',{day:'numeric',month:'short',year:'numeric',timeZone:'UTC'});
  const iso=time=>new Date(time).toISOString().slice(0,10);
  const pretty=value=>typeof value==='number'?value.toLocaleString('en-IN'):
    /^\d{4}-\d\d-\d\d$/.test(value)?displayDate.format(new Date(value)):value;
  const days=n=>pretty(n)+(n===1?' day':' days');
  const clean=value=>String(value??'').trim();
  function check(condition,message) {
    if (!condition) throw Error(message);
  }
  function date(value,label,lastYear=9998) {
    const time=Date.parse(value+'T00:00:00Z');
    check(/^\d{4}-\d\d-\d\d$/.test(value) && Number.isFinite(time) && iso(time)===value &&
      value>='1901-01-01' && value<=lastYear+'-12-31','Choose a valid '+label+' between 1901 and '+lastYear+'.');
    return time;
  }
  function monthsAfter(time,count) {
    const d=new Date(time), y=d.getUTCFullYear(), m=d.getUTCMonth()+count;
    const last=new Date(Date.UTC(y,m+1,0)).getUTCDate();
    return Date.UTC(y,m,Math.min(last,d.getUTCDate()));
  }
  function agm({cycle,year,previous,proposed}) {
    year=clean(year);
    previous=clean(previous);
    proposed=clean(proposed);
    check(['first','later'].includes(cycle),'Choose which AGM you are planning.');
    check(/^\d{4}$/.test(year) && +year>=1902 && +year<=9998,'Enter a financial year ending between 1902 and 9998.');
    const first=cycle==='first', close=Date.UTC(+year,2,31);
    const limit=monthsAfter(close,first?9:6);
    const rows=[['AGM',first?'First':'Subsequent'],['Financial year end',iso(close)],
      [first?'Nine months from close':'Six months from close',iso(limit)]];
    let deadline=limit, verdict='First AGM · nine months from close', checkCycle=false;
    if (!first) {
      const last=date(previous,'previous AGM date');
      check(new Date(last).getUTCFullYear()===+year-1,'For this standard cycle the previous AGM must be in '+(+year-1)+'. Check delayed or missed meetings separately.');
      checkCycle=new Date(last).getUTCMonth()<3;
      const gap=monthsAfter(last,15);
      deadline=Math.min(limit,gap);
      verdict=gap<limit?'The 15-month gap sets the earlier limit.':
        gap===limit?'Both limits fall on the same day.':'The six-month limit comes first.';
      rows.push(['Previous AGM',previous],['15 months from previous AGM',iso(gap)]);
    }
    let warning=false;
    if (proposed) {
      const meeting=date(proposed,'proposed AGM date');
      check(meeting>close,'Choose a proposed AGM after the financial year closes.');
      const margin=(deadline-meeting)/day;
      warning=margin<0;
      verdict=margin===0?'Proposed AGM falls on the deadline.':days(Math.abs(margin))+(warning?' past the deadline':' before the deadline');
      rows.push(['Proposed AGM',proposed]);
    }
    if (checkCycle) verdict+=' Check the cycle before relying on this date. The previous AGM falls on or before the prior 31 March close.';
    return {rows,value:iso(deadline),verdict,warning:warning || checkCycle,
      rule:first?'Section 96 · Count nine months from the first financial year end.':
        'Section 96 · Use the earlier of six months from year-end and 15 months from the previous AGM.',
      scope:'Standard 31 March cycle. Check holidays, extensions and special rules separately.'};
  }
  function notice({meeting,delivery,period,sent}) {
    meeting=clean(meeting);
    sent=clean(sent);
    period=clean(period);
    const when=date(meeting,'meeting date');
    check(['electronic','post'].includes(delivery),'Choose a delivery method.');
    check(/^\d{1,3}$/.test(period) && +period>=21,'Enter 21 to 999 whole clear days. Check Section 8 and other exceptions separately.');
    const postal=delivery==='post', service=postal?2:0;
    // Exclude both endpoints. The gap between dates is one more than the intervening days.
    const lead=+period+service+1, latest=when-lead*day;
    check(latest>=Date.UTC(1901,0,1),'Choose a later meeting date. The dispatch date is before 1901.');
    const rows=[['Meeting date',meeting],['Delivery',postal?'Post or courier':'Electronic'],
      ['Clear days required',+period],['Extra days for service',service],['Minimum lead time (days)',lead]];
    let verdict='Send at least '+days(lead)+' before the meeting.', warning=false;
    if (sent) {
      const dispatch=date(sent,'dispatch date');
      check(dispatch<when,'Choose a dispatch date before the meeting.');
      const margin=(latest-dispatch)/day;
      const earliest=dispatch+lead*day;
      check(earliest<Date.UTC(10000,0,1),'The earliest meeting would fall after year 9999.');
      rows.push(['Dispatch date',sent],['Intervening days',(when-dispatch)/day-1],['Earliest meeting',iso(earliest)]);
      warning=margin<0;
      verdict=margin===0?'Exactly enough notice under this rule.':days(Math.abs(margin))+(warning?' short of the required notice':' to spare');
    }
    return {rows,value:iso(latest),verdict,warning,
      rule:'Section 101 and SS-2 · Exclude both dispatch and meeting dates.'+(postal?' Allow two extra days for service.':''),
      scope:'Standard AGM or EGM. Check Section 8, the articles, other exceptions and any shorter notice consent separately.'};
  }
  function roc({held,accounts,annual}) {
    held=clean(held);
    const start=date(held,'actual AGM date');
    const rows=[['AGM held',held]];
    let checked=0, late=0;
    function filing(label,period,entry) {
      const deadline=start+period*day;
      const value=clean(entry);
      if (value) {
        const filed=date(value,label+' filing date',9999);
        check(filed>=start,'The '+label+' filing date cannot precede the AGM.');
        const gap=(filed-deadline)/day;
        checked++;
        if (gap>0) late++;
        rows.push([label+' filing',value],[label+' timing',gap===0?'On deadline':
          days(Math.abs(gap))+(gap>0?' late':' early')]);
      }
      return iso(deadline);
    }
    const value=filing('AOC-4',30,accounts);
    const second=filing('MGT-7 / 7A',60,annual);
    const verdict=late===2?'Both dates are past their standard deadlines.':
      late===1?'One date is past its standard deadline.':
      checked===2?'Both dates fall within the standard periods.':
      checked===1?'One date checked and within the standard period.':'Enter either filing date to check timing.';
    return {rows,value,second,verdict,warning:late>0,
      rule:'Count from the day after the AGM. Allow 30 calendar days for financial statements and 60 for the annual return.',
      scope:'Accounts adopted at an on-time AGM. Excludes OPCs, Producer Companies, adjournments, extensions, holiday adjustments and fees. Late AGMs can have an earlier fee reference. Check Circular 05/2026 separately for FY 2025–26.'};
  }
  // Fee relief changes the amount payable, never the date used to count delay.
  const annualForms=[
    ['AOC-4',30,'2026-12-31'],['MGT-7',60,'2027-01-31'],['MGT-7A',60,'2027-01-31']
  ];
  const capitalBands=[
    ['none','No share capital',200],['under1','Below ₹1 lakh',200],
    ['1to5','₹1 lakh to below ₹5 lakh',300],['5to25','₹5 lakh to below ₹25 lakh',400],
    ['25to100','₹25 lakh to below ₹1 crore',500],['100plus','₹1 crore or more',600]
  ];
  function fees({documentType,band,basis,agmDue,held,filed}) {
    agmDue=clean(agmDue);
    held=clean(held);
    filed=clean(filed);
    const form=annualForms.find(([name])=>name===documentType);
    const capital=capitalBands.find(([id])=>id===band);
    check(form && capital,'Choose a filing form and nominal share capital band.');
    check(['fy26','standard'].includes(basis),'Choose the fee basis.');
    const relief=basis==='fy26';
    const limit=date(agmDue,'applicable AGM deadline'), actual=date(held,'actual AGM date');
    const end=date(filed,'filing date',9999);
    const start=Math.min(actual,limit), due=start+form[1]*day;
    check(!relief || (agmDue>='2026-04-01' && agmDue<='2026-12-31' && held>='2026-04-01'),
      'For FY 2025–26, check the AGM deadline (April to December 2026) and meeting date. For other years select Standard rates only.');
    check(due>Date.UTC(2018,5,30),'The standard filing deadline must be after 30 June 2018.');
    check(end>=actual,'The filing date cannot precede the actual AGM.');
    const delay=Math.max(0,(end-due)/day);
    const extendsWindow=relief && iso(due)<form[2];
    const waived=extendsWindow && filed<=form[2] && delay>0;
    const additional=waived?0:delay*100;
    const rows=[['Form',documentType],['Nominal capital',capital[1]],['AGM deadline',agmDue],['AGM held',held],
      ['Fee reference date',iso(start)],['Filing period (days)',form[1]],
      ['Standard due date',iso(due)],['Filing date',filed],['Days past due',delay],
      ['Fee basis',relief?'FY 2025–26 · 05/2026':'Standard only']];
    if (extendsWindow) rows.push(['Relief through',form[2]]);
    rows.push(['Normal fee (INR)',capital[2]],['Additional fee (INR)',additional]);
    const late=actual>limit;
    const timing=waived?'Additional fee waived under Circular 05/2026.':
      delay?days(delay)+' charged from the original deadline.':'Filing within the standard period.';
    const verdict=(late?'Late AGM. The AGM deadline sets the fee reference. ':'')+timing;
    const policy=!relief?'This estimate ignores all waivers and special schemes.':
      extendsWindow?'After the relief window, the full delay counts.':'The circular does not extend this filing deadline.';
    return {rows,value:capital[2]+additional,verdict,warning:late || additional>0,
      rule:'Count '+form[1]+' days from the earlier of the AGM date and its deadline. Additional fee of ₹100 per day of delay. '+policy,
      scope:'One form with accounts adopted at the AGM. Include any approved extension in the AGM deadline. Excludes OPCs, Producer Companies, adjournments, penalties, portal oversight days and other concessions. Verify the MCA challan.'};
  }
  function adt({held,filed}) {
    held=clean(held);
    filed=clean(filed);
    const start=date(held,'appointment AGM date');
    const target=start+14*day, comparison=start+15*day;
    const rows=[['Appointment AGM',held],['15 days after AGM',iso(comparison)]];
    let verdict='Plan for the earlier MCA fee reference.',warning=false;
    if (filed) {
      const end=date(filed,'filing date',9999);
      check(end>=start,'The filing date cannot precede the appointment AGM.');
      const difference=(end-target)/day;
      warning=difference>0;
      verdict=difference===0?'On the MCA fee reference date.':
        days(Math.abs(difference))+(warning?' past the MCA fee reference. Check additional fees.':' before the MCA fee reference.');
      rows.push(['Filing date',filed]);
    }
    return {rows,value:iso(target),verdict,warning,
      rule:'Section 139(1) specifies 15 days. The MCA kit uses the appointment date plus 14 days for fee calculations.',
      scope:'Standard AGM appointment or reappointment only. Verify portal timing. Excludes first auditors, casual vacancies, IFSC and government appointments.'};
  }
  function mgt({resolution,ballot,agreement,regime,filed}) {
    filed=clean(filed);
    check(['standard','ifsc'].includes(regime),'Choose the applicable company rule.');
    const period=regime==='ifsc'?60:30;
    const events=[['Resolution passed',clean(resolution)],['Postal ballot passed',clean(ballot)],['Agreement made',clean(agreement)]]
      .filter(([,value])=>value);
    check(events.length,'Enter at least one resolution, postal ballot or agreement date.');
    const times=events.map(([name,value])=>date(value,name.toLowerCase()+' date'));
    const start=Math.min(...times), last=Math.max(...times), deadline=start+period*day;
    const rows=[['Company rule',regime==='ifsc'?'Specified IFSC':'Standard'],...events,
      ['Earliest event',iso(start)],['Period (days)',period]];
    let warning=last>deadline;
    let verdict=warning?'The events span more than one filing window. Check separate filings.':
      'Count '+period+' days from the earliest event.';
    if (filed) {
      const end=date(filed,'filing date',9999);
      check(end>=last,'The filing date cannot precede any entered event.');
      const gap=(end-deadline)/day;
      warning=gap>0;
      verdict=gap===0?'On the deadline.':days(Math.abs(gap))+(warning?' past the deadline.':' before the deadline.');
      if (warning && start!==last) verdict+=' Check separate filings for each event date.';
      rows.push(['Filing date',filed]);
    }
    return {rows,value:iso(deadline),verdict,warning,
      rule:'Section 117 · Use the earliest applicable event. File separately for each event date if the filing falls outside the window.',
      scope:'Timing only. Verify reportability, exemptions, company status and whether the events may be filed together.'};
  }
  function votes(text,label) {
    const raw=clean(text), n=Number(raw.replaceAll(',',''));
    check(/^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})+,\d{3})$/.test(raw) && n<=999999999999,
      'Enter '+label+' as a whole number from 0 to 9,99,99,99,99,999.');
    return n;
  }
  function voting({resolution,favour,against,abstain}) {
    check(['ordinary','special'].includes(resolution),'Choose a resolution type.');
    const yes=votes(favour,'votes in favour'), no=votes(against,'votes against'), total=yes+no;
    check(total>0,'Enter at least one valid vote in favour or against. Abstentions alone give no result.');
    const special=resolution==='special';
    const ordinaryMin=Math.floor(total/2)+1, specialMin=Math.ceil(3*total/4);
    const value=special?specialMin:ordinaryMin, short=Math.max(0,value-yes);
    const rows=[['Resolution',special?'Special':'Ordinary'],['Votes in favour',yes],['Votes against',no],
      ['Abstentions excluded',clean(abstain)?votes(abstain,'abstentions'):'Not entered'],['Valid votes cast',total],
      ['Ordinary minimum',ordinaryMin],['Special minimum',specialMin],['Shortfall at fixed total',short],
      ['New votes needed if opposition stays fixed',Math.max(0,(special?3*no:no+1)-yes)]];
    return {rows,value,warning:short>0,verdict:short?pretty(short)+(short===1?' vote short':' votes short')+' at this total':'Vote threshold met',
      rule:special?'Section 114(2) · Votes in favour must be at least three times votes against.':
        'Section 114(1) · Votes in favour must exceed votes against.',
      scope:'Fixed valid vote total. Check entitlement, quorum, notice and resolution type separately.'};
  }
  return {agm,notice,roc,fees,adt,mgt,voting,pretty};
})();

if (typeof module!=='undefined') module.exports=Meetings;
else {
  const $=id=>document.getElementById(id);
  const form=$('inputs'),tool=document.body.dataset.tool;
  const dates=[...form.querySelectorAll('input[type=date]')];
  const incomplete=()=>dates.find(field=>!field.disabled && field.validity.badInput);
  const secondValue=$('second-value');
  let badDate;
  function update() {
    if (tool==='agm') {
      const first=$('cycle').value==='first';
      $('previous').disabled=first;
      $('previous-field').hidden=first;
      $('year-field').classList.toggle('wide',first);
    }
    badDate=incomplete();
    $('breakdown').replaceChildren();
    try {
      const fields=[...form.elements].filter(field=>!field.disabled);
      if (badDate) {
        const label=badDate.labels[0].querySelector('span').textContent.replace(/^[A-Z](?=[a-z])/,c=>c.toLowerCase());
        const eventDate=tool==='mgt' && badDate.id!=='filed';
        const otherEvent=eventDate && dates.some(field=>field.id!=='filed' && field!==badDate && field.value);
        const hint=eventDate?(otherEvent?' or clear this field.':'. Enter at least one complete event date.'):
          badDate.required?'.':' or clear the optional field.';
        throw Error('Complete the '+label.replace(' (optional)','')+hint);
      }
      const {rows,value,second,verdict,warning,rule,scope}=Meetings[tool](Object.fromEntries(fields.map(f=>[f.id,f.value])));
      $('problem').hidden=true;
      $('value').textContent=(tool==='fees'?'₹':'')+Meetings.pretty(value);
      if (secondValue) secondValue.textContent=Meetings.pretty(second);
      $('verdict').textContent=verdict;
      $('verdict').classList.toggle('mismatch',warning);
      for (const [key,data] of rows) {
        const dt=document.createElement('dt'),dd=document.createElement('dd');
        dt.textContent=key;
        dd.textContent=Meetings.pretty(data);
        $('breakdown').append(dt,dd);
      }
      $('explanation').textContent=rule;
      $('download').disabled=false;
      return [['RemovePaper',document.querySelector('h1').textContent],...rows,
        [$('metric').textContent,value],...(secondValue?[[$('second-metric').textContent,second]]:[]),
        ['Check',verdict],['Rule',rule],['Scope',scope]];
    } catch (err) {
      $('download').disabled=true;
      $('value').textContent='—';
      if (secondValue) secondValue.textContent='—';
      $('verdict').textContent=$('explanation').textContent='';
      $('verdict').classList.remove('mismatch');
      $('problem').textContent=err.message;
      $('problem').hidden=false;
    }
  }
  form.oninput=form.onchange=update;
  // Blank and partially typed dates both serialize as ''. Edge can change
  // badInput without firing input/change in either direction.
  function checkDate(event) {
    if (event.target.type==='date' && incomplete()!==badDate) update();
  }
  form.addEventListener('keyup',checkDate);
  form.addEventListener('focusout',checkDate);
  $('download').onclick=()=>{
    const csv=update();
    if (csv) SheetIO.download(tool+'-check.csv',SheetIO.csv(csv));
  };
  form.onsubmit=event=>event.preventDefault();
  $('example').onclick=()=>{ form.reset(); update(); };
  $('clear').onclick=()=>{
    for (const field of form.querySelectorAll('input')) field.value=field.id==='period'?'21':'';
    update();
    form.querySelector('input:enabled').focus();
  };
  update();
}
