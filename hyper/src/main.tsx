import { StrictMode, lazy, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import './tailwind.css';

const MockApp = import.meta.env.DEV && new URLSearchParams(window.location.search).has('mock')
  ? lazy(() => import('./MockApp').then(({ MockApp }) => ({ default: MockApp })))
  : null;

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={null}>{MockApp ? <MockApp /> : <App />}</Suspense>
  </StrictMode>,
);
