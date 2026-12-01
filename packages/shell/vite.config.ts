import { defineConfig } from 'vite';

// Served by the Rust shell from its embedded assets; relative URLs keep one build for every platform origin.
export default defineConfig({
  base: './',
  build: { target: 'safari17', assetsInlineLimit: 0 },
});
