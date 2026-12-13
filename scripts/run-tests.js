#!/usr/bin/env node
// Runs every tests/*.test.js with node:test. A tiny wrapper instead of a shell
// glob so `npm test` behaves the same in cmd.exe, PowerShell and POSIX shells
// on every Node >= 20.
import { readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const filter = process.argv.slice(2);
const files = readdirSync(path.join(root, 'tests'))
  .filter((name) => name.endsWith('.test.js') && (!filter.length || filter.some((part) => name.includes(part))))
  .sort()
  .map((name) => path.join('tests', name));
if (!files.length) {
  console.error('No test files matched.');
  process.exit(1);
}
const result = spawnSync(process.execPath, ['--test', ...files], { cwd: root, stdio: 'inherit' });
process.exit(result.status ?? 1);
