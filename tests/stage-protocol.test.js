import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeStageActs, stageVerb } from '../core/stage-protocol.js';

const acts = (raw, known) => { const warnings = []; return { acts: normalizeStageActs(raw, warnings, known), warnings }; };

test('the usual ways a small model writes a walk all mean the same act', () => {
  const same = [{ do: 'walk', to: 'chair1' }, 'walk chair1', { walk: 'chair1' }, { act: 'go', target: 'Chair 1' }, { do: 'walk_to', to: { id: 'chair1' } }];
  for (const raw of same) assert.deepEqual(acts(raw).acts, [{ do: 'walk', to: { id: 'chair1' } }], JSON.stringify(raw));
});

test('places, points and coordinates', () => {
  assert.deepEqual(acts('walk center').acts[0].to, { place: 'center' });
  assert.deepEqual(acts({ do: 'walk', to: [1.5, -2] }).acts[0].to, { point: [1.5, -2] });
  assert.deepEqual(acts({ do: 'walk', to: { x: 1, z: 2 } }).acts[0].to, { point: [1, 2] });
  assert.deepEqual(acts({ do: 'walk', to: '(1, 2)' }).acts[0].to, { point: [1, 2] });
});

test('a point off the floor is pulled back onto it, with a warning', () => {
  const { acts: list, warnings } = acts({ do: 'walk', to: [50, 0] });
  assert.deepEqual(list[0].to, { point: [6, 0] });
  assert.match(warnings[0], /off the floor/);
});

test('facing and speed on a walk', () => {
  assert.deepEqual(acts({ do: 'walk', to: 'mark1', face: 'viewer' }).acts[0].face, 'viewer');
  assert.equal(acts({ do: 'walk', to: 'mark1', face: 90 }).acts[0].face, 90);
  assert.equal(acts({ do: 'walk', to: 'mark1', face: 'keep' }).acts[0].face, 'keep');
  assert.deepEqual(acts({ do: 'walk', to: 'mark1', face: 'table1' }).acts[0].face, { toward: { id: 'table1' } });
  assert.equal(acts({ do: 'walk', to: 'mark1', speed: 'slowly' }).acts[0].speed, 0.6);
  assert.equal(acts({ do: 'run', to: 'mark1' }).acts[0].speed, 1.6);
  assert.equal(acts({ do: 'walk', to: 'mark1', speed: 9 }).acts[0].speed, 1.8);
});

test('turn: toward a prop, the viewer, or degrees', () => {
  assert.deepEqual(acts({ do: 'turn', to: 'table1' }).acts[0], { do: 'turn', to: { id: 'table1' } });
  assert.deepEqual(acts({ do: 'face', to: 'viewer' }).acts[0], { do: 'turn', to: { viewer: true } });
  assert.deepEqual(acts({ do: 'turn', yaw: 90 }).acts[0], { do: 'turn', to: { yaw: 90 } });
  assert.deepEqual(acts({ do: 'turn', to: 45 }).acts[0], { do: 'turn', to: { yaw: 45 } });
  assert.equal(acts({ do: 'turn' }).acts.length, 0);
});

test('stop, unknown verbs, bad input and too many acts are reported, not thrown', () => {
  assert.deepEqual(acts('stop').acts, [{ do: 'stop' }]);
  assert.equal(acts({ do: 'dance' }).acts.length, 0);
  assert.match(acts({ do: 'dance' }).warnings[0], /unknown act/);
  assert.equal(acts(42).acts.length, 0);
  assert.equal(acts({ do: 'walk' }).acts.length, 0);
  assert.equal(acts(Array.from({ length: 6 }, () => 'stop')).acts.length, 4);
  assert.deepEqual(acts(null).acts, []);
  assert.equal(stageVerb('Go_To'), 'walk');
});

test('a name that is not on the stage is warned about when the caller can tell', () => {
  const known = (id) => id === 'chair1';
  assert.equal(acts({ do: 'walk', to: 'chair1' }, known).warnings.length, 0);
  assert.match(acts({ do: 'walk', to: 'sofa1' }, known).warnings[0], /not on the stage/);
});

test('sit, stand, grab and release read from small-model spellings', () => {
  const warnings = [];
  const acts = normalizeStageActs([{ do: 'sit_down', to: 'chair1' }, { act: 'get_up' }, { do: 'pick up', to: 'ball1' }, { do: 'put_down', to: 'table1' }], warnings);
  assert.deepEqual(acts.map((a) => a.do), ['sit', 'stand', 'grab', 'release']);
  assert.deepEqual(acts[0].to, { id: 'chair1' });
  assert.deepEqual(normalizeStageActs({ do: 'release' }, warnings), [{ do: 'release' }], 'release needs no target');
  assert.deepEqual(normalizeStageActs({ do: 'drop', to: [1, 2] }, warnings), [{ do: 'release', to: { point: [1, 2] } }]);
  assert.deepEqual(normalizeStageActs('grab', warnings), [], 'grab needs something');
  assert.ok(warnings.some((w) => /needs a "to"/.test(w)));
});

test('look: a prop, the viewer or "ahead"; spellings a small model uses', () => {
  const warnings = [];
  assert.deepEqual(normalizeStageActs({ do: 'look', to: 'table1' }, warnings), [{ do: 'look', to: { id: 'table1' } }]);
  assert.deepEqual(normalizeStageActs({ do: 'look_at', to: 'camera' }, warnings), [{ do: 'look', to: { viewer: true } }]);
  assert.deepEqual(normalizeStageActs({ do: 'glance', at: 'ball1' }, warnings), [{ do: 'look', to: { id: 'ball1' } }]);
  assert.deepEqual(normalizeStageActs({ do: 'look', to: 'ahead' }, warnings), [{ do: 'look', to: { ahead: true } }]);
  assert.deepEqual(normalizeStageActs({ do: 'look', to: [1, 2] }, warnings), [{ do: 'look', to: { point: [1, 2] } }]);
  assert.deepEqual(normalizeStageActs('look left', warnings), [{ do: 'look', to: { place: 'left' } }]);
});

test('authoring form: every kind of act and target normalises back to the same act', async () => {
  const { authorAct } = await import('../core/stage-protocol.js');
  const raw = [
    { do: 'walk', to: 'chair1', face: 'viewer', speed: 1.5 }, { do: 'walk', to: [1.5, -2] }, { do: 'walk', to: 'left', face: 90 }, { do: 'walk', to: 'path1', face: 'keep' },
    { do: 'turn', to: 'viewer' }, { do: 'turn', to: 45 }, { do: 'turn', to: 'mark1' }, { do: 'sit', to: 'chair1' }, { do: 'stand' }, { do: 'grab', to: 'ball1' },
    { do: 'release', to: 'table1' }, { do: 'release' }, { do: 'release', to: [1, 1] }, { do: 'look', to: 'viewer' }, { do: 'look', to: 'ahead' }, { do: 'look', to: 'tv1' }, { do: 'look', to: 'right' }, { do: 'stop' },
  ];
  const acts = raw.flatMap((one) => normalizeStageActs(one, []));
  assert.equal(acts.length, raw.length);
  for (const act of acts) assert.deepEqual(normalizeStageActs(authorAct(act), []), [act], JSON.stringify(act));
});

test('the prompt\'s stage examples are all valid acts with no warnings, and are in the prompt', async () => {
  const { STAGE_EXAMPLES, SET_PROMPT } = await import('../core/tool-spec.js');
  for (const example of STAGE_EXAMPLES) {
    const warnings = [];
    const acts = normalizeStageActs(example.act, warnings);
    assert.deepEqual(warnings, [], JSON.stringify(example));
    assert.ok(acts.length >= 1);
    assert.ok(SET_PROMPT.includes(JSON.stringify(example)), 'in the prompt');
  }
});
