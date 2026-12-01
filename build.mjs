// npm run build -> dist/ (index.html, app.js, data/world.bin.gz). Static files only: host anywhere.
import { build } from 'esbuild';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync, rmSync, cpSync, existsSync, readdirSync } from 'node:fs';

const hash = b => createHash('sha256').update(b).digest('hex').slice(0, 10);
const OUT = process.env.OUT || 'dist';
rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT + '/data', { recursive: true });
// multiplayer (src/net.js + its P2P library) is split into a chunk that loads only after the world is up
await build({ entryPoints: { app: 'src/main.js' }, bundle: true, minify: true, format: 'esm', splitting: true, target: ['es2020'],
  outdir: OUT, chunkNames: 'chunks/[name]-[hash]', legalComments: 'none' });
cpSync('public', OUT, { recursive: true });   // world.bin.gz, aerial photo tiles, textures
const app = readFileSync(OUT + '/app.js'), data = readFileSync(OUT + '/data/world.bin.gz');
const walk = d => existsSync(d) ? readdirSync(d, { withFileTypes: true }).flatMap(e => e.isDirectory() ? walk(d + '/' + e.name) : [d + '/' + e.name]).sort() : [];
const dataV = hash(Buffer.concat([data, ...walk('public/data/ortho'), ...walk('public/tex')].map(f => typeof f === 'string' ? readFileSync(f) : f)));
writeFileSync(OUT + '/index.html', readFileSync('index.html', 'utf8').replaceAll('__DATAV__', dataV).replaceAll('__APPV__', hash(app)));
for (const f of []) { try { copyFileSync('public/' + f, 'dist/' + f); } catch {} }
const gz = (await import('node:zlib')).gzipSync;
console.log(`app.js ${(app.length / 1e3).toFixed(0)} KB (${(gz(app).length / 1e3).toFixed(0)} KB gz) · world ${(data.length / 1e3).toFixed(0)} KB · index ${(gz(readFileSync(OUT + '/index.html')).length / 1e3).toFixed(1)} KB gz`);
