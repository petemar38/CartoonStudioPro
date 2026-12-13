// 3.5: a baked track plays back exactly (lookup, no solver), and a body can be reused for many bakes.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { Script } from '../studio/script.js';
import { SpeechCache, resolveSpeech } from '../studio/speech-resolver.js';
import { bakeScript } from '../studio/bake.js';
import { BakeBody } from '../studio/bake-body.js';
import { PuppetController } from '../renderer/puppet/puppet.js';
import { DEMO_SCENES } from '../core/demo-script.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { loadRig } from './helpers/rig.js';

const tts = { synthesize: async (text) => { const s = createProceduralSpeech(text, 1); return { audioUrl: null, duration: s.duration, mouthCues: s.cues, words: s.words }; } };
const beatsOf = (id) => DEMO_SCENES.find((s) => s.id === id).reply.beats;

async function bakeOn(body, raw, seed = 3) {
  const script = new Script(raw);
  const items = script.normalized();
  const speech = new SpeechCache();
  await resolveSpeech(items.map((i) => i.beat), { cache: speech, voice: 'v', tts });
  return (await bakeScript({ items, speech, voice: 'v', seed, makeMotion: body.makeMotion() })).track;
}

test('one body bakes the same script identically again and again', async () => {
  const body = new BakeBody(await loadRig());
  const a = await bakeOn(body, beatsOf('hello'));
  await bakeOn(body, beatsOf('nose'));                   // a different bake in between must not leak
  const b = await bakeOn(body, beatsOf('hello'));
  assert.ok(a.equals(b));
});

test('sampling at frame times returns the baked frame exactly; between frames it interpolates', async () => {
  const body = new BakeBody(await loadRig());
  const track = await bakeOn(body, beatsOf('shrug'));
  const model = await loadRig();
  const puppet = new PuppetController(model);
  const rig = puppet.rig;
  const target = { q: rig.q, hips: rig.hipsPos };

  for (const k of [0, 1, 17, Math.floor(track.frames / 2), track.frames - 1]) {
    const face = track.sample(k / track.fps, target);
    for (let i = 0; i < track.boneCount; i += 1) {
      const o = (k * track.boneCount + i) * 4;
      assert.deepEqual([rig.q[i].x, rig.q[i].y, rig.q[i].z, rig.q[i].w], Array.from(track.bones.subarray(o, o + 4)), `frame ${k} bone ${i}`);
    }
    assert.equal(rig.hipsPos.y, track.hips[k * 3 + 1]);
    assert.deepEqual(face, track.faceAt(k));
  }

  // Halfway between two frames is the slerp of the two.
  const k = 20;
  track.sample((k + 0.5) / track.fps, target);
  for (let i = 0; i < track.boneCount; i += 1) {
    const a = new THREE.Quaternion().fromArray(track.bones, (k * track.boneCount + i) * 4);
    const b = new THREE.Quaternion().fromArray(track.bones, ((k + 1) * track.boneCount + i) * 4);
    const want = a.slerp(b, 0.5);
    assert.ok(Math.max(Math.abs(rig.q[i].x - want.x), Math.abs(rig.q[i].y - want.y), Math.abs(rig.q[i].z - want.z), Math.abs(rig.q[i].w - want.w)) < 1e-6);
    assert.ok(Math.abs(rig.q[i].length() - 1) < 1e-6);
  }

  // Out-of-range times clamp.
  track.sample(-5, target);
  assert.equal(rig.q[3].x, track.bones[3 * 4]);
  track.sample(999, target);
  const o = ((track.frames - 1) * track.boneCount + 3) * 4;
  assert.equal(rig.q[3].x, track.bones[o]);
});

test('playing the sampled pose onto a fresh puppet reproduces the bones the bake recorded', async () => {
  const body = new BakeBody(await loadRig());
  const track = await bakeOn(body, beatsOf('think'));
  const model = await loadRig();
  const rig = new PuppetController(model).rig;
  for (const k of [5, 40, track.frames - 2]) {
    track.sample(k / track.fps, { q: rig.q, hips: rig.hipsPos });
    rig.updateWorld();
    rig.apply();
    for (let i = 0; i < rig.count; i += 1) {
      const o = (k * track.boneCount + i) * 4;
      assert.ok(Math.abs(rig.bones[i].quaternion.x - track.bones[o]) < 1e-6);
    }
  }
});
