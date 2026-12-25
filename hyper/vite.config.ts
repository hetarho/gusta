import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import type { Plugin } from 'vite';
import { defineConfig } from 'vitest/config';
import { buildName } from './build-name.ts';

// The server reads the name of the client it serves from this file (`clientBuild` in src/hyper-contract.mjs).
const nameFile = (build: string): Plugin => ({
  name: 'gusta-build-name',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'build.json', source: JSON.stringify({ build }) });
  },
});

export default defineConfig(({ command }) => {
  // Vite's own server and the tests have no build, so nothing there compares one.
  const build = command === 'build' ? buildName() : null;
  return {
    base: './',
    test: { environment: 'jsdom' },
    define: { __GUSTA_BUILD__: JSON.stringify(build) },
    plugins: [react(), tailwindcss(), ...(build ? [nameFile(build)] : [])],
    resolve: { alias: {
      '@contract': fileURLToPath(new URL('../src/hyper-contract.json', import.meta.url)),
      '@catalog': fileURLToPath(new URL('../src/hyper-catalog.json', import.meta.url)),
    } },
    server: { fs: { allow: ['..'] } },
  };
});
