import { resolve } from 'node:path';
import { defineConfig } from 'electron-vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import type { Plugin } from 'vite';
import { uiCatalog } from './scripts/uiCatalog';

const shared = resolve(__dirname, 'src/shared');

/** `virtual:ui-catalog`: the ids of every control in the window, read from the source (BACKLOG 26) */
function uiCatalogPlugin(): Plugin {
  const id = 'virtual:ui-catalog';
  return {
    name: 'ui-catalog',
    resolveId: (s) => (s === id ? '\0' + id : undefined),
    load: (s) =>
      s === '\0' + id
        ? `export default ${JSON.stringify(uiCatalog(resolve(__dirname, 'src/renderer')))};`
        : undefined,
  };
}

export default defineConfig({
  main: {
    build: { externalizeDeps: true, outDir: 'out/main' },
    resolve: { alias: { '@shared': shared } },
  },
  preload: {
    build: {
      externalizeDeps: true,
      outDir: 'out/preload',
      rollupOptions: { output: { format: 'cjs', entryFileNames: '[name].js' } },
    },
    resolve: { alias: { '@shared': shared } },
  },
  renderer: {
    root: resolve(__dirname, 'src/renderer'),
    build: { outDir: 'out/renderer', rollupOptions: { input: resolve(__dirname, 'src/renderer/index.html') } },
    resolve: { alias: { '@shared': shared, '@fonts': resolve(__dirname, 'resources/fonts') } },
    plugins: [react(), tailwindcss(), uiCatalogPlugin()],
  },
});
