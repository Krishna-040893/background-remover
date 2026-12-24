'use strict';

// Match locally without saving search terms in the URL or browser storage.
(() => {
  const search = document.getElementById('find-tool');
  if (!search) return;
  const collections = [...document.querySelectorAll('.collection')];
  const tools = [...document.querySelectorAll('.tool-grid a')];
  const names = tools.map(toolSearchText);
  // Category shortcuts should reveal their target even after a directory search.
  function reveal(hash) {
    const target = document.getElementById(hash.slice(1));
    if (search.value && target?.classList.contains('collection')) {
      search.value = '';
      filter();
      target.scrollIntoView();
    }
  }
  window.addEventListener('hashchange', () => reveal(location.hash));
  document.addEventListener('click', event => {
    const link = event.target.closest('a');
    if (link?.pathname===location.pathname && link.hash && !event.ctrlKey && !event.metaKey) reveal(link.hash);
  });
  function filter() {
    const query = toolQuery(search.value);
    const matches = toolMatcher(query);
    const results = tools.filter((link, i) => {
      link.hidden = !matches(names[i]);
      return !link.hidden;
    });
    for (const section of collections) section.hidden = !section.querySelector('.tool-grid a:not([hidden])');
    document.getElementById('matches').textContent = results.length + (results.length === 1 ? ' tool' : ' tools');
    document.getElementById('no-matches').hidden = results.length > 0;
    window.ScrollTrigger?.refresh();
  }
  document.getElementById('tool-search').hidden = false;
  search.addEventListener('input', filter);
  search.addEventListener('keydown', event => {
    if (event.key === 'Enter' && toolQuery(search.value)) document.querySelector('.tool-grid a:not([hidden])')?.click();
  });
  filter();
})();

// Only animate illustrations and supporting copy. File controls remain stationary.
(() => {
  if (!window.gsap || !window.ScrollTrigger) return;
  gsap.registerPlugin(ScrollTrigger);
  gsap.matchMedia().add('(prefers-reduced-motion: no-preference)', () => {
    gsap.utils.toArray('.collection, .instructions').forEach(section => {
      gsap.from(section.querySelectorAll('.tool-icon, li'), {
        scale: .88, y: 12, stagger: .06, duration: .48, clearProps: 'transform',
        scrollTrigger: {trigger: section, start: 'top 96%', once: true}
      });
    });
    const art = document.querySelector('.folio');
    if (!art) return;
    gsap.from(art.children, {y: 22, scale: .86, stagger: .065, duration: .65, ease: 'power2.out', clearProps: 'transform'});
    const observer = new ResizeObserver(() => ScrollTrigger.refresh());
    observer.observe(document.querySelector('main'));
    return () => observer.disconnect();
  });
})();
