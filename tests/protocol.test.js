// The puppet protocol: what the LLM may send and how it is normalised.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBeat, normalizePerformance, parsePart, looksLikePerformance, toNumber, LIMITS } from '../core/protocol.js';
import { CHANNELS, CHANNEL_INDEX, PARTS, PAIRED_PARTS, REACH_TARGET_IDS, EXPRESSIONS } from '../core/puppet-spec.js';
import { buildToolDefinition, buildProtocolPrompt, PROTOCOL_EXAMPLES, TOOL_NAME } from '../core/tool-spec.js';
import { DEMO_SCENES } from '../core/demo-script.js';
import { parseLenient, tryParseLenient } from '../core/lenient-json.js';

test('the canonical example: "I don\'t know man" with a shrug on "know"', () => {
  const beat = normalizeBeat({ say: "I don't know, man.", face: 'skeptical', motions: [{ part: 'shoulders', raise: 25, on: 'know' }, { part: 'head', tilt: 12, on: 'know', hold: 0.8 }] });
  assert.deepEqual(beat.warnings, []);
  assert.equal(beat.say, "I don't know, man.");
  assert.equal(beat.face, 'skeptical');
  assert.deepEqual(beat.motions.map((motion) => motion.channel), ['shoulder_l.raise', 'shoulder_r.raise', 'head.tilt']);
  for (const motion of beat.motions) assert.deepEqual(motion.at, { word: 'know', n: 1, offset: 0 });
  assert.equal(beat.motions[2].hold, 0.8);
  assert.equal(beat.motions[0].hold, 0.6, 'default hold for a move');
});

test('timing forms: seconds, word, word occurrence, repeat, hold kinds', () => {
  const beat = normalizeBeat({ say: 'no no no', motions: [
    { part: 'head', turn: 20, at: 1.5, dur: 0.3, hold: 'beat', ease: 'snap' },
    { part: 'head', nod: 10, on: { word: 'no', n: 3, offset: -0.1 }, hold: 'keep' },
    { part: 'head', tilt: 5, at: 'no', repeat: 3, alt: true, back: 0.4 },
    { part: 'head', turn: 5, at: '2.5s', dur: '400', hold: true },
  ] });
  const [a, b, c, d] = beat.motions;
  assert.deepEqual(a.at, { t: 1.5 }); assert.equal(a.dur, 0.3); assert.equal(a.hold, 'beat'); assert.equal(a.ease, 'snap');
  assert.deepEqual(b.at, { word: 'no', n: 3, offset: -0.1 }); assert.equal(b.hold, 'keep');
  assert.deepEqual(c.at, { word: 'no', n: 1, offset: 0 }); assert.equal(c.repeat, 3); assert.equal(c.alt, true); assert.equal(c.back, 0.4);
  assert.deepEqual(d.at, { t: 2.5 }); assert.equal(d.dur, LIMITS.dur[1], 'durations are clamped'); assert.equal(d.hold, 'keep');
});

test('part names are forgiving, sides are always the puppet\'s own', () => {
  const cases = { left_arm: ['arm', 'l'], armL: ['arm', 'l'], 'right hand': ['hand', 'r'], r_elbow: ['elbow', 'r'], Shoulders: ['shoulder', 'both'], both_arms: ['arm', 'both'], spine: ['torso', null], RightForeArm: ['elbow', 'r'], pelvis: ['hips', null], head: ['head', null] };
  for (const [input, [part, side]] of Object.entries(cases)) assert.deepEqual(parsePart(input), { part, side }, input);
  assert.equal(parsePart('tail'), null);
});

test('values are clamped to joint limits and reported', () => {
  const beat = normalizeBeat({ motions: [{ part: 'arm_r', forward: 400 }, { part: 'elbow_l', bend: -30 }, { part: 'head', turn: 'left' }, { part: 'hand_l', open: 1 }, { part: 'hips', drop: 0.05 }] });
  const byChannel = Object.fromEntries(beat.motions.map((motion) => [motion.channel, motion.target]));
  assert.equal(byChannel['arm_r.forward'], 180);
  assert.equal(byChannel['elbow_l.bend'], 0);
  assert.equal(byChannel['head.turn'], 35);
  assert.equal(byChannel['hand_l.curl'], 0);
  assert.equal(byChannel['hips.y'], -0.05);
  assert.equal(beat.warnings.length, 2);
  assert.match(beat.warnings[0], /arm_r\.forward 400 is outside -60\.\.180; clamped/);
});

test('hand reaches: landmarks, aliases, sides, points', () => {
  const beat = normalizeBeat({ motions: [
    { part: 'hand_r', reach: 'nose' },
    { part: 'hands', reach: 'ribs', hold: 'beat' },
    { part: 'hand_l', touch: 'ear' },
    { part: 'hand_l', reach: 'left shoulder' },
    { part: 'hand_r', reach: 'elbow', contact: 'palm', gap: 0.02 },
    { part: 'hand_r', reach: [0.1, 0.7, 0.3] },
    { part: 'hand_l', reach: { x: 9, y: 9, z: 9 } },
    { part: 'hand_l', reach: 'elbow_l' },
    { part: 'hand_l', reach: 'moon' },
    { part: 'foot_l', reach: 'nose' },
  ] });
  const reaches = beat.motions.filter((motion) => motion.kind === 'reach');
  assert.deepEqual(reaches.map((r) => `${r.side}:${r.target.landmark || 'point'}`), ['r:nose', 'l:ribs_r', 'r:ribs_l', 'l:ear_l', 'l:shoulder_l', 'r:elbow_l', 'r:point', 'l:point', 'l:elbow_r']);
  assert.equal(reaches[1].hold, 'beat');
  assert.equal(reaches[0].hold, 1.0, 'default hold for a reach');
  assert.deepEqual(reaches[5].contact, 'palm'); assert.equal(reaches[5].gap, 0.02);
  assert.deepEqual(reaches[7].target.point, { x: 0.6, y: 1.2, z: 0.6 }, 'points are clamped to the reachable box');
  assert.ok(beat.warnings.some((w) => /cannot reach its own elbow/.test(w)));
  assert.ok(beat.warnings.some((w) => /unknown reach target "moon"/.test(w)));
  assert.ok(beat.warnings.some((w) => /only hands can "reach"/.test(w)));
  // Everyday words for places this character cannot literally touch map to the nearest thing he can.
  const everyday = normalizeBeat({ motions: [{ part: 'hand_r', reach: 'neck' }, { part: 'hand_r', reach: 'throat' }, { part: 'hand_l', reach: 'back of neck' }, { part: 'hands', reach: 'hand' }, { part: 'hands', reach: 'hips' }] });
  assert.deepEqual(everyday.motions.map((r) => `${r.side}:${r.target.landmark}`), ['r:back_of_head', 'r:chin', 'l:back_of_head', 'l:hand_r', 'r:hand_l', 'l:hip_l', 'r:hip_r']);
  assert.deepEqual(everyday.warnings, []);
});

test('keyframe form, eyes, face cues, release', () => {
  const beat = normalizeBeat({ say: 'x', motions: [
    { at: 0.5, head: { turn: 30 }, arm_r: { forward: 90, out: 10 } },
    { part: 'eyes', look: 'up-left', blink: true },
    { part: 'face', expression: 'happy', at: 1 },
    { part: 'arm_r', release: true, at: 2 },
    { part: 'all', at: 3 },
  ] });
  assert.deepEqual(beat.warnings, []);
  const kinds = beat.motions.map((motion) => motion.kind);
  assert.deepEqual(kinds, ['move', 'move', 'move', 'move', 'move', 'blink', 'face', 'release', 'release']);
  assert.ok(beat.motions.slice(0, 3).every((motion) => motion.at.t === 0.5));
  assert.deepEqual([beat.motions[3].channel, beat.motions[3].target, beat.motions[4].channel, beat.motions[4].target], ['eyes.x', 0.6, 'eyes.y', 0.6]);
  assert.equal(beat.motions[6].expression, 'happy');
  assert.equal(beat.motions[7].scope, 'arm_r'); assert.equal(beat.motions[8].scope, 'all');
});

test('garbage in: nothing throws, everything is explained', () => {
  for (const input of [null, 42, [], {}, { motions: 'wave' }, { say: 5 }, { motions: [null, 7, { part: 'tail', wag: 1 }, { part: 'head' }, { part: 'head', spin: 4 }, { part: 'head', turn: 'sideways' }] }]) {
    const beat = normalizeBeat(input);
    assert.ok(Array.isArray(beat.motions) && Array.isArray(beat.warnings));
    assert.equal(beat.motions.length, 0);
  }
  const noisy = normalizeBeat({ motions: [{ part: 'tail', wag: 1 }, { part: 'head', spin: 4 }, { part: 'head', turn: 'sideways' }] });
  assert.equal(noisy.warnings.length, 5);
  const many = normalizeBeat({ motions: Array.from({ length: 500 }, () => ({ part: 'head', turn: 1 })) });
  assert.equal(many.motions.length, LIMITS.motionsPerBeat);
});

test('performance shapes: beat, beats[], array, tool wrappers, string', () => {
  const beat = { say: 'Hi.' };
  assert.equal(normalizePerformance(beat).length, 1);
  assert.equal(normalizePerformance({ beats: [beat, beat] }).length, 2);
  assert.equal(normalizePerformance([beat, beat, beat]).length, 3);
  assert.equal(normalizePerformance({ name: 'perform', arguments: beat })[0].say, 'Hi.');
  assert.equal(normalizePerformance({ name: 'perform', arguments: { beats: [beat, beat] } }).length, 2);
  assert.equal(normalizePerformance({ function: { name: 'perform', arguments: beat } })[0].say, 'Hi.');
  assert.equal(normalizePerformance('Just text.')[0].say, 'Just text.');
  assert.equal(normalizePerformance({ say: '' }).length, 0, 'empty beats are dropped');
  assert.ok(looksLikePerformance(beat) && looksLikePerformance([{ part: 'head', turn: 3 }]) && looksLikePerformance({ head: { turn: 3 } }));
  assert.ok(!looksLikePerformance({ weather: 'sunny' }) && !looksLikePerformance('text') && !looksLikePerformance(null));
});

test('toNumber accepts numeric strings with units', () => {
  assert.equal(toNumber('30deg'), 30); assert.equal(toNumber('-1.5e1'), -15); assert.equal(toNumber('0.4s'), 0.4); assert.equal(toNumber(true), 1);
  assert.ok(Number.isNaN(toNumber('fast'))); assert.ok(Number.isNaN(toNumber(undefined)));
});

test('the tool definition and prompt are generated from the same tables as the validator', () => {
  const tool = buildToolDefinition();
  assert.equal(tool.type, 'function'); assert.equal(tool.function.name, TOOL_NAME);
  const motion = tool.function.parameters.properties.motions.items;
  for (const [part, dofs] of Object.entries(PARTS)) for (const dof of dofs) assert.ok(motion.properties[dof], `tool schema offers ${part}.${dof}`);
  const parts = motion.properties.part.enum;
  for (const plural of Object.keys(PAIRED_PARTS)) assert.ok(parts.includes(plural));
  for (const name of parts) assert.ok(name === 'face' || name === 'all' || parsePart(name), `tool part "${name}" is understood by the validator`);
  assert.deepEqual(tool.function.parameters.properties.face.enum, [...EXPRESSIONS]);
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(tool)));
  const prompt = buildProtocolPrompt('native');
  for (const channel of CHANNELS) assert.ok(prompt.includes(channel.id.split('.')[1]), `prompt mentions ${channel.id}`);
  for (const target of ['nose', 'ribs_l/_r', 'chin']) assert.ok(prompt.includes(target));
  assert.ok(prompt.length < 3200, `prompt stays compact (${prompt.length} chars)`);
  assert.match(buildProtocolPrompt('inline'), /one per line/);
});

test('every example the LLM is shown, and every demo scene, is valid protocol with no warnings', () => {
  for (const example of PROTOCOL_EXAMPLES) assert.deepEqual(normalizeBeat(example).warnings, [], JSON.stringify(example));
  for (const scene of DEMO_SCENES) {
    for (const beat of normalizePerformance(scene.reply.beats)) {
      assert.deepEqual(beat.warnings, [], `${scene.id}: ${beat.say}`);
      for (const motion of beat.motions) {
        if (motion.kind === 'move') assert.ok(motion.channel in CHANNEL_INDEX);
        if (motion.kind === 'reach' && motion.target.landmark) assert.ok(REACH_TARGET_IDS.includes(motion.target.landmark));
      }
    }
  }
});

test('lenient JSON: the near-misses small models produce', () => {
  assert.deepEqual(parseLenient("{'say': 'I don\\'t know', 'motions': [{'part': 'shoulders', 'raise': 25,}], 'ok': True, 'x': None}"), { say: "I don't know", motions: [{ part: 'shoulders', raise: 25 }], ok: true, x: null });
  assert.deepEqual(parseLenient('{say: "hi", motions: [{part: head, turn: 30}]}'), { say: 'hi', motions: [{ part: 'head', turn: 30 }] });
  assert.deepEqual(parseLenient('[perform(say="I don\'t know", motions=[{"part": "shoulders", "raise": 25}])]'), [{ name: 'perform', arguments: { say: "I don't know", motions: [{ part: 'shoulders', raise: 25 }] } }]);
  assert.deepEqual(parseLenient('perform(say="a")\nperform(say="b")'), [{ name: 'perform', arguments: { say: 'a' } }, { name: 'perform', arguments: { say: 'b' } }]);
  assert.deepEqual(parseLenient('```json\n{"say": "fenced"}\n```'), { say: 'fenced' });
  assert.deepEqual(parseLenient('{"a": 1, // comment\n "b": 2}'), { a: 1, b: 2 });
  assert.deepEqual(parseLenient('{"say":"uni\\u00e9"}'), { say: 'unié' });
  assert.throws(() => parseLenient('{"a": }'), SyntaxError);
  assert.equal(tryParseLenient('{"a": }', {}, 'fallback'), 'fallback');
  // Cut off mid-stream.
  assert.deepEqual(parseLenient('{"beats":[{"say":"one"},{"say":"tw', { partial: true }), { beats: [{ say: 'one' }, { say: 'tw' }] });
  assert.deepEqual(parseLenient('[perform(say="x", motions=[{"part":"he', { partial: true }), [{ name: 'perform', arguments: { say: 'x', motions: [{ part: 'he' }] } }]);
});
