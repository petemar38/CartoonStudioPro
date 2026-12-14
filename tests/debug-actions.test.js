// studio/debug-actions.js: the menu's data must be valid, and every gesture
// must perform on the real rig the way the demo scenes do (within limits,
// feet planted, smooth, back to rest).
import test from 'node:test';
import assert from 'node:assert/strict';
import { GESTURES, CAMERA_VIEWS, createDebugActions } from '../studio/debug-actions.js';
import { normalizePerformance } from '../core/protocol.js';
import { DEMO_SCENES } from '../core/demo-script.js';
import { EXPRESSIONS, CHANNELS } from '../core/puppet-spec.js';
import { CHARACTERS } from '../core/characters.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { makePuppet, simulate, TestStage, snapshotPose, maxRotationDelta } from './helpers/rig.js';

const speak = (text) => createProceduralSpeech(text, 1);
const MAX_STEP = 30.5;            // deg per frame at 30 fps, as for the demo scenes (tests/puppet-motion.test.js)

test('every gesture preset is valid protocol with no warnings', () => {
  const ids = new Set();
  for (const gesture of GESTURES) {
    assert.ok(!ids.has(gesture.id), `unique id ${gesture.id}`); ids.add(gesture.id);
    const beats = normalizePerformance(gesture.beats);
    assert.ok(beats.length >= 1, gesture.id);
    assert.deepEqual(beats.flatMap((beat) => beat.warnings), [], gesture.id);
    assert.ok(beats.some((beat) => beat.motions.length > 0), `${gesture.id} moves something`);
  }
});

test('every gesture performs on the real rig: within limits, smooth, feet planted, back to rest', async () => {
  const { puppet } = await makePuppet();
  simulate(puppet, 1);
  const relaxed = snapshotPose(puppet);
  for (const gesture of GESTURES) {
    const stage = new TestStage(puppet, speak);
    let previous = snapshotPose(puppet); let worst = 0; let slip = 0;
    const frame = () => {
      const pose = snapshotPose(puppet);
      for (const quat of pose) assert.ok(Number.isFinite(quat.x + quat.y + quat.z + quat.w), `${gesture.id}: finite rotation`);
      for (const channel of CHANNELS) {
        const value = puppet.values[channel.index];
        assert.ok(value >= channel.min - 1e-9 && value <= channel.max + 1e-9, `${gesture.id}: ${channel.id} within its limits`);
      }
      worst = Math.max(worst, maxRotationDelta(previous, pose));
      previous = pose;
      slip = Math.max(slip, puppet.legs.l.slip, puppet.legs.r.slip);
    };
    stage.perform(gesture.beats, frame);
    simulate(puppet, 2.5, frame, stage.performer);
    assert.deepEqual(stage.warnings, [], `${gesture.id}: no warnings`);
    assert.ok(worst <= MAX_STEP, `${gesture.id}: largest joint step ${worst.toFixed(1)} deg/frame`);
    // Turning around moves the whole body; everything else keeps the feet where they are.
    if (gesture.id !== 'turn') assert.ok(slip < 1e-6, `${gesture.id}: feet slipped ${slip}`);
    puppet.releaseAll(puppet.now);
    simulate(puppet, 2.5);
    const back = maxRotationDelta(relaxed, snapshotPose(puppet));
    assert.ok(back < 6, `${gesture.id}: back near the relaxed pose (${back.toFixed(1)} deg off; idle motion keeps breathing)`);
  }
});

test('camera presets look at the character from inside the stage', () => {
  for (const [name, view] of Object.entries(CAMERA_VIEWS)) {
    assert.equal(view.position.length, 3, name); assert.equal(view.target.length, 3, name);
    assert.ok(view.position.every(Number.isFinite) && view.target.every(Number.isFinite), name);
    assert.ok(view.position[1] > 0, `${name}: above the floor`);
    assert.ok(view.target[1] > 0 && view.target[1] < 1.05, `${name}: aims at the body`);
    const distance = Math.hypot(...view.position.map((v, i) => v - view.target[i]));
    assert.ok(distance > 0.5 && distance < 9, `${name}: within the orbit limits (${distance.toFixed(2)})`);
  }
});

test('the action list covers every scene, gesture, expression, view and character, with unique ids', () => {
  const calls = [];
  const api = new Proxy({}, { get: (_target, key) => (...args) => { calls.push(key); return Promise.resolve({ ok: true }); } });
  const actions = createDebugActions(api);
  const ids = actions.map((action) => action.id);
  assert.equal(new Set(ids).size, ids.length, 'ids are unique');
  for (const scene of DEMO_SCENES) assert.ok(ids.includes(`scene.${scene.id}`));
  for (const gesture of GESTURES) assert.ok(ids.includes(`gesture.${gesture.id}`));
  for (const expression of EXPRESSIONS) assert.ok(ids.includes(`face.${expression}`));
  for (const name of Object.keys(CAMERA_VIEWS)) assert.ok(ids.includes(`camera.${name}`));
  for (const character of CHARACTERS) assert.ok(ids.includes(`character.${character.id}`));
  for (const id of ['script.sample', 'script.resolve', 'script.bake', 'script.play', 'script.pause', 'script.scrub', 'script.live', 'project.save', 'project.list', 'project.roundtrip', 'audio.add-sfx', 'audio.clear', 'audio.state', 'export.mp4', 'set.dim-key', 'set.reset-lights', 'set.save-camera', 'set.demo-cuts', 'set.clear-cuts', 'set.print', 'prop.add-chair', 'prop.add-tv', 'prop.add-mark', 'prop.add-path', 'prop.sockets', 'prop.targets', 'prop.clear', 'prop.tv-image', 'set.import-v3-sample', 'set.backdrop', 'set.backdrop-clear', 'walk.center', 'walk.prop', 'walk.path', 'walk.turn', 'walk.stop', 'walk.script']) assert.ok(ids.includes(id), id);
  for (const action of actions) {
    assert.match(action.id, /^[a-z]+\.[a-z0-9_-]+$/, action.id);
    assert.ok(action.group && action.label && typeof action.run === 'function', action.id);
  }
  // What needs a server says so; everything else works with the page alone.
  const online = actions.filter((action) => !action.offline).map((action) => action.id).sort();
  assert.deepEqual(online, ['export.mp4', 'llm.hello', 'llm.mock', 'llm.providers', 'speech.check', 'speech.kokoro']);
});

test('the sample script is valid protocol with no warnings and every word anchor is spoken', async () => {
  const { SAMPLE_SCRIPT } = await import('../studio/production.js');
  const { Script } = await import('../studio/script.js');
  const items = new Script([...SAMPLE_SCRIPT]).normalized();
  assert.equal(items.length, SAMPLE_SCRIPT.length);
  for (const item of items) assert.deepEqual(item.warnings, [], item.id);
});
