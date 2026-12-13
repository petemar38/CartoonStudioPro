// 3.1: idle motion is reproducible when given a seeded random source, and the
// default (Math.random) is untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ProceduralMotion, seededRandom } from '../renderer/motion.js';
import { loadRig, FPS } from './helpers/rig.js';

async function runIdle(options, seconds = 20) {
  const model = await loadRig();
  const motion = new ProceduralMotion(model, options);
  const bones = [];
  model.traverse((node) => { if (node.isBone) bones.push(node); });
  const frames = [];
  let time = 0;
  for (let i = 0; i < seconds * FPS; i += 1) {
    time += 1 / FPS;
    const out = motion.update(1 / FPS, time, { speaking: false, viseme: 'rest', expression: 'neutral' });
    const quats = new Float64Array(bones.length * 4);
    bones.forEach((bone, b) => bone.quaternion.toArray(quats, b * 4));
    frames.push({ quats, blink: out.blink, gazeX: out.gazeX, gazeY: out.gazeY });
  }
  return frames;
}

function identical(a, b) {
  assert.equal(a.length, b.length);
  for (let i = 0; i < a.length; i += 1) {
    assert.deepEqual(Array.from(a[i].quats), Array.from(b[i].quats), `bones at frame ${i}`);
    assert.equal(a[i].blink, b[i].blink);
    assert.equal(a[i].gazeX, b[i].gazeX);
    assert.equal(a[i].gazeY, b[i].gazeY);
  }
}

test('seededRandom is deterministic and in [0,1)', () => {
  const a = seededRandom(7); const b = seededRandom(7); const c = seededRandom(8);
  const xs = Array.from({ length: 1000 }, () => a());
  assert.deepEqual(xs, Array.from({ length: 1000 }, () => b()));
  assert.ok(xs.every((x) => x >= 0 && x < 1));
  assert.notDeepEqual(xs.slice(0, 5), Array.from({ length: 5 }, () => c()));
});

test('same seed gives bit-identical bones, blinks and gaze for 20 s of idle', async () => {
  identical(await runIdle({ random: seededRandom(42) }), await runIdle({ random: seededRandom(42) }));
});

test('different seeds differ', async () => {
  const a = await runIdle({ random: seededRandom(1) }, 8);
  const b = await runIdle({ random: seededRandom(2) }, 8);
  assert.ok(a.some((frame, i) => frame.gazeX !== b[i].gazeX));
});

test('without a random option the constructor still uses Math.random', async () => {
  const real = Math.random; let calls = 0;
  Math.random = () => { calls += 1; return 0.5; };
  try { await runIdle({}, 2); } finally { Math.random = real; }
  assert.ok(calls > 0);
});
