// 3.4: the bake is deterministic, fixed-rate and fast.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Script } from '../studio/script.js';
import { SpeechCache, resolveSpeech } from '../studio/speech-resolver.js';
import { bakeScript } from '../studio/bake.js';
import { ProceduralMotion } from '../renderer/motion.js';
import { DEMO_SCENES } from '../core/demo-script.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { loadRig } from './helpers/rig.js';

const proceduralTts = { synthesize: async (text) => { const s = createProceduralSpeech(text, 1); return { audioUrl: null, duration: s.duration, mouthCues: s.cues, words: s.words }; } };
const VOICE = { voice: 'test', speed: 1 };

export async function bakeBeats(rawBeats, { seed = 1, fps = 30, tail } = {}) {
  const script = new Script(rawBeats);
  const items = script.normalized();
  const speech = new SpeechCache();
  await resolveSpeech(items.map((i) => i.beat), { cache: speech, ...VOICE, tts: proceduralTts });
  return bakeScript({ items, speech, ...VOICE, fps, seed, tail, makeMotion: async ({ random }) => new ProceduralMotion(await loadRig(), { random }) });
}

const scene = (id) => DEMO_SCENES.find((s) => s.id === id).reply.beats;

test('baking the same script twice gives identical frames', async () => {
  const a = await bakeBeats(scene('hello'), { seed: 7 });
  const b = await bakeBeats(scene('hello'), { seed: 7 });
  assert.ok(a.track.frames > 60, `${a.track.frames} frames`);
  assert.ok(a.track.equals(b.track), 'bit-identical');
  assert.deepEqual(a.track.beats, b.track.beats);
});

test('a different seed changes the idle life but not the timing', async () => {
  const a = await bakeBeats(scene('hello'), { seed: 1 });
  const b = await bakeBeats(scene('hello'), { seed: 2 });
  assert.equal(a.track.frames, b.track.frames);
  assert.deepEqual(a.track.beats, b.track.beats);
  assert.ok(!a.track.equals(b.track));
});

test('frames are at a fixed rate and cover the whole performance plus the tail', async () => {
  const { track, stats } = await bakeBeats(scene('shrug'), { fps: 30, tail: 1 });
  const last = track.speech.at(-1);
  const speechEnd = last.start + last.duration;
  assert.equal(track.fps, 30);
  assert.ok(track.duration >= speechEnd + 1 - 1 / 30, `track ${track.duration} covers speech end ${speechEnd} + 1 s`);
  assert.equal(stats.frames, track.frames);
  assert.equal(stats.unresolved.length, 0);
  // Mouth moves while a clip sounds, and rests after it.
  let moving = 0;
  for (let k = 0; k < track.frames; k += 1) if (track.speaking[k] && track.viseme[k] !== 0) moving += 1;
  assert.ok(moving > 10, `${moving} frames with an open mouth`);
  assert.equal(track.speaking[track.frames - 1], 0);
  // Every beat has a span inside the track.
  for (const span of track.beats) assert.ok(span.start >= 0 && span.end <= track.duration + 1e-9);
});

test('output is finite, unit quaternions, and costs about 1 MB per minute', async () => {
  const { track } = await bakeBeats(scene('think'));
  for (let k = 0; k < track.frames; k += 1) {
    for (let i = 0; i < track.boneCount; i += 1) {
      const o = (k * track.boneCount + i) * 4;
      const len = Math.hypot(track.bones[o], track.bones[o + 1], track.bones[o + 2], track.bones[o + 3]);
      assert.ok(Math.abs(len - 1) < 1e-4, `unit rotation (${len})`);
    }
  }
  const perMinute = (track.bytes / track.frames) * 30 * 60;
  assert.ok(perMinute < 2e6, `${(perMinute / 1e6).toFixed(2)} MB per minute`);
});

test('a sentence that was never resolved is reported, not fatal', async () => {
  const script = new Script([{ say: 'Nobody resolved me.' }]);
  const { track, stats } = await bakeScript({
    items: script.normalized(), speech: new SpeechCache(), ...VOICE,
    makeMotion: async ({ random }) => new ProceduralMotion(await loadRig(), { random }),
  });
  assert.deepEqual(stats.unresolved, ['Nobody resolved me.']);
  assert.ok(track.frames > 30);
});

test('bakes in a small fraction of real time', async () => {
  const beats = [...scene('hello'), ...scene('shrug'), ...scene('think'), ...scene('cross'), ...scene('bow')];
  const { stats, track } = await bakeBeats(beats);
  assert.ok(stats.ms < track.duration * 1000 / 5, `${track.duration.toFixed(1)} s baked in ${stats.ms.toFixed(0)} ms`);
});
