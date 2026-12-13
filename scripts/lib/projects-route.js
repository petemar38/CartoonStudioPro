// /api/projects for the dev server: the same contract as v3's server/project_storage.py
// (list, get, save, delete JSON files in one folder), so the studio's project store
// works unchanged offline and against the box. Files live in `.projects/` (ignored by git).
import { readdir, readFile, writeFile, rename, stat, unlink, mkdir } from 'node:fs/promises';
import path from 'node:path';

/** v3's _safe_project_filename: strip directories, default to .json. */
export function safeProjectFilename(filename) {
  const clean = path.basename(String(filename || '').trim());
  if (!clean || clean === '.' || clean === '..') return null;
  return /\.(json|cornproject)$/i.test(clean) ? clean : `${clean}.json`;
}

function send(response, status, body) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify(body));
}

/** @returns true when the request was an /api/projects request (and has been answered) */
export async function handleProjectsRoute(request, response, { dir }) {
  const url = new URL(request.url, 'http://localhost');
  const match = /^\/api\/projects(?:\/([^/]+))?$/.exec(url.pathname);
  if (!match) return false;
  await mkdir(dir, { recursive: true });

  if (!match[1]) {
    if (request.method !== 'GET') { send(response, 405, { detail: 'Method Not Allowed' }); return true; }
    const projects = [];
    for (const name of await readdir(dir)) {
      if (!/\.(json|cornproject)$/i.test(name)) continue;
      const info = await stat(path.join(dir, name)).catch(() => null);
      if (!info?.isFile()) continue;
      const head = (await readFile(path.join(dir, name), 'utf8')).slice(0, 512);
      projects.push({ filename: name, size: info.size, modifiedAt: info.mtimeMs / 1000, isValidProject: head.includes('"cornelius_project"') || head.includes('"timeline"') });
    }
    projects.sort((a, b) => b.modifiedAt - a.modifiedAt);
    send(response, 200, { projects, directory: dir });
    return true;
  }

  const filename = safeProjectFilename(decodeURIComponent(match[1]));
  if (!filename) { send(response, 400, { detail: 'Invalid filename.' }); return true; }
  const file = path.join(dir, filename);

  if (request.method === 'GET') {
    const text = await readFile(file, 'utf8').catch(() => null);
    if (text === null) { send(response, 404, { detail: `Project '${filename}' not found.` }); return true; }
    try { send(response, 200, JSON.parse(text)); } catch (error) { send(response, 422, { detail: `Invalid JSON in '${filename}': ${error.message}` }); }
    return true;
  }
  if (request.method === 'POST') {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    let data;
    try { data = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch (error) { send(response, 422, { detail: `Invalid JSON payload: ${error.message}` }); return true; }
    await writeFile(`${file}.tmp`, JSON.stringify(data, null, 2));
    await rename(`${file}.tmp`, file);
    const info = await stat(file);
    send(response, 200, { status: 'saved', filename, size: info.size, modifiedAt: info.mtimeMs / 1000 });
    return true;
  }
  if (request.method === 'DELETE') {
    const gone = await unlink(file).then(() => true, () => false);
    send(response, gone ? 200 : 404, gone ? { status: 'deleted', filename } : { detail: `Project '${filename}' not found.` });
    return true;
  }
  send(response, 405, { detail: 'Method Not Allowed' });
  return true;
}
