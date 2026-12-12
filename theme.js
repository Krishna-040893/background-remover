'use strict';

// Apply the tab's choice before the first paint, without storing image data.
try {
  const choice = sessionStorage.getItem('rp-theme');
  if (choice === 'dark' || choice === 'light') document.documentElement.dataset.theme = choice;
} catch { /* The operating system theme works without storage. */ }
