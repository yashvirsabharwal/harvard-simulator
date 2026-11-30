// npm run build -> dist/ (index.html, app.js, data/world.bin.gz). Static files only: host anywhere.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync } from 'node:fs';

const hash = b => createHash('sha256').update(b).digest('hex').slice(0, 10);
rmSync('dist', { recursive: true, force: true });
mkdirSync('dist/data', { recursive: true });
await build({ entryPoints: ['src/main.js'], bundle: true, minify: true, format: 'esm', target: ['es2020'], outfile: 'dist/app.js', legalComments: 'none' });
copyFileSync('public/data/world.bin.gz', 'dist/data/world.bin.gz');
const app = readFileSync('dist/app.js'), data = readFileSync('dist/data/world.bin.gz');
writeFileSync('dist/index.html', readFileSync('index.html', 'utf8').replaceAll('__DATAV__', hash(data)).replaceAll('__APPV__', hash(app)));
for (const f of ['_headers']) { try { copyFileSync('public/' + f, 'dist/' + f); } catch {} }
const gz = (await import('node:zlib')).gzipSync;
console.log(`app.js ${(app.length / 1e3).toFixed(0)} KB (${(gz(app).length / 1e3).toFixed(0)} KB gz) · world ${(data.length / 1e3).toFixed(0)} KB · index ${(gz(readFileSync('dist/index.html')).length / 1e3).toFixed(1)} KB gz`);
