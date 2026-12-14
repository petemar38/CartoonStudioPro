#!/usr/bin/env node
// Stand-ins for the two servers the live loop talks to, for development and
// for the end-to-end tests. Loopback only; no external network.
//
//   node scripts/mock-servers.js [--llm-port 8080] [--tts-port 8000] [--tps 25]
//        [--style tool_calls|tool_beats|lfm|hermes|jsonl|puppet|prose]
//        [--reasoning field|tags|orphan|none] [--tts-latency 300] [--reject-tools]
//
// LLM mock : OpenAI-compatible POST /v1/chat/completions (SSE when stream=true).
//            Replies with the scripted demo scenes (core/demo-script.js), picked
//            by keywords in the last user message or "scene:<id>". Asked to push,
//            pull, climb, jump or hide while Cornelius roams the desktop, it acts
//            on the first window of the [stage] line.
// TTS mock : POST /api/tts/generate with the request/response shape of
//            schemas.py (TTSGenerateRequest -> TTSGenerateResponse). Audio is a
//            generated WAV (soft tone per voiced span), not real speech.
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { matchDemoScene, setScene } from '../core/demo-script.js';
import { scriptToSseFrames } from '../core/mock-llm.js';
import { createProceduralSpeech } from '../renderer/visemes.js';

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function readJson(request, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let body = '';
    request.setEncoding('utf8');
    request.on('data', (chunk) => { body += chunk; if (body.length > limit) { reject(new Error('body too large')); request.destroy(); } });
    request.on('end', () => { try { resolve(body ? JSON.parse(body) : {}); } catch (error) { reject(error); } });
    request.on('error', reject);
  });
}

function sendJson(response, status, value) {
  const body = JSON.stringify(value);
  response.writeHead(status, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body), 'Access-Control-Allow-Origin': '*' });
  response.end(body);
}

/** 16-bit mono WAV with a quiet tone during voiced cues (so playback is audible but obviously synthetic). */
export function synthesizeWav(cues, duration, sampleRate = 16000) {
  const samples = Math.max(1, Math.round(duration * sampleRate));
  const data = Buffer.alloc(44 + samples * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + samples * 2, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(sampleRate, 24);
  data.writeUInt32LE(sampleRate * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(samples * 2, 40);
  const pitch = { A: 140, B: 180, C: 200, D: 170, E: 160, F: 150, G: 190, H: 175 };
  for (const cue of cues) {
    if (cue.value === 'X') continue;
    const from = Math.round(cue.start * sampleRate); const to = Math.min(samples, Math.round(cue.end * sampleRate));
    for (let i = from; i < to; i += 1) {
      const t = i / sampleRate; const edge = Math.min(1, (i - from) / 160, (to - i) / 160);
      data.writeInt16LE(Math.round(Math.sin(2 * Math.PI * (pitch[cue.value] || 170) * t) * 5000 * edge), 44 + i * 2);
    }
  }
  return data;
}

export function startMockLlm({ port = 8080, tokensPerSecond = 25, style = null, reasoning = null, rejectTools = false, log = () => {} } = {}) {
  const state = { requests: [], counter: 0 };
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'GET' && url.pathname.endsWith('/models')) {
        sendJson(response, 200, { object: 'list', data: [{ id: 'mock-lfm', object: 'model' }] });
        return;
      }
      if (request.method !== 'POST' || !url.pathname.endsWith('/chat/completions')) { sendJson(response, 404, { error: { message: 'not found' } }); return; }
      const body = await readJson(request);
      state.requests.push(body);
      if (!Array.isArray(body.messages) || !body.messages.length) { sendJson(response, 400, { error: { message: 'messages is required' } }); return; }
      if (rejectTools && body.tools) {
        sendJson(response, 400, { error: { message: 'tools param requires --jinja flag', type: 'invalid_request_error' } });
        return;
      }
      const lastUser = [...body.messages].reverse().find((message) => message.role === 'user');
      const userText = typeof lastUser?.content === 'string' ? lastUser.content : '';
      const scene = setScene(userText) || matchDemoScene(userText, state.counter);
      state.counter += 1;
      const reply = { ...scene.reply };
      // On the desktop the mock reads the [stage] line as a model would: where the demo's own window is not on the
      // stage, a desktop scene is played on the window the user names (by a word of its title), else on the first one listed.
      const lines = typeof lastUser?.content === 'string' ? lastUser.content.split('\n') : [];
      const stageLine = lines.find((line) => line.startsWith('[stage]'));
      if (scene.stage && stageLine && !/Cornelius demo window/.test(stageLine)) {
        const listed = [...stageLine.matchAll(/(?:^|[:;] )(\d+) "([^"]+)"/g)].map((match) => match[2]);
        const said = lines.filter((line) => !/^\[(desktop|stage|script)\]/.test(line)).join(' ').toLowerCase();
        const named = listed.find((title) => title.toLowerCase().split(/[^a-z0-9]+/).some((word) => word.length >= 4 && said.includes(word)));
        const target = named || listed[0];
        if (target) {
          const retarget = (act) => (act && typeof act === 'object' && act.window === 'demo' ? { ...act, window: target } : act);
          reply.beats = reply.beats.map((beat) => (beat.act ? { ...beat, act: Array.isArray(beat.act) ? beat.act.map(retarget) : retarget(beat.act) } : beat));
        }
      }
      const wanted = url.searchParams.get('style') || style;
      if (wanted === 'prose') { reply.content = reply.beats.map((beat) => beat.say).filter(Boolean).join(' '); reply.beats = []; }
      else if (wanted) reply.beatStyle = wanted;
      else if (!body.tools && (reply.beatStyle === 'tool_calls' || reply.beatStyle === 'tool_beats')) reply.beatStyle = 'jsonl';   // no tools offered: answer inline
      const reasoningStyle = url.searchParams.get('reasoning') || reasoning;
      if (reasoningStyle === 'none') delete reply.reasoning;
      else if (reasoningStyle) { reply.reasoningStyle = reasoningStyle; reply.reasoning ||= 'Let me decide how to act this out.'; }
      log(`llm: scene=${scene.id} style=${reply.beatStyle || 'prose'} stream=${body.stream !== false}`);

      const frames = scriptToSseFrames(reply, { model: body.model || 'mock-lfm' });
      if (body.stream === false) {
        sendJson(response, 200, { id: 'chatcmpl-mock', object: 'chat.completion', choices: [{ index: 0, message: { role: 'assistant', content: reply.beats.map((beat) => JSON.stringify(beat)).join('\n') }, finish_reason: 'stop' }] });
        return;
      }
      response.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive', 'Access-Control-Allow-Origin': '*' });
      let closed = false;
      request.on('close', () => { closed = true; });
      const rate = Number(url.searchParams.get('tps')) || tokensPerSecond;
      for (const frame of frames) {
        if (closed) return;
        response.write(frame);
        if (rate > 0) await sleep(1000 / rate);
      }
      response.end();
    } catch (error) {
      if (!response.headersSent) sendJson(response, 500, { error: { message: error.message } }); else response.end();
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(done); }) })));
}

export function startMockTts({ port = 8000, latencyMs = 250, latencyPerChar = 6, fail = false, log = () => {} } = {}) {
  const audio = new Map();
  const state = { requests: [], active: 0, maxActive: 0 };
  let sequence = 0;
  const server = http.createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    try {
      if (request.method === 'GET' && url.pathname.startsWith('/audio/')) {
        const wav = audio.get(url.pathname.slice(7));
        if (!wav) { response.writeHead(404); response.end(); return; }
        response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': wav.length, 'Access-Control-Allow-Origin': '*', 'Accept-Ranges': 'bytes' });
        response.end(wav);
        return;
      }
      if (request.method !== 'POST' || url.pathname !== '/api/tts/generate') { sendJson(response, 404, { detail: 'Not Found' }); return; }
      const body = await readJson(request);
      // Mirrors TTSGenerateRequest: text is required; voice/speed/speaker/instruct optional.
      if (typeof body.text !== 'string') { sendJson(response, 422, { detail: [{ loc: ['body', 'text'], msg: 'Field required', type: 'missing' }] }); return; }
      if (fail) { sendJson(response, 500, { detail: { error: 'Kokoro is not loaded' } }); return; }
      state.requests.push({ ...body, at: Date.now() });
      state.active += 1; state.maxActive = Math.max(state.maxActive, state.active);
      await sleep(latencyMs + latencyPerChar * body.text.length);
      state.active -= 1;
      const speech = createProceduralSpeech(body.text, Number(body.speed) || 1);
      const id = `${sequence += 1}.wav`;
      audio.set(id, synthesizeWav(speech.cues, speech.duration));
      if (audio.size > 64) audio.delete(audio.keys().next().value);
      log(`tts: ${JSON.stringify(body.text.slice(0, 50))} voice=${body.voice} -> ${speech.duration.toFixed(2)}s`);
      // Mirrors TTSGenerateResponse exactly: audio_url, duration, mouthCues.
      sendJson(response, 200, { audio_url: `/audio/${id}`, duration: speech.duration, mouthCues: speech.cues.map((cue) => ({ start: cue.start, end: cue.end, value: cue.value })) });
    } catch (error) {
      if (!response.headersSent) sendJson(response, 400, { detail: error.message }); else response.end();
    }
  });
  return new Promise((resolve) => server.listen(port, '127.0.0.1', () => resolve({ server, state, url: `http://127.0.0.1:${server.address().port}`, close: () => new Promise((done) => { server.closeAllConnections?.(); server.close(done); }) })));
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const args = process.argv.slice(2);
  const option = (name, fallback) => { const index = args.indexOf(`--${name}`); return index >= 0 ? args[index + 1] : fallback; };
  const log = (line) => console.log(`[mock] ${line}`);
  const llm = await startMockLlm({ port: Number(option('llm-port', 8080)), tokensPerSecond: Number(option('tps', 25)), style: option('style', null), reasoning: option('reasoning', null), rejectTools: args.includes('--reject-tools'), log });
  const tts = await startMockTts({ port: Number(option('tts-port', 8000)), latencyMs: Number(option('tts-latency', 250)), log });
  console.log(`Mock LLM  ${llm.url}/v1/chat/completions`);
  console.log(`Mock TTS  ${tts.url}/api/tts/generate`);
  console.log('Ask about: hello, "I don\'t know", nose, idea, sunday, bow  (or "scene:<id>"); while he roams the desktop: push, climb, jump, hide, pull. Ctrl+C to stop.');
}
