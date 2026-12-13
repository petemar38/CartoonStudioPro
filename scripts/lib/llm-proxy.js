// The /api/llm routes for the Node dev server (scripts/dev-server.js). The
// production twin is server/studiov4_routes.py; both read
// server/llm_providers.json and behave the same way:
//
//   GET  /api/llm/providers                        -> { default, providers: [{ id, label, model, toolMode, ... available }] }
//   POST /api/llm/<id>/v1/chat/completions         -> the provider's streamed answer, passed through unchanged
//
// The page never holds a key and never picks the model: the server sets
// `model`, caps `max_tokens`, merges the provider's `extraBody` and adds the
// key from the environment (or server/secrets.env).
import { readFile } from 'node:fs/promises';

const MAX_BODY_BYTES = 512 * 1024;
const ROUTE = /^\/api\/llm\/([a-z0-9_-]+)\/v1\/chat\/completions$/;

export async function loadProviders(file) {
  const config = JSON.parse(await readFile(file, 'utf8'));
  if (!config?.providers || typeof config.providers !== 'object') throw new Error(`${file}: no "providers"`);
  return config;
}

/** KEY=VALUE lines (# comments, optional quotes). A missing file is an empty set. */
export async function readSecrets(file) {
  let text = '';
  try { text = await readFile(file, 'utf8'); } catch { return {}; }
  const out = {};
  for (const line of text.split(/\r?\n/)) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/.exec(line);
    if (!match || line.trimStart().startsWith('#')) continue;
    out[match[1]] = match[2].replace(/^(['"])(.*)\1$/, '$2');
  }
  return out;
}

export function keyFor(provider, env) {
  return provider.keyEnv ? String(env[provider.keyEnv] || '').trim() : '';
}

/** What the page may know about the providers: never a key or a key's name. */
export function publicProviders(config, env) {
  const providers = Object.entries(config.providers).map(([id, provider]) => ({
    id,
    label: provider.label || id,
    model: provider.model,
    toolMode: provider.toolMode || 'inline',
    startsInThink: Boolean(provider.startsInThink),
    maxTokens: provider.maxTokens || 1024,
    temperature: provider.temperature ?? 0.6,
    available: !provider.keyEnv || Boolean(keyFor(provider, env)),
  }));
  return { default: config.default in config.providers ? config.default : providers[0]?.id || null, providers };
}

/**
 * The request to send upstream for what the page sent.
 * @returns { url, headers, body } | { status, error }
 */
export function upstreamRequest(provider, clientBody, env) {
  if (!clientBody || typeof clientBody !== 'object' || !Array.isArray(clientBody.messages)) return { status: 400, error: 'Expected a chat completion request with "messages".' };
  const key = keyFor(provider, env);
  if (provider.keyEnv && !key) return { status: 503, error: `${provider.label || 'This provider'} has no API key on the server (${provider.keyEnv}).` };
  const cap = Number(provider.maxTokens) || 1024;
  const asked = Number(clientBody.max_tokens);
  const body = { ...clientBody, ...(provider.extraBody || {}), model: provider.model, max_tokens: Number.isFinite(asked) && asked > 0 ? Math.min(asked, cap) : cap };
  const headers = { 'Content-Type': 'application/json', Accept: 'text/event-stream' };
  if (key) headers.Authorization = `Bearer ${key}`;
  return { url: `${String(provider.baseUrl).replace(/\/+$/, '')}/chat/completions`, headers, body };
}

function sendJson(response, status, value) {
  response.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  response.end(JSON.stringify(value));
}

function readBody(request) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    request.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY_BYTES) { reject(Object.assign(new Error('The prompt is too large.'), { status: 413 })); request.destroy(); return; }
      chunks.push(chunk);
    });
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    request.on('error', reject);
  });
}

/**
 * Handles the /api/llm routes; returns false for any other URL.
 * @param getConfig  () => Promise<{ config, env }>  (read per request, so edits apply without a restart)
 */
export async function handleLlmRoute(request, response, { getConfig, fetch: fetchImpl = globalThis.fetch }) {
  const url = new URL(request.url, 'http://localhost');
  if (url.pathname === '/api/llm/providers' && request.method === 'GET') {
    const { config, env } = await getConfig();
    sendJson(response, 200, publicProviders(config, env));
    return true;
  }
  const match = ROUTE.exec(url.pathname);
  if (!match) return false;
  if (request.method !== 'POST') { sendJson(response, 405, { error: 'POST only.' }); return true; }
  const { config, env } = await getConfig();
  const provider = config.providers[match[1]];
  if (!provider) { sendJson(response, 404, { error: `Unknown language model provider "${match[1]}".` }); return true; }
  let clientBody;
  try { clientBody = JSON.parse(await readBody(request)); } catch (error) { sendJson(response, error.status || 400, { error: error.status ? error.message : 'The request is not JSON.' }); return true; }
  const upstream = upstreamRequest(provider, clientBody, env);
  if (upstream.error) { sendJson(response, upstream.status, { error: upstream.error }); return true; }

  const abort = new AbortController();
  response.on('close', () => { if (!response.writableEnded) abort.abort(); });
  let answer;
  try {
    answer = await fetchImpl(upstream.url, { method: 'POST', headers: upstream.headers, body: JSON.stringify(upstream.body), signal: abort.signal });
  } catch (error) {
    if (!abort.signal.aborted) sendJson(response, 502, { error: `${provider.label || match[1]} could not be reached: ${error?.cause?.code || error.message}` });
    return true;
  }
  response.writeHead(answer.status, { 'Content-Type': answer.headers.get('content-type') || 'text/event-stream', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
  try {
    if (answer.body) for await (const chunk of answer.body) response.write(chunk);
  } catch { /* the page went away, or the provider cut the stream */ }
  response.end();
  return true;
}
