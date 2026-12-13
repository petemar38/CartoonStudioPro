// The live loop end to end over real HTTP on loopback:
//   mock OpenAI-compatible LLM (SSE) -> ConversationEngine -> ResponseAssembler
//   -> PerformanceDirector -> mock Kokoro/Rhubarb server -> (scripted) playback + puppet calls
import test from 'node:test';
import assert from 'node:assert/strict';
import { startMockLlm, startMockTts } from '../scripts/mock-servers.js';
import { ConversationEngine } from '../core/conversation.js';
import { PerformanceDirector } from '../core/director.js';
import { BeatPerformer } from '../core/performer.js';
import { streamRequest, assertSafeHttpUrl } from '../core/http-stream.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { TOOL_NAME } from '../core/tool-spec.js';

const PLAYBACK_SPEEDUP = 5;      // scripted playback runs faster than real time to keep the suite quick

async function rig({ llm = {}, tts = {}, engine = {}, telemetry = null } = {}) {
  const llmServer = await startMockLlm({ port: 0, tokensPerSecond: 60, ...llm });
  const ttsServer = await startMockTts({ port: 0, latencyMs: 20, latencyPerChar: 0, ...tts });
  const t0 = performance.now();
  const clock = () => (performance.now() - t0) / 1000;
  const events = []; const puppetCalls = []; const played = [];
  const puppet = {
    scheduleMove: (move) => puppetCalls.push({ type: 'move', at: clock(), ...move }),
    scheduleReach: (reach) => puppetCalls.push({ type: 'reach', at: clock(), ...reach }),
    releaseOwners: () => {}, releaseAll: () => puppetCalls.push({ type: 'releaseAll', at: clock() }), releasePart: () => {}, autoDuration: () => 0.4,
  };
  const performer = new BeatPerformer({ puppet, face: { setExpression: () => {}, blink: () => {} } });
  const speech = {
    // Same request the Electron main process sends (see main.js 'tts:generate').
    async synthesize(text, { signal }) {
      const response = await fetch(new URL('/api/tts/generate', ttsServer.url), {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
        body: JSON.stringify({ text, voice: 'am_adam', speaker: 'am_adam', speed: 1 }),
      });
      const data = await response.json();
      if (!response.ok) throw new Error(typeof data.detail === 'object' ? data.detail.error : data.detail);
      return { audioUrl: new URL(data.audio_url, ttsServer.url).toString(), duration: data.duration, mouthCues: data.mouthCues, words: data.words };
    },
  };
  const player = {
    async play(clip, { onStart }) {
      played.push({ text: clip.text, at: clock(), audioUrl: clip.audioUrl, silent: Boolean(clip.silent) });
      onStart();
      await new Promise((resolve) => { player.finish = resolve; setTimeout(resolve, (clip.duration * 1000) / PLAYBACK_SPEEDUP); });
      return { completed: true };
    },
    stop() { player.finish?.(); },
  };
  const director = new PerformanceDirector({ tts: speech, fallback: (text) => { const s = createProceduralSpeech(text, 1); return { duration: s.duration, mouthCues: s.cues }; }, player, performer, clock, onEvent: (event) => events.push({ from: 'director', ...event }) });
  const conversation = new ConversationEngine({
    config: { baseUrl: `${llmServer.url}/v1`, model: 'mock-lfm', ...engine },
    transport: { stream: (request, options) => streamRequest(request, options) },
    director,
    getTelemetry: () => telemetry,
    onEvent: (event) => events.push({ from: 'engine', time: clock(), ...event }),
  });
  const close = async () => { await llmServer.close(); await ttsServer.close(); };
  return { conversation, director, events, puppetCalls, played, llmServer, ttsServer, clock, close };
}

const first = (events, type) => events.find((event) => event.type === type);

test('sentence 1 is synthesised and performed while the model is still decoding sentence 2', async () => {
  const r = await rig({ llm: { tokensPerSecond: 40 } });
  try {
    const result = await r.conversation.ask({ text: 'scene:hello' });
    assert.equal(result.ok, true);
    assert.equal(result.beats, 2);
    assert.equal(result.usedNativeTools, true);
    const streamEnd = first(r.events, 'stream-end').time;
    const beats = r.events.filter((event) => event.type === 'beat');
    const firstTts = r.events.filter((event) => event.type === 'tts-start')[0].time;
    const firstPlay = first(r.events, 'chunk-start').time;
    assert.ok(firstTts < beats[0].time, `speech for sentence 1 was requested (${firstTts.toFixed(2)} s) before its tool call even closed (${beats[0].time.toFixed(2)} s)`);
    assert.ok(firstPlay < streamEnd, `sentence 1 started playing at ${firstPlay.toFixed(2)} s; the model finished decoding at ${streamEnd.toFixed(2)} s`);
    assert.ok(beats[1].time - firstPlay > 0.3, 'sentence 2 was still being decoded for a while after sentence 1 began');
    assert.deepEqual(r.played.map((clip) => clip.text), ['Hello!', 'I am Cornelius.', 'I can move every joint on my own now.']);
    assert.ok(r.played.every((clip) => clip.audioUrl.startsWith(r.ttsServer.url) && !clip.silent), 'audio came from the speech server');
    // Motions were scheduled with the speech, including word-synced ones.
    assert.ok(r.puppetCalls.filter((call) => call.type === 'move').length >= 10);
    assert.ok(r.puppetCalls.some((call) => call.type === 'move' && call.at < streamEnd), 'the puppet was already moving before the stream ended');
    // The speech server was asked per sentence with the request shape of schemas.py.
    assert.deepEqual(r.ttsServer.state.requests.map((request) => request.text), ['Hello!', 'I am Cornelius.', 'I can move every joint on my own now.']);
    assert.deepEqual(Object.keys(r.ttsServer.state.requests[0]).sort(), ['at', 'speaker', 'speed', 'text', 'voice']);
    assert.equal(r.ttsServer.state.maxActive, 1);
  } finally { await r.close(); }
});

test('the request: tools, protocol prompt, desktop context, streaming', async () => {
  const telemetry = { time: new Date(2026, 0, 6, 14, 2).getTime(), idleSeconds: 3, idleState: 'active', activeWindow: { app: 'Code', title: 'main.js - cornelius-avatar' }, system: { cpuLoad: 0.41, onBattery: false } };
  const r = await rig({ telemetry });
  try {
    await r.conversation.ask({ text: 'scene:nose' });
    const body = r.llmServer.state.requests[0];
    assert.equal(body.stream, true); assert.equal(body.model, 'mock-lfm');
    assert.equal(body.tools[0].function.name, TOOL_NAME); assert.equal(body.tool_choice, 'auto');
    assert.equal(body.messages[0].role, 'system');
    assert.match(body.messages[0].content, /You are Cornelius/); assert.match(body.messages[0].content, /call the perform tool/);
    const user = body.messages[body.messages.length - 1];
    assert.equal(user.role, 'user');
    assert.equal(user.content, '[desktop] app="Code"; window="main.js - cornelius-avatar"; idle=3s; time=Tue 14:02; cpu=41%\nscene:nose');
  } finally { await r.close(); }
});

test('reasoning (reasoning_content or <think>) is surfaced but never spoken, in every wire format', async () => {
  for (const [style, reasoning] of [['tool_calls', 'field'], ['lfm', 'tags'], ['jsonl', 'tags'], ['hermes', 'field'], ['prose', 'tags']]) {
    const r = await rig({ llm: { style, reasoning, tokensPerSecond: 0 } });
    try {
      const result = await r.conversation.ask({ text: 'scene:shrug' });
      assert.equal(result.ok, true, style);
      assert.equal(result.spokenText, "I don't know, man.", style);
      assert.deepEqual(r.played.map((clip) => clip.text), ["I don't know, man."], style);
      const thought = r.events.filter((event) => event.type === 'reasoning').map((event) => event.text).join('');
      assert.ok(thought.length > 10, `${style}: reasoning was reported`);
      assert.ok(r.ttsServer.state.requests.every((request) => !/Shrug exactly|decide how to act/.test(request.text)), `${style}: reasoning never reached the speech server`);
      assert.deepEqual(r.events.filter((event) => event.type === 'state').map((event) => event.state).slice(0, 2), ['thinking', 'answering'], style);
      if (style !== 'prose') assert.ok(r.puppetCalls.some((call) => call.type === 'move'), `${style}: motions were scheduled`);
    } finally { await r.close(); }
  }
});

test('a server that rejects the tools parameter gets inline JSON instead, and that is remembered', async () => {
  const r = await rig({ llm: { rejectTools: true, tokensPerSecond: 0 } });
  try {
    const result = await r.conversation.ask({ text: 'scene:nose' });
    assert.equal(result.ok, true);
    assert.equal(result.usedNativeTools, false);
    assert.equal(result.spokenText, 'Sure. Right on the nose.');
    assert.equal(r.llmServer.state.requests.length, 2, 'one rejected attempt, one retry');
    assert.ok(r.llmServer.state.requests[0].tools && !r.llmServer.state.requests[1].tools);
    assert.match(r.llmServer.state.requests[1].messages[0].content, /Reply ONLY with JSON objects/);
    assert.ok(r.puppetCalls.some((call) => call.type === 'reach'), 'the inline payload still drives the puppet');
    await r.conversation.ask({ text: 'scene:shrug' });
    assert.equal(r.llmServer.state.requests.length, 3, 'no second rejected attempt');
    assert.ok(!r.llmServer.state.requests[2].tools);
  } finally { await r.close(); }
});

test('what is learned about one server (no tools, orphan </think>) is not applied to another', async () => {
  const quirky = await rig({ llm: { rejectTools: true, reasoning: 'orphan', tokensPerSecond: 0 } });
  const plain = await startMockLlm({ port: 0, tokensPerSecond: 0 });
  try {
    const { conversation, llmServer, ttsServer } = quirky;
    // Turn 1 learns both habits; turn 2 uses them: one request, nothing but the answer is synthesised.
    assert.equal((await conversation.ask({ text: 'scene:shrug' })).ok, true);
    assert.equal(conversation.toolsRejected, true); assert.equal(conversation.startsInThink, true);
    const before = ttsServer.state.requests.length;
    assert.equal((await conversation.ask({ text: 'scene:nose' })).spokenText, 'Sure. Right on the nose.');
    assert.equal(llmServer.state.requests.length, 3);
    assert.deepEqual(ttsServer.state.requests.slice(before).map((request) => request.text), ['Sure. Right on the nose.']);
    // The user points the app at a different server: start from a clean slate.
    conversation.setConfig({ baseUrl: `${plain.url}/v1` });
    assert.equal(conversation.toolsRejected, false); assert.equal(conversation.startsInThink, false);
    const result = await conversation.ask({ text: 'scene:nose' });
    assert.equal(result.ok, true); assert.equal(result.usedNativeTools, true); assert.equal(result.spokenText, 'Sure. Right on the nose.');
    assert.ok(plain.state.requests[0].tools, 'native tool calls are tried again');
    // Unrelated settings keep what was learned.
    conversation.toolsRejected = true; conversation.setConfig({ temperature: 0.2 });
    assert.equal(conversation.toolsRejected, true);
  } finally { await quirky.close(); await plain.close(); }
});

test('a learned "starts inside <think>" habit is dropped again when a reply shows it no longer holds', async () => {
  const r = await rig({ llm: { style: 'prose', reasoning: 'none', tokensPerSecond: 0 }, engine: { toolMode: 'none' } });
  try {
    r.conversation.startsInThink = true;                     // as if learned from an earlier orphan </think>
    const result = await r.conversation.ask({ text: 'scene:nose' });
    assert.equal(result.ok, true);
    assert.equal(result.spokenText, 'Sure. Right on the nose.', 'the reply is spoken, not swallowed as reasoning');
    assert.equal(r.conversation.startsInThink, false);
    // An explicit setting is never unlearned.
    r.conversation.setConfig({ startsInThink: true });
    await r.conversation.ask({ text: 'scene:nose' });
    assert.equal(r.conversation.startsInThink, true);
  } finally { await r.close(); }
});

test('history replays the turn in the shape the model produced, and is trimmed', async () => {
  const r = await rig({ llm: { tokensPerSecond: 0 }, engine: { historyTurns: 2 } });
  try {
    await r.conversation.ask({ text: 'scene:nose' });
    const turn = r.conversation.history;
    assert.deepEqual(turn.map((message) => message.role), ['user', 'assistant', 'tool']);
    assert.equal(turn[1].tool_calls[0].function.name, TOOL_NAME);
    assert.equal(JSON.parse(turn[1].tool_calls[0].function.arguments).say, 'Sure. Right on the nose.');
    assert.equal(turn[2].tool_call_id, turn[1].tool_calls[0].id);
    assert.ok(!JSON.stringify(turn).includes('reasoning'), 'reasoning is not fed back');
    await r.conversation.ask({ text: 'scene:shrug' });       // inline (LFM style) reply
    await r.conversation.ask({ text: 'scene:cross' });
    const users = r.conversation.history.filter((message) => message.role === 'user').map((message) => message.content);
    assert.deepEqual(users, ['scene:shrug', 'scene:cross'], 'only the last two exchanges are kept');
    const sent = r.llmServer.state.requests[2].messages;
    assert.ok(sent.some((message) => message.role === 'assistant' && /tool_call_start/.test(message.content || '')), 'inline replies are replayed as text');
    const spoken = await rig({ llm: { tokensPerSecond: 0 }, engine: { historyFormat: 'spoken' } });
    try {
      await spoken.conversation.ask({ text: 'scene:nose' });
      assert.deepEqual(spoken.conversation.history[1], { role: 'assistant', content: 'Sure. Right on the nose.' });
    } finally { await spoken.close(); }
  } finally { await r.close(); }
});

test('cancel stops the stream, the speech and the puppet; a new question interrupts the old one', async () => {
  const r = await rig({ llm: { tokensPerSecond: 30 } });
  try {
    const pending = r.conversation.ask({ text: 'scene:think' });
    await new Promise((resolve) => setTimeout(resolve, 400));
    r.conversation.cancel();
    const result = await pending;
    assert.equal(result.ok, false); assert.equal(result.cancelled, true);
    const beatsAtCancel = r.events.filter((event) => event.type === 'beat').length;
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(r.events.filter((event) => event.type === 'beat').length, beatsAtCancel, 'nothing arrives after the cancel');
    assert.equal(r.conversation.busy, false);
    assert.equal(r.conversation.history.length, 0, 'a cancelled turn is not remembered');
    // Cancel in the middle of a tool call (its sentence is known, its motions are still decoding):
    // the half-decoded beat must not be flushed into the director afterwards.
    const midCall = r.conversation.ask({ text: 'scene:hello' });
    for (let i = 0; i < 200 && !r.events.some((event) => event.type === 'tts-start' && event.text === 'Hello!'); i += 1) await new Promise((resolve) => setTimeout(resolve, 10));
    assert.ok(!r.events.some((event) => event.type === 'beat' && event.beat.say.startsWith('Hello')), 'the first beat is still being decoded');
    r.conversation.cancel();
    assert.equal((await midCall).cancelled, true);
    const marks = { beats: r.events.filter((event) => event.type === 'beat').length, tts: r.ttsServer.state.requests.length, played: r.played.length };
    await new Promise((resolve) => setTimeout(resolve, 400));
    assert.deepEqual({ beats: r.events.filter((event) => event.type === 'beat').length, tts: r.ttsServer.state.requests.length, played: r.played.length }, marks, 'no beat, speech request or playback after the cancel');
    assert.equal(r.director.idle, true, 'the director is idle again');
    // Interrupt by asking again.
    const firstAsk = r.conversation.ask({ text: 'scene:bow' });
    await new Promise((resolve) => setTimeout(resolve, 150));
    const second = await r.conversation.ask({ text: 'scene:nose' });
    assert.equal((await firstAsk).cancelled, true);
    assert.equal(second.ok, true); assert.equal(second.spokenText, 'Sure. Right on the nose.');
    assert.ok(!r.played.some((clip) => /Thank you|whole show/.test(clip.text) && clip.at > r.played.find((entry) => entry.text === 'Sure. Right on the nose.').at), 'nothing of the interrupted turn is played after the new one starts');
    assert.equal(r.director.idle, true);
  } finally { await r.close(); }
});

test('desktop triggers become prompts, but never interrupt a turn in progress', async () => {
  const r = await rig({ llm: { tokensPerSecond: 0 } });
  try {
    const busy = r.conversation.ask({ text: 'scene:shrug' });
    const skipped = await r.conversation.ask({ trigger: { type: 'focus_change', from: 'Firefox', to: 'Code', title: 'main.js' } });
    assert.deepEqual(skipped, { ok: false, skipped: true, error: 'busy' });
    await busy;
    const result = await r.conversation.ask({ trigger: { type: 'focus_change', from: 'Firefox', to: 'Code', title: 'main.js' } });
    assert.equal(result.ok, true);
    const sent = r.llmServer.state.requests[r.llmServer.state.requests.length - 1].messages.at(-1).content;
    assert.match(sent, /^\[event\] The user switched from "Firefox" to "Code" \(window "main\.js"\)\. React out loud in ONE short sentence/);
  } finally { await r.close(); }
});

test('errors: unreachable model, HTTP errors and a failing speech server are reported, not thrown', async () => {
  const r = await rig({ llm: { tokensPerSecond: 0 }, tts: { fail: true } });
  try {
    const silent = await r.conversation.ask({ text: 'scene:nose' });
    assert.equal(silent.ok, true, 'the turn still completes');
    assert.deepEqual(r.played.map((clip) => [clip.text, clip.silent, clip.audioUrl]), [['Sure. Right on the nose.', true, null]]);
    assert.ok(r.puppetCalls.some((call) => call.type === 'reach'), 'the puppet still performs');
    assert.match(first(r.events, 'tts-error').message, /Kokoro is not loaded/);
  } finally { await r.close(); }

  const dead = await rig();
  await dead.llmServer.close();
  try {
    const result = await dead.conversation.ask({ text: 'hello' });
    assert.equal(result.ok, false);
    assert.match(result.error, /Could not reach the language model/);
    assert.equal(dead.conversation.busy, false);
  } finally { await dead.ttsServer.close(); }

  const wrong = await rig({ engine: { baseUrl: 'http://127.0.0.1:1/nope' } });
  try {
    const result = await wrong.conversation.ask({ text: 'hello' });
    assert.equal(result.ok, false);
  } finally { await wrong.close(); }
});

test('only plain http(s) URLs without credentials are ever requested', () => {
  assert.doesNotThrow(() => assertSafeHttpUrl('http://127.0.0.1:8080/v1/chat/completions'));
  for (const bad of ['file:///etc/passwd', 'ftp://host/x', 'http://user:pass@host/', 'not a url', '']) assert.throws(() => assertSafeHttpUrl(bad), /URL/);
});
