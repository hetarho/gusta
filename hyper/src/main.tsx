import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { createTransport } from './api/transport';
import { createClientBuild } from './app/client-build';
import { createStore } from './app/store';
import { browserPush } from './features/push/push';
import { browserSpeech } from './features/voice/speech';
import './tailwind.css';

const MockApp = import.meta.env.DEV && new URLSearchParams(window.location.search).has('mock')
  ? lazy(() => import('./MockApp').then(({ MockApp }) => ({ default: MockApp })))
  : null;

function browserStorage() {
  try { return window.localStorage; } catch { return undefined; }
}

function tabStorage() {
  try { return window.sessionStorage; } catch { return undefined; }
}

// A browser that does not say counts as reloaded: a reload must not repeat.
function isReloaded() {
  const [entry] = performance.getEntriesByType('navigation') as PerformanceNavigationTiming[];
  return !entry || entry.type === 'reload';
}

const store = MockApp ? null : createStore(createTransport(), browserStorage(), {
  push: browserPush(),
  client: createClientBuild({ build: __GUSTA_BUILD__, storage: tabStorage(), reload: () => window.location.reload(), reloaded: isReloaded() }),
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>{MockApp ? <MockApp /> : store && <App store={store} speech={browserSpeech()} />}</Suspense>
  </StrictMode>,
);
