'use strict';

// Supplemental motion only. The editor works without the animation library.
(() => {
  if (!window.gsap || !window.ScrollTrigger) return;
  gsap.registerPlugin(ScrollTrigger);
  const media = gsap.matchMedia();
  media.add('(prefers-reduced-motion: no-preference)', () => {
    const steps = document.querySelectorAll('.step-art canvas');
    gsap.from(steps, {
      y: 22, scale: .88, duration: .7, stagger: .09, ease: 'power2.out',
      clearProps: 'transform', scrollTrigger: { trigger: '.steps', start: 'top 86%', once: true }
    });
    gsap.to('.ink-strip', {
      xPercent: -28, ease: 'none',
      scrollTrigger: { trigger: '.closing', start: 'top bottom', end: 'bottom top', scrub: .6 }
    });
    const observer = new ResizeObserver(() => ScrollTrigger.refresh());
    observer.observe(document.querySelector('main'));
    return () => observer.disconnect();
  });
  media.add('(min-width: 831px) and (prefers-reduced-motion: no-preference)', () => {
    ScrollTrigger.create({
      trigger: '.answers h2', start: 'top 22%', pin: true, pinSpacing: false,
      endTrigger: '.answers', end: () => 'bottom 22%+=' + document.querySelector('.answers h2').offsetHeight
    });
    // Fan the sample sheets out from the centre into their three guide panels.
    gsap.from('.step-art', {
      xPercent: i => (1 - i) * 95, rotation: i => (i - 1) * 6, ease: 'power2.out',
      scrollTrigger: { trigger: '.steps', start: 'top 99%', end: 'top 73%', scrub: .35 }
    });
  });
})();
