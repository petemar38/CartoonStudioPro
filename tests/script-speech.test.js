// 3.3: the script model and the speech resolve cache.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from '../studio/script.js';
import { SpeechCache, resolveSpeech, scriptSentences, speechKey } from '../studio/speech-resolver.js';
import { startMockTts } from '../scripts/mock-servers.js';

/** The same call the page makes, against the mock server. */
function httpTts(url, voice = 'af_bella', speed = 1) {
  return {
    async synthesize(text) {
      const response = await fetch(`${url}/api/tts/generate`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, voice, speaker: voice, speed }) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      return { audioUrl: `${url}${data.audio_url}`, duration: data.duration, mouthCues: data.mouthCues };
    },
  };
}

const beats = (script) => script.normalized().map((item) => item.beat);

test('Script keeps stable ids through add, update, move and remove', () => {
  const script = new Script([{ say: 'One.' }, { say: 'Two.' }]);
  const events = [];
  script.onChange((change) => events.push(change.type));
  const ids = script.list().map((b) => b.id);
  assert.deepEqual(ids, ['b1', 'b2']);
  const three = script.add({ say: 'Three.' }, 1);
  assert.equal(script.indexOf(three), 1);
  script.update('b1', { say: 'Uno.', face: 'happy' });
  assert.equal(script.get('b1').say, 'Uno.');
  script.update('b1', { face: undefined });
  assert.equal('face' in script.get('b1'), false);
  script.move('b2', 0);
  assert.equal(script.list()[0].id, 'b2');
  script.remove(three);
  assert.equal(script.length, 2);
  assert.deepEqual(events, ['add', 'update', 'update', 'move', 'remove']);
  // ids never repeat after a removal
  assert.notEqual(script.add({ say: 'Four.' }), three);
  // duplicate ids in a loaded file are made unique
  assert.equal(new Set(new Script([{ id: 'x', say: 'a' }, { id: 'x', say: 'b' }]).list().map((b) => b.id)).size, 2);
});

test('normalized() keeps position for beats with nothing in them', () => {
  const script = new Script([{ say: 'Hi.' }, {}, { motions: [{ part: 'head', nod: 10 }] }]);
  const items = script.normalized();
  assert.equal(items.length, 3);
  assert.equal(items[1].beat.say, '');
  assert.equal(items[2].beat.motions.length, 1);
});

test('re-resolving an unchanged script makes no request; one edit costs one request', async () => {
  const mock = await startMockTts({ latencyMs: 0, port: 0 });
  try {
    const script = new Script([{ say: 'Hello there. How are you today?' }, { say: 'Fine, thanks.' }, { say: 'Hello there. How are you today?' }]);
    const cache = new SpeechCache();
    const tts = httpTts(mock.url);
    const options = { cache, voice: 'af_bella', speed: 1, tts };

    const first = await resolveSpeech(beats(script), options);
    const requests = mock.state.requests.length;
    assert.ok(first.ok);
    assert.equal(first.fresh, requests);
    assert.equal(first.cached, 0);
    assert.ok(requests >= 2, `a few sentences, got ${requests}`);
    assert.equal(first.total, scriptSentences(beats(script)).length, 'duplicates are resolved once');

    const second = await resolveSpeech(beats(script), options);
    assert.equal(mock.state.requests.length, requests, 'no new request');
    assert.equal(second.fresh, 0);
    assert.equal(second.cached, second.total);

    script.update('b2', { say: 'Fine, thank you.' });
    const third = await resolveSpeech(beats(script), options);
    assert.equal(third.fresh, 1);
    assert.equal(mock.state.requests.length, requests + 1);

    // A different voice or speed is a different key.
    const other = await resolveSpeech(beats(script), { ...options, voice: 'am_adam' });
    assert.equal(other.cached, 0);
    assert.ok(cache.get('Fine, thank you.', { voice: 'af_bella', speed: 1 }));
    assert.notEqual(speechKey('x', { voice: 'a', speed: 1 }), speechKey('x', { voice: 'a', speed: 1.2 }));
  } finally { await mock.close(); }
});

test('synthesizer serves the cache and rejects what was never resolved', async () => {
  const cache = new SpeechCache();
  const key = { voice: 'v', speed: 1 };
  cache.set('Hello.', key, { audioUrl: 'u', duration: 1.5, mouthCues: [{ start: 0, end: 1, value: 'A' }] });
  const synth = cache.synthesizer(key);
  assert.equal((await synth.synthesize('Hello.')).duration, 1.5);
  await assert.rejects(() => synth.synthesize('Something else.'), /not resolved/);
});

test('a failing server falls back to silent clips that are retried next time', async () => {
  const cache = new SpeechCache();
  const broken = { synthesize: async () => { throw new Error('down'); } };
  const fallback = (text) => ({ duration: text.length * 0.05, mouthCues: [] });
  const b = [{ say: 'Anything at all.', motions: [], wait: 0 }];
  const first = await resolveSpeech(b, { cache, voice: 'v', tts: broken, fallback });
  assert.equal(first.failed, 1);
  assert.equal(cache.get('Anything at all.', { voice: 'v', speed: 1 }).silent, true);
  const working = { synthesize: async () => ({ audioUrl: 'a', duration: 2, mouthCues: [] }) };
  const second = await resolveSpeech(b, { cache, voice: 'v', tts: working, fallback });
  assert.equal(second.fresh, 1);
  assert.equal(cache.get('Anything at all.', { voice: 'v', speed: 1 }).silent, false);
  const failedHard = await resolveSpeech(b, { cache: new SpeechCache(), voice: 'v', tts: broken });
  assert.equal(failedHard.ok, false);
});

test('the cache round-trips through JSON', () => {
  const cache = new SpeechCache();
  cache.set('Hi.', { voice: 'v', speed: 1 }, { audioUrl: 'u', duration: 1, mouthCues: [], words: [{ word: 'Hi', start: 0, end: 0.2 }] });
  const copy = SpeechCache.fromJSON(JSON.parse(JSON.stringify(cache)));
  assert.deepEqual(copy.get('Hi.', { voice: 'v', speed: 1 }), cache.get('Hi.', { voice: 'v', speed: 1 }));
  assert.equal(SpeechCache.fromJSON({ version: 99 }).size, 0);
});
