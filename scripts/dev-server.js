#!/usr/bin/env node
// Development server for studio v4, standing in for the FastAPI app on the box.
// It serves the page at /studiov4/ exactly as server/studiov4_routes.py does,
// answers /api/llm/* the same way (scripts/lib/llm-proxy.js), and passes the
// speech routes through to a speech server.
//
//   node scripts/dev-server.js [--port 8004] [--tts http://127.0.0.1:8000] [--mock]
//
//   --mock   start the avatar's mock LLM and mock Kokoro in-process (no network,
//            no keys): speech goes to the mock, and a "mock" provider is offered
//            and selected. The real providers stay listed.
//   --tts    where /api/tts/generate and the audio files live (default: the box's
//            port on this machine, 127.0.0.1:8000; ignored with --mock).
import { handleProjectsRoute } from './lib/projects-route.js';
import { handleStockAudio } from './lib/stock-audio.js';
import { createExportRoute } from './lib/export-route.js';
import http from 'node:http';
import path from 'node:path';
import { readFile, stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { handleLlmRoute, loadProviders, readSecrets } from './lib/llm-proxy.js';
import { startMockLlm, startMockTts } from './mock-servers.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MOUNT = '/studiov4';
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.fbx': 'application/octet-stream', '.png': 'image/png',
  '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8',
};
// Never served, mirroring the FastAPI mount: the server folder (keys), dot files, dependencies.
const HIDDEN = /(^|\/)(\.[^/]|server(\/|$)|node_modules(\/|$)|tools\/verify\/out(\/|$))/;
const SPEECH_ROUTES = /^\/(api\/tts\/generate|api\/audio\/|static\/audio\/|audio\/)/;

export async function startDevServer({ port = 8004, tts = 'http://127.0.0.1:8000', mock = false, projectsDir = path.join(ROOT, '.projects'), exportsDir = path.join(ROOT, '.exports'), log = console.log } = {}) {
  let mocks = null;
  if (mock) {
    const [llm, speech] = await Promise.all([startMockLlm({ port: 0, tokensPerSecond: 60 }), startMockTts({ port: 0, latencyMs: 120, latencyPerChar: 2 })]);
    mocks = { llm, speech };
    tts = speech.url;
  }
  const getConfig = async () => {
    const config = await loadProviders(path.join(ROOT, 'server', 'llm_providers.json'));
    const env = { ...await readSecrets(path.join(ROOT, 'server', 'secrets.env')), ...process.env };
    if (mocks) {
      config.providers = { mock: { label: 'Mock (scripted demo replies)', baseUrl: `${mocks.llm.url}/v1`, model: 'mock-lfm', toolMode: 'inline', maxTokens: 1024 }, ...config.providers };
      config.default = 'mock';
    }
    return { config, env };
  };

  const handleExport = createExportRoute({ videoDir: exportsDir });
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (await handleLlmRoute(request, response, { getConfig })) return;
      if (await handleProjectsRoute(request, response, { dir: projectsDir })) return;
      if (handleStockAudio(request, response)) return;
      if (await handleExport(request, response)) return;
      if (SPEECH_ROUTES.test(url.pathname)) { await passThrough(request, response, new URL(url.pathname + url.search, tts)); return; }
      if (url.pathname === '/' || url.pathname === MOUNT) { response.writeHead(302, { Location: `${MOUNT}/` }); response.end(); return; }
      if (!url.pathname.startsWith(`${MOUNT}/`)) { notFound(response); return; }
      let relative = decodeURIComponent(url.pathname.slice(MOUNT.length + 1)) || 'index.html';
      if (relative.endsWith('/')) relative += 'index.html';
      const file = path.resolve(ROOT, relative);
      if (!file.startsWith(ROOT + path.sep) || HIDDEN.test(path.relative(ROOT, file).split(path.sep).join('/'))) { notFound(response); return; }
      const info = await stat(file).catch(() => null);
      if (!info?.isFile()) { notFound(response); return; }
      const body = await readFile(file);
      response.writeHead(200, { 'Content-Type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Content-Length': body.length, 'Cache-Control': 'no-cache' });
      response.end(request.method === 'HEAD' ? undefined : body);
    } catch (error) {
      log(`[dev] ${request.method} ${url.pathname}: ${error.message}`);
      if (!response.headersSent) { response.writeHead(500, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: error.message })); } else response.end();
    }
  });
  await new Promise((resolve) => server.listen(port, '127.0.0.1', resolve));
  const address = `http://127.0.0.1:${server.address().port}`;
  return {
    server, url: address, page: `${address}${MOUNT}/`, mocks, tts,
    close: async () => {
      server.closeAllConnections?.();
      await new Promise((done) => server.close(done));
      await mocks?.llm.close(); await mocks?.speech.close();
    },
  };
}

function notFound(response) {
  response.writeHead(404, { 'Content-Type': 'application/json' });
  response.end(JSON.stringify({ detail: 'Not Found' }));
}

async function passThrough(request, response, target) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  let answer;
  try {
    answer = await fetch(target, {
      method: request.method,
      headers: { 'Content-Type': request.headers['content-type'] || 'application/json', ...(request.headers.range ? { Range: request.headers.range } : {}) },
      body: ['GET', 'HEAD'].includes(request.method) ? undefined : Buffer.concat(chunks),
    });
  } catch (error) {
    response.writeHead(502, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ detail: `The speech server at ${target.origin} is not reachable (${error?.cause?.code || error.message}).` }));
    return;
  }
  const headers = {};
  for (const name of ['content-type', 'content-length', 'accept-ranges', 'content-range']) { const value = answer.headers.get(name); if (value) headers[name] = value; }
  response.writeHead(answer.status, headers);
  if (answer.body) for await (const chunk of answer.body) response.write(chunk);
  response.end();
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : fallback; };
  const dev = await startDevServer({ port: Number(option('port', 8004)), tts: option('tts', 'http://127.0.0.1:8000'), mock: args.includes('--mock') });
  console.log(`Studio v4  ${dev.page}`);
  console.log(dev.mocks ? `Mocks      LLM ${dev.mocks.llm.url}, speech ${dev.mocks.speech.url}` : `Speech     ${dev.tts}`);
  console.log('Ctrl+C to stop.');
}
