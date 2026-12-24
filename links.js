'use strict';

// Directly opened copies need explicit index files, including links with fragments.
if (location.protocol === 'file:') {
  for (const link of document.links) {
    if (link.protocol === 'file:' && link.pathname.endsWith('/')) {
      link.pathname += 'index.html';
    }
  }
}

// Shared with the full directory. Search stays in the tab.
// Keep the form number attached so the 7 in "Section 117" cannot match MGT-7.
const toolQuery = value => value.replaceAll('-', ' ').trim().toLowerCase()
  .replace(/^pdf\s+to\s+text$/, 'pdf ocr')
  .replace(/^add\s+text\s+to\s+pdf$/, 'add text')
  .replace(/^(?:hide|black out)\s+text$/, 'redaction')
  .replace(/\btds\s+on\s+salary\b/g,'salary tds')
  .replace(/\bnon\s+salary\b/g,'nonsalary')
  .replace(/\bannual\s+returns\b/g,'annual return')
  .replace(/\b(?:salary\s+tds|tds\s+salary)\b/g,'salarytds')
  .replace(/\be\s+way\b/g,'eway')
  .replace(/\b(?:pt|ptax)\b/g, 'professional tax')
  .replace(/\bmgt\s+(7a?|14)\b/g,'mgt$1')
  .replace(/\bbill\s+to(?:\s*[,/]\s*|\s+)ship\s+to\b/g,'place of supply')
  .replace(/\b(tds|tcs)\s+under\s+gst\b/g,'gst $1')
  .replace(/^(?:gst\s+)?pos(?:\s+calculator)?$/, 'place of supply');
// Match the full section number so Section 10 cannot find 101 or 103.
function toolMatcher(query) {
  const words = query.split(/\s+/);
  const section = query.match(/\bsection\s+(\d+)\b/);
  const exact = section && new RegExp('\\bsection\\s+' + section[1] + '\\b');
  // The LUT acronym must not match the middle of "resolution".
  return text => (!exact || exact.test(text)) &&
    words.every(word => word==='salary' ? /\bsalary\b/.test(text.replace(/\bnon\s+salary\b/g,'nonsalary')) :
      word==='lut' ? /\blut\b/.test(text) : text.includes(word));
}
const toolSearchText = (() => {
  const aliases = {
    'duplicate-invoice-finder': 'duplicate bill repeated vendor supplier invoice number excel csv purchase register double entry gstin conflicting bills accounts payable',
    'voucher-sequence-gap-checker': 'missing voucher numbers serial gaps sequence skips series repeated excel csv invoice numbering skipped receipts',
    'receivables-ageing-analysis': 'accounts receivable aging debtors ageing overdue invoices outstanding balances credit collection customer excel csv sundry debtors ar aging report due date buckets',
    'audit-sampling': 'audit sampling random number systematic interval voucher invoice sample selection spreadsheet rows workpaper sa 530 excel random row picker without replacement csv',
    'roc-annual-filing-fee-calculator': 'late fees additional fees normal fee delayed filing annual return fees additional fee late fee aoc4 aoc 4 mgt7 mgt7a mca nominal share capital delay relief waiver circular 05/2026 agm section 137 section 92',
    'adt-1-due-date-calculator': 'statutory auditor appointment form 15 days adt1 auditor appointment reappointment agm section 139 roc filing mca auditor notice date',
    'mgt-14-due-date-calculator': 'shareholder resolutions agreements 30 days mgt14 section 117 agreement board resolution postal ballot roc filing mca ifsc',
    'roc-annual-filing-due-date-calculator': 'annual accounts balance sheet 30 days 60 days roc filing annual return financial statements mca aoc 4 aoc4 mgt 7 mgt7 mgt 7a mgt7a agm section 137 section 92 due date company registrar companies act india',
    'quorum-calculator': 'quorum board meeting attendance directors companies act india section 174 103 shareholders members agm egm annual general meeting company secretary section 103 minimum directors board quorum public private company vacancies shortfall',
    'agm-due-date-calculator': 'annual general meeting deadline first subsequent agm 15 months financial year end section 96 companies act india last date of agm nine months 9 months 6 months 15 month gap fy march',
    'meeting-notice-calculator': 'agm egm annual extraordinary general meeting dispatch notice period 21 clear days post courier electronic ss 2 section 101 india email dispatch date postal notice 21 days notice last date send notice ss2',
    'resolution-voting-calculator': 'ordinary special resolution majority votes in favour against abstentions voting shareholders section 114 companies act india 75 percent simple majority three fourths votes required vote shortfall tie',
    'tally-export': 'tallyprime excel to xml payment receipt voucher bank ledger csv',
    'hsn-sac-search': 'hsn sac gst product goods service accounting code lookup classification directory',
    'annual-financial-summary': 'financial year fy quarterly monthly annual receipts payments ledger bank cash summary',
    'depreciation-calculator': 'asset schedule slm wdv straight line written down value reducing balance useful life',
    'cash-flow-statement': 'cashflow direct method operating investing financing receipts payments closing balance',
    'interest-during-construction-calculator': 'idc construction loan staged drawdown disbursement interest capitalised capitalized project finance construction interest excel',
    'project-sensitivity-analysis': 'sensitivity analysis what if scenario matrix net present value discount rate receipts project finance excel two way table',
    'project-viability-scorecard': 'tev techno economic viability feasibility assessment project finance weighted scorecard risk evidence excel',
    'collateral-coverage-calculator': 'ltv cltv combined loan to value security cover pledged assets valuation haircut prior claims',
    'drawing-power-calculator': 'dp cash credit cc limit stock statement inventory debtors creditors receivables book debts bank margin working capital',
    'mpbf-calculator': 'maximum permissible bank finance tandon method working capital gap core current assets',
    'fund-flow-statement': 'funds flow fundflow sources applications change working capital operating funds',
    'cma-report-generator': 'credit monitoring arrangement cma data bank loan projection excel balance sheet forms i vi',
    'pdf-bundle-builder': 'index contents page annexure evidence pack compilation merge documents page numbers bookmarks',
    'add-bookmarks-to-pdf': 'navigation chapters sections table of contents outline',
    'fill-pdf-form': 'fillable acroform editable fields checkbox type flatten',
    'add-qr-code-to-pdf': 'qrcode barcode url reference link scan',
    'bank-statement-converter': 'bank passbook transaction debit credit CSV XLS Excel balance tally',
    'gstr-1-reconciliation': 'gstr1 GST sales books mismatch tally invoices B2B XLS Excel csv',
    'gstr-2b-reconciliation': 'gstr2a gstr2b gstr-2a GST purchases books tally invoices vendor B2B XLS Excel csv',
    'e-way-bill-validity-calculator': 'gst ewb eway ewaybill expiry date part b km kilometers distance transport odc over dimensional cargo multimodal ship rule 138',
    'gst-calculator': 'tax inclusive exclusive reverse cgst sgst utgst igst invoice',
    'gst-interest-late-fee-calculator': 'gstr3b gstr1 gst returns penalty overdue delay filing cash ledger interest late fees',
    'gst-reverse-charge-calculator': 'rcm gst recipient reverse charge mechanism inward supplies igst',
    'gst-composition-calculator': 'gst cmp08 cmp-08 composition levy turnover restaurant trader quarterly scheme',
    'gst-tds-calculator': 'gsttds tax deducted at source deduction deductor gstr7 gstr 7 section 51 contract threshold notified scrap metal plastic tyre e waste used cooking oil returns',
    'gst-tcs-calculator': 'gsttcs tax collected at source ecommerce e commerce operator marketplace gstr 8 gstr8 section 52 returns',
    'gst-place-of-supply': 'pos place of supply determinator calculator igst section 10 section 12 bill to ship to interstate intra state goods services',
    'salary-tds-calculator': 'salarytds payroll salary tds taxable income employee withholding section 392 new old regime deduction payslip monthly income tax standard deduction marginal relief pay runs',
    'gst-refund-calculator': 'gst refund rfd01 rfd 01 inverted duty exports lut rule 89 unutilised input tax credit itc ledger statement 3a refund ceiling',
    'gstr-9-annual-return-helper': 'gstr9 gst annual returns tables 5n 6a 8a 8b 8c 8d itc 9 turnover reconciliation tax paid excel',
    'professional-tax-calculator': 'profession tax ptax salary payroll payslip employee slabs karnataka maharashtra telangana gujarat february monthly deduction',
    'tds-calculator': 'nonsalary tax deduction source withholding contractor rent fees section 393',
    'emi-calculator': 'financial amortisation amortization loan interest instalment finance schedule',
    'dscr-calculator': 'debt service coverage ratio cash flow loans finance',
    'break-even-calculator': 'breakeven units sales cost contribution profit margin finance',
    'financial-ratios': 'calculator current quick working capital margin debt equity finance',
    'irr-npv-calculator': 'investment internal rate return net present value finance cash flow',
    'images-to-pdf': 'jpeg photo pictures receipts scans convert',
    'signature-resizer': 'resize jpg png kb pixels dimensions',
    'signature-background-remover': 'remove signature transparent png ink',
    'stamp-background-remover': 'seal ink transparent png',
    'pdf-to-images': 'jpeg picture photo convert',
    'compress-pdf': 'small smaller shrink optimise optimize reduce pdf file size compression kb mb scans',
    'redact-pdf': 'redaction black out blackout hide mask confidential sensitive information',
    'pdf-ocr': 'optical character recognition scanned pdf to text english jpg png image to text',
    'unlock-pdf': 'pdf password remover remove password unlock encrypted pw protected bank pdf decrypt',
    'pdf-to-excel': 'spreadsheet table rows convert',
    'overlay-pdf': 'letterhead stamp logo',
    'add-page-numbers': 'pagination footer numbering',
    'delete-pdf-pages': 'delete remove blank',
    'reorder-pdf': 'organize rearrange sort'
  };
  return link => {
    const slug = link.pathname.replace(/index\.html$/, '').split('/').at(-2);
    return [link.textContent, slug, aliases[slug]].join(' ').replaceAll('-', ' ').toLowerCase();
  };
})();

(() => {
  const nav = document.querySelector('.topbar');
  const panel = document.getElementById('tool-panel');
  if (!nav || !panel) return;
  const query = document.getElementById('menu-query');
  const status = document.getElementById('menu-status');
  const fallback = nav.querySelector('.all-tools');
  const toggle = document.createElement('button');
  toggle.type = 'button';
  toggle.className = 'all-tools';
  toggle.append(...fallback.childNodes);
  fallback.replaceWith(toggle);
  const find = nav.querySelector('.nav-find');
  find.hidden = false;
  // The homepage link still reaches the full directory without JavaScript.
  const finderLink = document.getElementById('tool-finder');
  const finder = finderLink && document.createElement('button');
  if (finder) {
    finder.type = 'button';
    finder.id = finderLink.id;
    finder.className = finderLink.className;
    finder.append(...finderLink.childNodes);
    finderLink.replaceWith(finder);
  }
  for (const trigger of [toggle,find,finder].filter(Boolean)) {
    trigger.setAttribute('aria-controls',panel.id);
    trigger.setAttribute('aria-expanded','false');
  }

  const mobile = matchMedia('(max-width: 740px)');
  const groups = [...panel.querySelectorAll('.nav-group')];
  const links = [...panel.querySelectorAll('.nav-items a')];
  const category = panel.querySelector('[aria-current="page"]')?.closest('.nav-group').dataset.group;
  if (category) {
    const shortcut = {prepare:'organise',convert:'organise',forms:'organise',finance:'tax'}[category] || category;
    nav.querySelector('.shortcuts a[href$="#'+shortcut+'"]')?.classList.add('current-category');
  }
  const names = links.map(toolSearchText);
  const labels = links.map(link=>link.textContent.toLowerCase().replaceAll('-', ' '));
  let opener = toggle;
  let expanded;
  let results = links;

  // Use plain headings on desktop and disclosure buttons on small screens.
  function layout() {
    for (const group of groups) {
      const heading = group.querySelector('h2');
      const label = document.createElement(mobile.matches ? 'button' : 'span');
      label.append(...heading.firstElementChild.childNodes);
      heading.replaceChildren(label);
      if (mobile.matches) {
        label.type = 'button';
        label.setAttribute('aria-controls',group.querySelector('.nav-items').id);
        label.onclick = () => {
          expanded = expanded===group ? null : group;
          updateGroups();
          label.scrollIntoView({block:'nearest'});
        };
      }
    }
    updateGroups();
  }
  function updateGroups() {
    for (const group of groups) {
      const visible = !mobile.matches || !!toolQuery(query.value) || group===expanded;
      group.querySelector('.nav-items').hidden = !visible;
      group.querySelector('button')?.setAttribute('aria-expanded',String(visible));
    }
  }
  function filter() {
    const term = toolQuery(query.value);
    const matches = toolMatcher(term);
    // These queries span tools whose titles omit the search term.
    const index = !['agm','roc','resolution','late fee','late fees','mgt','gst','payroll','salary','gst calculator','gst return','gst returns','annual return'].includes(term) && labels.some(matches) ? labels : names;
    results = links.filter((link,i) => {
      link.hidden = !matches(index[i]);
      return !link.hidden;
    });
    panel.classList.toggle('filtering',!!term);
    panel.querySelector('.menu-empty').hidden = results.length!==0;
    status.textContent = term ? results.length+(results.length===1?' result':' results') : '';
    panel.scrollTop = 0;
    updateGroups();
  }
  function open(trigger) {
    opener = trigger;
    if (panel.hidden) {
      expanded = null;
      query.value = '';
      filter();
      panel.hidden = false;
      panel.scrollTop = 0;
      toggle.setAttribute('aria-expanded','true');
      find.setAttribute('aria-expanded','true');
      finder?.setAttribute('aria-expanded','true');
      if (window.gsap && !matchMedia('(prefers-reduced-motion: reduce)').matches) {
        gsap.fromTo(panel, {y:-6,opacity:.5}, {y:0,opacity:1,duration:.18,overwrite:true,clearProps:'transform,opacity'});
      }
    }
    if (nav.getBoundingClientRect().top<0) nav.scrollIntoView({block:'start'});
    if (!mobile.matches || trigger!==toggle) query.focus({preventScroll:true});
  }
  function close(restore=false) {
    if (panel.hidden) return;
    panel.hidden = true;
    toggle.setAttribute('aria-expanded','false');
    find.setAttribute('aria-expanded','false');
    finder?.setAttribute('aria-expanded','false');
    if (restore) (opener.offsetWidth ? opener : toggle).focus({preventScroll:true});
  }
  toggle.onclick = () => panel.hidden ? open(toggle) : close(true);
  find.onclick = () => open(find);
  if (finder) finder.onclick = () => open(finder);
  panel.querySelector('.panel-close').onclick = () => close(true);
  query.oninput = filter;
  panel.addEventListener('keydown', event => {
    if (event.isComposing) return;
    const i = results.indexOf(event.target);
    if (event.target!==query && i<0) return;
    if (event.key==='Enter' && event.target===query && toolQuery(query.value)) {
      event.preventDefault();
      results[0]?.click();
    }
    if (!['ArrowDown','ArrowUp'].includes(event.key)) return;
    const visible = results.filter(link=>!link.parentElement.hidden);
    if (!visible.length) return;
    event.preventDefault();
    const next = visible.indexOf(event.target)+(event.key==='ArrowDown' ? 1 : -1);
    (visible[next] || query).focus();
  });
  document.addEventListener('keydown',event=>{
    if (event.defaultPrevented || event.isComposing) return;
    if (event.key==='Escape' && !panel.hidden) {
      event.preventDefault();
      close(true);
    }
    if (event.key==='/' && !event.ctrlKey && !event.altKey && !event.metaKey &&
        !event.target.closest('input,textarea,select,[contenteditable],dialog') && !document.querySelector('dialog[open]')) {
      event.preventDefault();
      open(find);
    }
  });
  document.addEventListener('pointerdown',event=>{ if (!nav.contains(event.target)) close(); });
  document.addEventListener('focusin',event=>{ if (!nav.contains(event.target)) close(); });
  nav.addEventListener('click',event=>{ if (event.target.closest('a')) close(); });
  query.addEventListener('paste',event=>event.stopPropagation());
  window.addEventListener('pageshow',()=>close());
  mobile.addEventListener('change',layout);
  layout();
})();
