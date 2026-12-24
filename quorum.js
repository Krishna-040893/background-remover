'use strict';

const Quorum = (() => {
  const format = n=>n.toLocaleString('en-IN');
  function count(input,label,min,optional=false) {
    const raw=String(input??'').trim();
    if (optional && !raw) return null;
    const value=Number(raw.replaceAll(',',''));
    if (!/^(?:\d+|[1-9]\d{0,2}(?:,\d{3})+|[1-9]\d?(?:,\d{2})+,\d{3})$/.test(raw) ||
        value<min || value>999999999)
      throw Error('Enter '+label+' as a whole number from '+min+' to 99,99,99,999.');
    return value;
  }

  function calculate(input) {
    const {meeting}=input;
    if (!['board','private','public'].includes(meeting)) throw Error('Choose the meeting type.');
    const board=meeting==='board';
    const total=count(input.total,board?'board seats':'the number of members',2);
    const vacant=board?count(input.vacant,'vacant seats',0):0;
    if (vacant>total) throw Error('Vacant seats cannot exceed board seats.');
    const strength=total-vacant;
    const unit=board?'director':'member';
    if (strength<2) throw Error('This standard check requires at least two directors in office. Check the vacancies and any special rules.');
    const present=count(input.present,'attendance',0,true);
    if (present!==null && present>strength) throw Error('Attendance cannot exceed '+format(strength)+' '+unit+'s.');
    const articles=count(input.articles,'the minimum in the articles',1,true);
    let minimum,rule;
    if (board) {
      minimum=Math.max(2,Math.ceil(strength/3));
      rule='Section 174(1) · One third of '+format(strength)+' rounds up to '+format(Math.ceil(strength/3))+'. At least two directors are required.';
    } else if (meeting==='private') {
      minimum=2;
      rule='Section 103(1) · The standard private company count is two members personally present.';
    } else {
      minimum=total<=1000?5:total<=5000?15:30;
      const band=total<=1000?'up to 1,000':total<=5000?'1,001 to 5,000':'more than 5,000';
      rule='Section 103(1) · Public companies with '+band+' members need '+minimum+' members personally present.';
    }
    if (articles!==null && articles<minimum)
      throw Error('The standard minimum is '+format(minimum)+'. A lower provision needs a separate review.');
    const required=articles??minimum;
    if (required>minimum) rule+=' The higher minimum of '+format(required)+' in the articles applies.';
    const impossible=required>strength;
    const short=present===null || impossible?null:Math.max(0,required-present);
    const verdict=impossible?'The minimum exceeds the available '+unit+'s. Check the count and applicable rules.'
      :present===null?'Planning only. Attendance has yet to be entered.'
      :short===0?'Attendance meets the minimum count.'
      :format(short)+' more '+unit+(short===1?'':'s')+' needed.';
    const rows=[
      [board?'Directors in office':'Total members',strength],
      ['Standard minimum',minimum],['Minimum in articles',articles??'Not supplied'],
      ['Eligible attendance',present??'Not supplied'],['Shortfall',impossible?'Not achievable':short??'Not assessed']
    ];
    const scope=board?'Standard board rule only. Check special rules and director interests for each item.'
      :'Exclude proxies. Check corporate authorisations, permitted remote attendance and the articles. At least two individuals must attend.';
    const csv=[['RemovePaper','Meeting quorum calculator'],
      ['Meeting',board?'Board meeting':meeting==='private'?'Private company general meeting':'Public company general meeting'],
      ...(board?[['Board seats',total],['Vacant seats',vacant]]:[]),...rows,
      ['Minimum attendance',required],['Attendance check',verdict],['Companies Act, 2013',rule],['Scope',scope],
      ['Limit','Excludes adjourned meetings and company-specific exceptions. Headcount alone cannot establish meeting validity.']];
    return {required,unit,verdict,rows,rule,scope,short,present,impossible,csv};
  }
  return {calculate,format};
})();

if (typeof module!=='undefined') module.exports=Quorum;
else {
  const $=id=>document.getElementById(id);
  const fields=['total','vacant','present','articles'];
  const examples={board:['10','2','2',''],private:['45','','2',''],public:['1200','','12','']};
  const saved=new Map();
  let mode=$('meeting').value;
  const inputs=()=>fields.map(id=>$(id).value);
  function render() {
    $('breakdown').replaceChildren();
    $('attendance').hidden=true;
    $('download').disabled=true;
    $('download').onclick=null;
    $('verdict').textContent=$('explanation').textContent='';
    $('verdict').classList.remove('mismatch');
    $('value').textContent='—';
    let result;
    try {
      result=Quorum.calculate({meeting:mode,...Object.fromEntries(fields.map(id=>[id,$(id).value]))});
    } catch (err) {
      $('problem').textContent=err.message;
      $('problem').hidden=false;
      return;
    }
    $('problem').hidden=true;
    const {required,unit,verdict,rows,rule,short,present,impossible,csv}=result;
    $('value').textContent=Quorum.format(required)+' '+unit+'s';
    $('verdict').textContent=verdict;
    $('verdict').classList.toggle('mismatch',impossible || short>0);
    if (short!==null) {
      $('attendance').hidden=false;
      $('attendance').firstElementChild.style.width=(required-short)*100/required+'%';
      $('attendance').lastElementChild.style.width=short*100/required+'%';
    }
    for (const [label,value] of rows) {
      const dt=document.createElement('dt'),dd=document.createElement('dd');
      dt.textContent=label;
      dd.textContent=typeof value==='number'?Quorum.format(value):value;
      $('breakdown').append(dt,dd);
    }
    $('explanation').textContent=rule;
    $('download').disabled=false;
    $('download').onclick=()=>SheetIO.download('meeting-quorum.csv',SheetIO.csv(csv));
  }
  function load(values) {
    const board=mode==='board';
    $('vacancy-field').hidden=!board;
    $('vacant').disabled=!board;
    $('total-field').classList.toggle('wide',!board);
    $('total-label').textContent=board?'Board seats':'Total members';
    $('total-help').textContent=board?'Include vacant seats in this count.':'Use the membership on the meeting date.';
    $('present-label').textContent=board?'Directors present':'Members present';
    $('present-help').textContent=board?'Include eligible video attendees. Leave blank to plan ahead.':'Count eligible members personally present, including duly authorised corporate representatives. Exclude proxies.';
    $('scope').textContent=board?'Use the ordinary board rule only. Check director interests separately for each item.'
      :'At least two individuals must attend. Count remote participants only when the applicable meeting rules allow it. '+
      (mode==='private'?'Check the private company’s articles.':'Check any extra requirements for listed companies.');
    fields.forEach((id,i)=>$(id).value=values[i]);
    render();
  }
  $('meeting').onchange=()=>{
    saved.set(mode,inputs());
    mode=$('meeting').value;
    load(saved.get(mode)??examples[mode]);
  };
  $('inputs').oninput=event=>{ if (event.target!==$('meeting')) render(); };
  $('inputs').onsubmit=event=>event.preventDefault();
  $('example').onclick=()=>load(examples[mode]);
  $('clear').onclick=()=>{
    saved.clear();
    load(['',mode==='board'?'0':'','','']);
    $('total').focus();
  };
  load(examples[mode]);
}
