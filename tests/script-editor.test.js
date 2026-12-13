// 3.7: editing a beat re-times its word-anchored gesture; the editor's pure parts.
import test from 'node:test';
import assert from 'node:assert/strict';
import { parseMotions, beatPatch } from '../studio/script-editor.js';
import { Script } from '../studio/script.js';
import { SpeechCache, resolveSpeech } from '../studio/speech-resolver.js';
import { bakeScript } from '../studio/bake.js';
import { BakeBody } from '../studio/bake-body.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { loadRig } from './helpers/rig.js';

const tts = { synthesize: async (text) => { const s = createProceduralSpeech(text, 1); return { audioUrl: null, duration: s.duration, mouthCues: s.cues, words: s.words }; } };

test('parseMotions accepts arrays and says what is wrong otherwise', () => {
  assert.deepEqual(parseMotions(''), { ok: true, value: [] });
  assert.deepEqual(parseMotions('[{"part":"head","nod":15}]'), { ok: true, value: [{ part: 'head', nod: 15 }] });
  assert.equal(parseMotions('{"part":"head"}').ok, false);
  assert.equal(parseMotions('[1,2]').ok, false);
  const bad = parseMotions('[{"part":');
  assert.equal(bad.ok, false);
  assert.ok(bad.error.length > 3);
});

test('beatPatch drops empty fields and refuses bad motions', () => {
  assert.deepEqual(beatPatch({ say: 'Hi.', face: '', wait: '', motions: '' }), { ok: true, patch: { say: 'Hi.', face: undefined, wait: undefined, motions: undefined } });
  assert.equal(beatPatch({ say: 'Hi.', face: 'happy', wait: '1.5', motions: '[{"part":"head","nod":5}]' }).patch.wait, 1.5);
  assert.equal(beatPatch({ say: '', face: '', wait: '', motions: 'nope' }).ok, false);
});

async function bake(script, body, withMotions = true) {
  const items = script.normalized().map((item) => (withMotions ? item : { ...item, beat: { ...item.beat, motions: [] } }));
  const speech = new SpeechCache();
  await resolveSpeech(items.map((i) => i.beat), { cache: speech, voice: 'v', tts });
  return (await bakeScript({ items, speech, voice: 'v', seed: 5, makeMotion: body.makeMotion() })).track;
}

/** First time the gesture moved the shoulders: where the track departs from the same script without motions. */
function onset(withMotion, without) {
  const left = withMotion.boneKeys.indexOf('clavicle_l'); const right = withMotion.boneKeys.indexOf('clavicle_r');
  for (let k = 0; k < Math.min(withMotion.frames, without.frames); k += 1) {
    for (const i of [left, right]) {
      const o = (k * withMotion.boneCount + i) * 4;
      let dot = 0; for (let c = 0; c < 4; c += 1) dot += withMotion.bones[o + c] * without.bones[o + c];
      if (2 * Math.acos(Math.min(1, Math.abs(dot))) * 180 / Math.PI > 0.3) return k / withMotion.fps;
    }
  }
  return null;
}

test('editing a word re-times the word-anchored gesture on the timeline', async () => {
  const body = new BakeBody(await loadRig());
  const script = new Script([{ say: 'I do not know.', motions: [{ part: 'shoulders', raise: 25, on: 'know' }] }]);
  const before = { motion: await bake(script, body), plain: await bake(script, body, false) };
  const t0 = onset(before.motion, before.plain);

  script.update('b1', { say: 'I really truly honestly do not know.' });
  const after = { motion: await bake(script, body), plain: await bake(script, body, false) };
  const t1 = onset(after.motion, after.plain);

  assert.ok(t0 !== null && t1 !== null, 'the gesture shows up in both bakes');
  const word = (text) => createProceduralSpeech(text, 1).words.find((w) => w.word === 'know').start;
  const moved = word('I really truly honestly do not know.') - word('I do not know.');
  assert.ok(moved > 0.8, `the word moved ${moved.toFixed(2)} s`);
  assert.ok(Math.abs((t1 - t0) - moved) < 0.12, `gesture moved ${(t1 - t0).toFixed(2)} s, word moved ${moved.toFixed(2)} s`);
  // and the beat span on the lane got longer
  assert.ok(after.motion.beats[0].end > before.motion.beats[0].end + 0.8);
});
