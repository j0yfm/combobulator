import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { audioWorkletPlugin } from './build/vite-plugin-audio-worklet.ts';

/**
 * GitHub Pages serves a project site from /<repo-name>/, so the base path is
 * never hardcoded. The deploy workflow sets BASE_PATH=/<repo-name>/. Local dev
 * and `vite preview` default to '/'.
 *
 * AudioWorklets are bundled by audioWorkletPlugin into single self-contained
 * files with base-aware URLs (see build/vite-plugin-audio-worklet.ts).
 */
const base = process.env.BASE_PATH ?? '/';

export default defineConfig({
  base,
  plugins: [
    react(),
    audioWorkletPlugin({
      engine: 'src/audio/worklets/engine.worklet.ts',
    }),
  ],
  build: {
    target: 'es2022',
    sourcemap: true,
  },
  server: {
    port: 5173,
  },
});
