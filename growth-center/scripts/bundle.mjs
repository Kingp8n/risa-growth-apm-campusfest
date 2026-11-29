// bundle.mjs — builds two self-contained outputs from the ES-module sources:
//   dist/index.html          standalone app (open from disk or any static host;
//                            data inlined, SheetJS beside it in dist/vendor/)
//   dist/artifact/page.html  claude.ai Artifact page body (no doctype skeleton;
//                            data served beside it as data/*.json)
import { build } from 'esbuild';
import { readFileSync, writeFileSync, mkdirSync, copyFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const out = await build({ entryPoints: [join(root, 'js/app.js')], bundle: true, format: 'iife', minify: true, write: false, target: 'es2020', legalComments: 'none' });
const js = out.outputFiles[0].text.replace(/<\/script/gi, '<\/script');
const css = readFileSync(join(root, 'css/app.css'), 'utf8');
const fonts = '<link rel="preconnect" href="https://fonts.googleapis.com"><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=IBM+Plex+Mono:wght@400;500&family=IBM+Plex+Sans:wght@400;500;600;700&display=swap">';
const title = '<title>CampusFest Growth Center</title>';
const safeJson = (p) => readFileSync(join(root, p), 'utf8').replace(/</g, '\u003c');

mkdirSync(join(root, 'dist/vendor'), { recursive: true });
mkdirSync(join(root, 'dist/artifact/data'), { recursive: true });
copyFileSync(join(root, 'vendor/xlsx.full.min.js'), join(root, 'dist/vendor/xlsx.full.min.js'));

// 1) Standalone
writeFileSync(join(root, 'dist/index.html'), `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${title}${fonts}<style>${css}</style></head><body><div id="root"></div>
<script>window.__SEED__=${safeJson('data/seed.json')};window.__PLAN__=${safeJson('data/plan.json')};</script>
<script>${js}</script></body></html>`);

// 2) Artifact page (the publish step wraps it in the document skeleton)
writeFileSync(join(root, 'dist/artifact/page.html'), `${title}
<meta name="claude:viewport-fit-sides" content="cover">
${fonts}
<style>${css}</style>
<div id="root"></div>
<script>${js}</script>
`);
copyFileSync(join(root, 'data/seed.json'), join(root, 'dist/artifact/data/seed.json'));
copyFileSync(join(root, 'data/plan.json'), join(root, 'dist/artifact/data/plan.json'));
const kb = (p) => (readFileSync(join(root, p)).length / 1024).toFixed(0) + ' KB';
console.log('dist/index.html', kb('dist/index.html'), '| dist/artifact/page.html', kb('dist/artifact/page.html'), '| bundle js', (js.length / 1024).toFixed(0) + ' KB');
