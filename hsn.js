(() => {
  'use strict';
  const $ = id => document.getElementById(id);
  const directory = window.gstDirectory;
  if (!directory?.HSN?.length || !directory?.SAC?.length) {
    $('load-error').hidden = false;
    return;
  }

  const input = $('lookup'), kind = $('kind'), list = $('matches-list');
  const pageSize = 12;
  const normal = text => text.normalize('NFKD').toLowerCase().replace(/\p{M}/gu, '')
    .replace(/(\d+(?:\.\d+)?)\s*(?:%|per\s*cent\b)/g, (_,n) => n.replace('.', 'point')+'percent ')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
  const number = n => n.toLocaleString('en-IN');
  const entries = [];
  for (const type of ['HSN','SAC']) {
    const labels = new Map(directory[type]);
    for (const [code, label] of labels) {
      // Some descriptions are just "Other". Only show headings present in the source.
      const parents = [], headings = [];
      for (const size of [4,6]) {
        if (size >= code.length) break;
        const prefix = code.slice(0,size), heading = labels.get(prefix);
        if (heading) headings.push(heading);
        if (heading && heading !== label && !label.includes(heading+' › ')) {
          parents.push(prefix+' · '+heading);
        }
      }
      if (code.length > 4 && !headings.length) {
        // A two-digit prefix alone can point at an unrelated chapter.
        parents.push('Parent headings unavailable in the source workbook. Verify this entry on the GST portal.');
      }
      const text = ' '+normal(label)+' ';
      entries.push({type,code,label,parents,text,context:text+normal(headings.join(' '))+' '});
    }
  }

  let results = [], page = 0, selectedButton;
  const emptyText = $('empty').textContent;
  function whole(text, term) {
    return text.includes(' '+term+' ') || (term.length >= 3 && /^[a-z]+$/.test(term) && text.includes(' '+term+'s '));
  }
  function rank(row, terms, phrase, code, words) {
    // Mixed queries can describe a product ("3 phase", "85% cotton") or
    // combine its name with a code in either order ("coffee 0901").
    if (code && row.code.startsWith(code)) {
      if (words.every(word => whole(row.context,word))) return row.code === code ? 0 : 1;
      if (words.every(word => row.context.includes(' '+word))) return row.code === code ? 6 : 7;
    }
    // A matching heading and its children are more useful than a product
    // that starts with the same word in another chapter, e.g. tea chests.
    if (row.code.length <= 4 && row.text.startsWith(phrase)) return 2;
    if (row.code.length <= 4 && terms.every(term => whole(row.text,term))) return 3;
    if ((terms.length > 1 || row.code.length <= 6) && row.text.startsWith(phrase)) return 4;
    if (terms.every(term => whole(row.context,term))) return 5;
    // Avoid matching a measurement such as "60" inside a different number.
    if (terms.some(term => (/^\d+(?:point\d+)?(?:percent)?$/.test(term) ||
      (terms.length > 1 && term.length <= 2)) && !whole(row.context,term))) return -1;
    if (terms.every(term => row.context.includes(' '+term))) return 8;
    return terms.every(term => row.context.includes(term)) ? 9 : -1;
  }
  function search() {
    const raw = input.value.trim();
    const terms = normal(raw).split(' ').filter(Boolean);
    const type = /^(hsn|sac)$/.test(terms[0]) ? terms.shift().toUpperCase() : '';
    const numbers = terms.filter(term => /^\d+$/.test(term));
    const words = terms.filter(term => !/^\d+$/.test(term));
    const percentage = terms.some(term => /^\d+(?:point\d+)?percent$/.test(term));
    const digits = numbers.join('');
    const prefix = words.length ? '' : digits;
    const phrase = ' '+terms.join(' ')+' ';
    // Keep "09 01 coffee" as a grouped code, but leave "1 2 oil" and
    // numbers separated by words as independent description terms.
    const code = numbers.every(n => n.length >= 2) &&
      phrase.includes(' '+numbers.join(' ')+' ') ? digits : '';
    const groups = Array.from({length:10}, () => []);
    if (!raw || type || terms.length) {
      for (const row of entries) {
        if ((kind.value && kind.value !== row.type) || (type && type !== row.type)) continue;
        if (prefix || !terms.length) {
          if (row.code.startsWith(prefix)) groups[0].push(row);
          continue;
        }
        const index = rank(row,terms,phrase,code,words);
        if (index >= 0) groups[index].push(row);
      }
    }
    // Show one detailed example per subheading before its other variants.
    // This keeps a single family of products from filling the first page.
    const variants = [];
    let previous = '';
    groups[5] = groups[5].filter(row => {
      if (row.code.length !== 8) return true;
      const heading = row.code.slice(0,6);
      if (previous === heading) {
        variants.push(row);
        return false;
      }
      previous = heading;
      return true;
    });
    groups.splice(6,0,variants);
    results = groups.flat();
    $('empty').textContent = !results.length && prefix && type !== 'SAC' && kind.value !== 'SAC' &&
      entries.some(row => row.type === 'HSN' && row.code === '0'+prefix)
      ? 'A spreadsheet may have removed a leading zero. Try 0'+prefix+' if it matches your original code.'
      : percentage ? 'No matching percentage in these descriptions. Try the product name alone and check the full wording.' : emptyText;
    page = 0;
    render();
  }

  function add(parent, tag, value) {
    const child = document.createElement(tag);
    child.textContent = value;
    parent.append(child);
    return child;
  }

  async function copy(code, button) {
    if (selectedButton) {
      selectedButton.textContent = 'Copy';
      selectedButton = null;
    }
    try {
      await navigator.clipboard.writeText(code.textContent);
      if (button.isConnected) {
        button.textContent = 'Copied';
        $('copy-message').textContent = code.textContent+' copied';
        setTimeout(() => { button.textContent = 'Copy'; }, 1800);
      }
    } catch {
      if (!button.isConnected) return;
      const range = document.createRange();
      range.selectNodeContents(code);
      const selection = window.getSelection();
      selection.removeAllRanges();
      selection.addRange(range);
      $('copy-message').textContent = 'Code selected. Use your device’s Copy command.';
      button.textContent = 'Selected';
      selectedButton = button;
    }
  }

  function render() {
    selectedButton = null;
    const start = page * pageSize, total = results.length;
    list.replaceChildren();
    $('copy-message').textContent = '';
    $('count').textContent = total ? number(start+1)+'–'+number(Math.min(total,start+pageSize))+
      ' of '+number(total)+(total === 1 ? ' code' : ' codes') : 'No codes found';
    $('empty').hidden = !!total;
    for (const row of results.slice(start,start+pageSize)) {
      const li = add(list,'li','');
      const id = add(li,'div','');
      add(id,'small',row.type);
      const code = add(id,'strong',row.code);
      const description = add(li,'div',row.label);
      for (const parent of row.parents) add(description,'small',parent);
      const button = add(li,'button','Copy');
      button.type = 'button';
      button.setAttribute('aria-label','Copy '+row.type+' '+row.code);
      button.onclick = () => copy(code,button);
    }
    document.querySelector('.lookup-paging').hidden = total <= pageSize;
    $('position').textContent = number(page+1)+' / '+number(Math.ceil(total/pageSize));
    $('prev').disabled = page === 0;
    $('next').disabled = start+pageSize >= total;
  }
  function turn(delta) {
    page += delta;
    render();
    $('count').focus({preventScroll:true});
    $('count').scrollIntoView({block:'start'});
  }
  function example(value) {
    kind.value = '';
    input.value = value;
    search();
    input.focus();
  }
  document.querySelectorAll('.suggestions button').forEach(button => {
    button.onclick = () => example(button.textContent);
  });
  input.oninput = search;
  kind.onchange = search;
  $('reset').onclick = () => example('');
  $('prev').onclick = () => turn(-1);
  $('next').onclick = () => turn(1);
  search();
  document.querySelector('.finder').hidden = false;
})();
