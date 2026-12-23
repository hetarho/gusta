import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath, URL } from 'node:url';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  base: './',
  test: { environment: 'jsdom' },
  plugins: [react(), tailwindcss()],
  resolve: { alias: {
    '@contract': fileURLToPath(new URL('../src/hyper-contract.json', import.meta.url)),
    '@catalog': fileURLToPath(new URL('../src/hyper-catalog.json', import.meta.url)),
  } },
  server: { fs: { allow: ['..'] } },
});
