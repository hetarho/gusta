// Runs before the first paint: the theme read last time, until the server's answer replaces it (src/api/theme.ts).
// A name theme.css does not know draws the default.
try {
  const theme = localStorage.getItem('hyper:theme');
  if (theme) document.documentElement.dataset.theme = theme;
} catch { /* No storage: the default. */ }
