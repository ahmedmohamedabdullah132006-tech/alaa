import { defineConfig } from 'vite';
export default defineConfig({
  base: '/alaa/',
  build: { outDir: 'dist', emptyOutDir: true },
  server: { port: 5173 },
  preview: { port: 4173 },
});
