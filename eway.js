'use strict';

const EWay = (() => {
  const day = 86400000;
  const iso = time => new Date(time).toISOString().slice(0, 10);
  const categories = new Map([
    ['regular', ['Regular cargo', 200]],
    ['odc', ['Over-dimensional cargo', 20]],
    ['ship', ['Multimodal with a ship leg', 20]]
  ]);

  // Keep the entered Indian calendar dates unchanged in every browser time zone.
  function date(text, label, lastYear) {
    const time = Date.parse(text + 'T00:00:00Z');
    if (!/^\d{4}-\d\d-\d\d$/.test(text) || !Number.isFinite(time) || iso(time) !== text ||
        text < '2021-01-01' || text > lastYear + '-12-31') {
      throw Error('Choose a valid ' + label + ' from 2021 to ' + lastYear + '.');
    }
    return time;
  }

  function calculate({generated, distance, cargo, arrival = ''}) {
    const start = date(generated, 'generation date', 9998);
    const raw = String(distance).trim();
    if (!/^(?:\d{1,4}|[1-9],\d{3})$/.test(raw) || /^0+$/.test(raw)) {
      throw Error('Enter a whole distance from 1 to 9,999 km.');
    }
    const km = Number(raw.replace(',', ''));
    if (!categories.has(cargo)) throw Error('Choose the shipment type.');
    const [label, perDay] = categories.get(cargo);
    const days = Math.ceil(km / perDay);
    // The first day ends at the end of the day following generation.
    const end = start + days * day;
    if (end > Date.UTC(9999, 11, 31)) throw Error('The expiry falls beyond the supported year 9999.');
    const expiry = iso(end);
    const rows = [['Generation date (IST)', generated], ['Shipment', label], ['Distance (km)', km],
      ['Kilometres per day', perDay], ['Validity days', days]];
    let verdict = 'Valid through the end of this date (IST).';
    let late = false;
    if (arrival) {
      const time = date(arrival, 'arrival date', 9999);
      if (time < start) throw Error('Arrival cannot be before the generation date.');
      rows.push(['Planned arrival (IST)', arrival]);
      const delta = (time - end) / day;
      late = delta > 0;
      verdict = delta === 0 ? 'Arrival is on the last valid day.' :
        'Arrival is ' + Math.abs(delta) + (Math.abs(delta) === 1 ? ' day ' : ' days ') +
        (late ? 'after expiry.' : 'before expiry.');
    }
    const rule = 'Rule 138(10) allows one day for every ' + perDay + ' km or part of that distance.';
    return {expiry, rows, verdict, late, rule};
  }
  return {calculate};
})();

if (typeof module !== 'undefined') module.exports = EWay;
else {
  const $ = id => document.getElementById(id);
  const form = $('inputs');
  const fmt = new Intl.DateTimeFormat('en-GB', {day:'numeric', month:'short', year:'numeric', timeZone:'UTC'});
  const display = value => /^\d{4}-\d\d-\d\d$/.test(value) ? fmt.format(new Date(value)) :
    typeof value === 'number' ? value.toLocaleString('en-IN') : value;
  const partial = () => $('generated').validity.badInput ? 'generated' :
    $('arrival').validity.badInput ? 'arrival' : '';
  let incomplete;
  function update() {
    incomplete = partial();
    $('breakdown').replaceChildren();
    $('verdict').classList.remove('mismatch');
    try {
      if (incomplete === 'generated') throw Error('Complete the generation date.');
      if (incomplete === 'arrival') throw Error('Complete the planned arrival date or clear it.');
      const {expiry, rows, verdict, late, rule} = EWay.calculate(Object.fromEntries(new FormData(form)));
      $('problem').hidden = true;
      $('value').textContent = display(expiry);
      $('verdict').textContent = verdict;
      $('verdict').classList.toggle('mismatch', late);
      for (const [name, value] of rows) {
        const dt = document.createElement('dt'), dd = document.createElement('dd');
        dt.textContent = name;
        dd.textContent = display(value);
        $('breakdown').append(dt, dd);
      }
      $('explanation').textContent = rule;
      $('download').disabled = false;
      return [['RemovePaper', 'E-way bill validity calculator'], ...rows,
        ['Valid through (end of day IST)', expiry], ['Arrival check', verdict], ['Rule', rule],
        ['Scope', 'Original validity only. Verify the bill on the portal. Extensions and special relief excluded.']];
    } catch (error) {
      $('download').disabled = true;
      $('value').textContent = '—';
      $('verdict').textContent = $('explanation').textContent = '';
      $('problem').textContent = error.message;
      $('problem').hidden = false;
    }
  }
  form.oninput = form.onchange = update;
  form.onsubmit = event => event.preventDefault();
  // A partly entered optional date and a blank one can both serialize as empty.
  for (const event of ['keyup', 'focusout']) {
    form.addEventListener(event, () => { if (partial() !== incomplete) update(); });
  }
  $('download').onclick = () => {
    const rows = update();
    if (rows) SheetIO.download('e-way-bill-validity.csv', SheetIO.csv(rows));
  };
  $('example').onclick = () => { form.reset(); update(); };
  $('clear').onclick = () => {
    form.reset();
    for (const input of form.querySelectorAll('input')) input.value = '';
    update();
    $('generated').focus();
  };
  update();
}
