import { readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, resolve, sep } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Writes the service worker and the list of files for offline use into the build. */
function offline(): Plugin {
  let out = '';
  return {
    name: 'polytool-offline',
    apply: 'build',
    configResolved: (config) => {
      out = resolve(config.root, config.build.outDir);
    },
    closeBundle() {
      const files = (readdirSync(out, { recursive: true, withFileTypes: true }) as import('node:fs').Dirent[])
        .filter((e) => e.isFile() && !e.name.startsWith('.') && e.name !== 'sw.js' && e.name !== 'offline.json')
        .map((e) => join(e.parentPath, e.name))
        .map((path) => ({ url: relative(out, path).split(sep).join('/'), size: statSync(path).size }))
        .sort((a, b) => a.url.localeCompare(b.url));
      // The start page works offline after the first visit; tools are kept once used.
      const html = readFileSync(join(out, 'index.html'), 'utf8');
      const core = files.map((f) => f.url).filter((url) => url === 'index.html' || html.includes(url));
      const sw = readFileSync(join(import.meta.dirname, 'scripts/sw.js'), 'utf8')
        .replace('/* __FILES__ */ []', JSON.stringify([...files.map((f) => f.url), 'offline.json']))
        .replace('/* __CORE__ */ []', JSON.stringify(core));
      writeFileSync(join(out, 'sw.js'), sw);
      writeFileSync(join(out, 'offline.json'), JSON.stringify({ files }));
    },
  };
}

export default defineConfig({
  // Relative base so the build works from any folder on any web server.
  base: './',
  optimizeDeps: { exclude: ['@ffmpeg/ffmpeg', '@ffmpeg/core', '@jsquash/avif'] },
  worker: { format: 'es' },
  build: { target: 'es2022', sourcemap: false, chunkSizeWarningLimit: 4000 },
  plugins: [offline()],
});
