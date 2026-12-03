import { defineConfig } from 'vite';
import { resolve } from 'path';
import basicSsl from '@vitejs/plugin-basic-ssl';

// `--mode botnet`: the page as BOTNET.TV's station frames it on this machine (src/air/air.js). Plain http on a port of
// its own, opening no browser, so megafeed's checks and its station (http://localhost:5480) can serve and frame it.
export default defineConfig(({ mode }) => ({
  root: '.',
  publicDir: 'assets',
  plugins: mode === 'botnet' ? [] : [basicSsl()],
  server: mode === 'botnet'
    ? { port: 5621, strictPort: true, open: false }
    : {
        host: true,   // listen on 0.0.0.0 so LAN devices can connect
        port: 3000,
        open: true,
      },
  optimizeDeps: {
    exclude: ['jolt-physics'],
  },
  worker: {
    format: 'es',
  },
  build: {
    outDir: 'dist',
    assetsDir: 'assets',
    rollupOptions: {
      input: {
        main: resolve(__dirname, 'index.html'),
        'making-of': resolve(__dirname, 'making-of/index.html'),
        'making-of-kelp': resolve(__dirname, 'making-of/kelp.html'),
        'making-of-creatures': resolve(__dirname, 'making-of/creatures.html'),
        'making-of-camera': resolve(__dirname, 'making-of/camera.html'),
        'making-of-rendering': resolve(__dirname, 'making-of/rendering.html'),
        'making-of-origins': resolve(__dirname, 'making-of/origins.html'),
        'making-of-ecosystem': resolve(__dirname, 'making-of/ecosystem.html'),
        'making-of-audio': resolve(__dirname, 'making-of/audio.html'),
        'making-of-performance': resolve(__dirname, 'making-of/performance.html'),
        'making-of-ai': resolve(__dirname, 'making-of/ai.html'),
        'making-of-demos': resolve(__dirname, 'making-of/demos.html'),
        'model-viewer': resolve(__dirname, 'model-viewer.html'),
        'test-verlet': resolve(__dirname, 'test-verlet.html'),
        'test-godrays': resolve(__dirname, 'test-godrays.html'),
      },
    },
  },
  test: {
    environment: 'node',
    exclude: ['e2e/**', 'node_modules/**'],
  },
}));
