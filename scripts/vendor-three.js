#!/usr/bin/env node
// Copies the parts of three.js the page loads from node_modules/three into
// vendor/three, in three's own folder layout so its relative imports resolve.
// The server then needs no npm install and the page no CDN.
//
//   npm install && npm run vendor:three
import { cp, mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const FROM = path.join(ROOT, 'node_modules', 'three');
const TO = path.join(ROOT, 'vendor', 'three');
export const VENDORED_FILES = Object.freeze([
  'LICENSE',
  'build/three.module.js',
  'build/three.core.js',
  'examples/jsm/loaders/FBXLoader.js',
  'examples/jsm/libs/fflate.module.js',
  'examples/jsm/curves/NURBSCurve.js',
  'examples/jsm/curves/NURBSUtils.js',
  'examples/jsm/controls/OrbitControls.js',
]);

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { version } = JSON.parse(await readFile(path.join(FROM, 'package.json'), 'utf8'));
  for (const file of VENDORED_FILES) {
    await mkdir(path.dirname(path.join(TO, file)), { recursive: true });
    await cp(path.join(FROM, file), path.join(TO, file));
  }
  console.log(`vendored three ${version}: ${VENDORED_FILES.length} files -> vendor/three`);
}
