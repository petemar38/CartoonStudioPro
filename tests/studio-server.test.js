// The dev server (scripts/dev-server.js) and its /api/llm routes
// (scripts/lib/llm-proxy.js): the same contract server/studiov4_routes.py
// keeps on the box (tests/server/test_studiov4_routes.py).
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { publicProviders, upstreamRequest, readSecrets } from '../scripts/lib/llm-proxy.js';
import { startDevServer } from '../scripts/dev-server.js';
import { streamRequest } from '../core/http-stream.js';
import { ConversationEngine } from '../core/conversation.js';
import { PerformanceDirector } from '../core/director.js';
import { BeatPerformer } from '../core/performer.js';
import { writeFile, mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const PROVIDERS = {
  default: 'keyed',
  providers: {
    keyed: { label: 'Keyed', baseUrl: 'https://example.invalid/v1/', model: 'real-model', keyEnv: 'K', maxTokens: 100, extraBody: { reasoning_effort: 'low' } },
    open: { label: 'Open', baseUrl: 'http://127.0.0.1:1/v1', model: 'local', startsInThink: true },
  },
};

test('the page learns ids, labels and models, never a key or where it lives', () => {
  const listing = publicProviders(PROVIDERS, { K: 'sk-secret' });
  assert.equal(listing.default, 'keyed');
  assert.deepEqual(listing.providers.map((p) => [p.id, p.available]), [['keyed', true], ['open', true]]);
  assert.equal(publicProviders(PROVIDERS, {}).providers[0].available, false);
  const text = JSON.stringify(listing);
  for (const secret of ['sk-secret', 'keyEnv', '"K"', 'baseUrl', 'extraBody']) assert.ok(!text.includes(secret), secret);
});

test('upstream: the server sets the model, caps the tokens, adds its extras and the key', () => {
  const request = upstreamRequest(PROVIDERS.providers.keyed, { model: 'page-choice', messages: [{ role: 'user', content: 'hi' }], max_tokens: 5000, stream: true }, { K: 'sk-1' });
  assert.equal(request.url, 'https://example.invalid/v1/chat/completions');
  assert.equal(request.headers.Authorization, 'Bearer sk-1');
  assert.deepEqual({ model: request.body.model, max: request.body.max_tokens, effort: request.body.reasoning_effort, stream: request.body.stream }, { model: 'real-model', max: 100, effort: 'low', stream: true });
  assert.deepEqual(upstreamRequest(PROVIDERS.providers.keyed, { messages: [] }, {}), { status: 503, error: 'Keyed has no API key on the server (K).' });
  assert.equal(upstreamRequest(PROVIDERS.providers.open, { messages: [] }, {}).headers.Authorization, undefined);
  assert.equal(upstreamRequest(PROVIDERS.providers.open, { messages: [] }, {}).body.max_tokens, 1024);
  assert.equal(upstreamRequest(PROVIDERS.providers.open, { prompt: 'x' }, {}).status, 400);
});

test('secrets.env: KEY=VALUE lines, comments and quotes; a missing file is empty', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v4-'));
  const file = path.join(dir, 'secrets.env');
  await writeFile(file, '# keys\nDEEPSEEK_API_KEY = "sk-a"\nGEMINI_API_KEY=sk-b\n\nnot a line\n');
  assert.deepEqual(await readSecrets(file), { DEEPSEEK_API_KEY: 'sk-a', GEMINI_API_KEY: 'sk-b' });
  assert.deepEqual(await readSecrets(path.join(dir, 'missing.env')), {});
});

test('dev server: page under /studiov4/, server folder and dot files hidden, speech passed through', async () => {
  const dev = await startDevServer({ port: 0, mock: true, log: () => {} });
  try {
    const page = await fetch(dev.page);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Cornelius Studio v4/);
    assert.equal((await fetch(`${dev.url}/`, { redirect: 'manual' })).headers.get('location'), '/studiov4/');
    for (const hidden of ['server/llm_providers.json', 'server/studiov4_routes.py', '.gitignore', 'node_modules/three/package.json', '../package.json']) {
      assert.equal((await fetch(`${dev.page}${hidden}`)).status, 404, hidden);
    }
    const speech = await fetch(`${dev.url}/api/tts/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Hello there.', voice: 'af_bella', speed: 1.05 }) });
    const clip = await speech.json();
    assert.ok(clip.audio_url && clip.duration > 0 && clip.mouthCues.length > 0);
    const audio = await fetch(`${dev.url}${clip.audio_url}`);
    assert.equal(audio.headers.get('content-type'), 'audio/wav');
    const listing = await (await fetch(`${dev.url}/api/llm/providers`)).json();
    assert.equal(listing.default, 'mock');
    assert.deepEqual(listing.providers.map((p) => p.id), ['mock', 'deepseek', 'gemini', 'local']);
  } finally {
    await dev.close();
  }
});

test('a whole turn through the dev server: the engine streams from /api/llm/mock and the mock model sees the studio request', async () => {
  const dev = await startDevServer({ port: 0, mock: true, log: () => {} });
  try {
    const performed = [];
    const puppet = { scheduleMove: () => 0, scheduleReach: () => 0, releaseOwners: () => {}, releaseAll: () => {}, releasePart: () => {}, autoDuration: () => 0.4 };
    const performer = new BeatPerformer({ puppet, face: { setExpression: () => {}, blink: () => {} } });
    let now = 0;
    const director = new PerformanceDirector({
      tts: { synthesize: async (text) => ({ audioUrl: null, duration: 0.2, mouthCues: [], text }) },
      player: { play: async (clip, { onStart }) => { onStart?.(); performed.push(clip.text); now += clip.duration; return { completed: true }; }, stop: () => {} },
      performer, clock: () => now, sleep: async () => {},
    });
    const engine = new ConversationEngine({
      // A relative URL resolves against the dev server, as it does in the page.
      config: { baseUrl: `${dev.url}/api/llm/mock/v1`, model: 'ignored', toolMode: 'inline', systemPrompt: 'You are Cornelius on a studio stage.' },
      transport: { stream: (request, options) => streamRequest(request, options) },
      director,
    });
    const result = await engine.ask({ text: 'Touch your nose.' });
    await director.finish();
    assert.equal(result.ok, true, result.error);
    assert.ok(result.beats >= 1);
    assert.ok(performed.join(' ').length > 0, 'something was said');
    const sent = dev.mocks.llm.state.requests.at(-1);
    assert.equal(sent.model, 'mock-lfm', 'the server picked the model');
    assert.match(sent.messages[0].content, /studio stage/);
    // A provider without a key is refused with a message the page shows as it is.
    const refused = await new ConversationEngine({ config: { baseUrl: `${dev.url}/api/llm/deepseek/v1`, model: 'x', toolMode: 'inline' }, transport: { stream: (request, options) => streamRequest(request, options) }, director })
      .ask({ text: 'Hello.' });
    if (!process.env.DEEPSEEK_API_KEY) {
      assert.equal(refused.ok, false);
      assert.match(refused.error, /no API key on the server \(DEEPSEEK_API_KEY\)/);
    }
  } finally {
    await dev.close();
  }
});

test('dev server: an unreachable speech server is a clear 502, not a hang', async () => {
  const blocker = http.createServer();
  await new Promise((resolve) => blocker.listen(0, '127.0.0.1', resolve));
  const port = blocker.address().port;
  await new Promise((resolve) => blocker.close(resolve));            // nothing listens there now
  const dev = await startDevServer({ port: 0, tts: `http://127.0.0.1:${port}`, log: () => {} });
  try {
    const answer = await fetch(`${dev.url}/api/tts/generate`, { method: 'POST', body: '{}' });
    assert.equal(answer.status, 502);
    assert.match((await answer.json()).detail, /not reachable/);
  } finally {
    await dev.close();
  }
});
