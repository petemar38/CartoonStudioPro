#!/usr/bin/env node
// index.html allows exactly one inline script, the import map, by its hash.
// Run this after editing the import map:  node scripts/update-csp.js
import { readFile, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'index.html');
const html = await readFile(file, 'utf8');
const inline = /<script type="importmap">([\s\S]*?)<\/script>/.exec(html)[1];
const hash = createHash('sha256').update(inline).digest('base64');
const next = html.replace(/script-src 'self' 'sha256-[^']*'/, `script-src 'self' 'sha256-${hash}'`);
if (next !== html) await writeFile(file, next);
console.log(`import map hash sha256-${hash}${next === html ? ' (unchanged)' : ' (updated)'}`);
