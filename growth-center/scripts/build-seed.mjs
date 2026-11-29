// build-seed.mjs — reads the original RISA workbook and writes data/seed.json
// using the same ingest code the browser uses for re-imports.
// Usage: node scripts/build-seed.mjs "<path to Attendee Dataset.xlsx>"
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join, basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as XLSX from 'xlsx';
import { ingestWorkbook, pack } from '../js/ingest.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const src = process.argv[2];
if (!src) { console.error('Pass the workbook path'); process.exit(1); }
const wb = XLSX.read(readFileSync(src), { type: 'buffer', cellDates: false });
const raw = ingestWorkbook(XLSX, wb, basename(src));
if (raw.warnings.length) console.warn('Warnings:', raw.warnings);
mkdirSync(join(root, 'data'), { recursive: true });
const json = JSON.stringify(pack(raw));
writeFileSync(join(root, 'data', 'seed.json'), json);
const counts = Object.fromEntries(['campaigns','targets','daily','people','interactions','registrations','history','checkins'].map(k => [k, raw[k].length]));
console.log('seed.json written', (json.length / 1024).toFixed(0) + ' KB', counts, raw.meta);
