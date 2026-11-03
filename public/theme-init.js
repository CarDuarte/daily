// Applies the saved theme before first paint to avoid a light/dark flash. A separate file
// (not an inline script) so the Content-Security-Policy can forbid inline scripts.
(function () {
  try {
    var pref = localStorage.getItem('daily.theme') || 'system';
    var dark = pref === 'dark' || (pref === 'system' && matchMedia('(prefers-color-scheme: dark)').matches);
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  } catch (e) {
    // Storage may be blocked; src/lib/theme.ts applies the theme again once the app loads.
  }
})();
