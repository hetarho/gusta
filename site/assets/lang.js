// Loaded by the root (English) page only, before it renders.
// Korean readers go to ko/ unless they chose English here before (main.js stores the choice).
try {
  const choice = localStorage.getItem('gusta-lang')
  if (choice === 'ko' || (!choice && /^ko\b/i.test(navigator.language || ''))) {
    location.replace('ko/' + location.hash)
  }
} catch {}
