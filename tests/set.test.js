import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSet, normalizeSet, cameraAt, setLight, addCamera, updateCamera, removeCamera, addCut, removeCut } from '../studio/set.js';

test('a default set has key, fill, rim and ambient lights and four cameras, and no cuts', () => {
  const set = defaultSet();
  assert.deepEqual(set.lights.map((l) => l.id), ['ambient', 'key', 'fill', 'rim']);
  assert.equal(set.cameras.length, 4);
  assert.equal(set.cuts.length, 0);
  assert.notEqual(defaultSet().lights[1], set.lights[1], 'every set has its own objects');
});

test('cameraAt follows the cuts: none before the first, then the latest at or before the time', () => {
  const set = defaultSet();
  addCut(set, 2, 'face'); addCut(set, 0.5, 'wide'); addCut(set, 4, 'front');
  assert.equal(cameraAt(set, 0.2), null);
  assert.equal(cameraAt(set, 0.5).id, 'wide');
  assert.equal(cameraAt(set, 1.99).id, 'wide');
  assert.equal(cameraAt(set, 2).id, 'face');
  assert.equal(cameraAt(set, 99).id, 'front');
  assert.deepEqual(set.cuts.map((c) => c.time), [0.5, 2, 4], 'cuts stay in time order');
});

test('a second cut at the same instant replaces the first; unknown cameras are refused', () => {
  const set = defaultSet();
  addCut(set, 1, 'face'); addCut(set, 1, 'wide');
  assert.deepEqual(set.cuts, [{ time: 1, camera: 'wide' }]);
  assert.throws(() => addCut(set, 2, 'nope'), /Unknown camera/);
  assert.equal(removeCut(set, 1), true);
  assert.equal(removeCut(set, 1), false);
});

test('removing a camera drops its cuts', () => {
  const set = defaultSet();
  addCut(set, 1, 'face'); addCut(set, 2, 'wide');
  assert.equal(removeCamera(set, 'face'), true);
  assert.deepEqual(set.cuts.map((c) => c.camera), ['wide']);
});

test('addCamera picks a fresh id and clamps the field of view; updateCamera keeps the id', () => {
  const set = defaultSet();
  const a = addCamera(set, { position: [1, 1, 1], target: [0, 0, 0], fov: 500 });
  const b = addCamera(set, { name: 'Over there', position: [2, 1, 1], target: [0, 0, 0] });
  assert.notEqual(a.id, b.id);
  assert.equal(a.fov, 120);
  const changed = updateCamera(set, b.id, { id: 'hack', fov: 50 });
  assert.equal(changed.id, b.id);
  assert.equal(changed.fov, 50);
});

test('setLight edits one light and clamps; unknown lights throw', () => {
  const set = defaultSet();
  setLight(set, 'key', { intensity: 99, color: 'not a colour', position: [1, 2, 3] });
  const key = set.lights.find((l) => l.id === 'key');
  assert.equal(key.intensity, 20);
  assert.equal(key.color, '#fff1dc', 'a bad colour keeps the old one');
  assert.deepEqual(key.position, [1, 2, 3]);
  assert.throws(() => setLight(set, 'sun', {}), /Unknown light/);
});

test('normalizeSet survives garbage and keeps what is valid', () => {
  assert.deepEqual(normalizeSet(null), defaultSet());
  assert.deepEqual(normalizeSet('x'), defaultSet());
  const set = normalizeSet({
    lights: [{ id: 'key', intensity: 5 }, { nonsense: true }, { id: 'lamp', kind: 'directional', intensity: 1, position: [0, 3, 0] }],
    cameras: [{ id: 'a', name: 'A', position: [0, 1, 2], target: [0, 0, 0], fov: 50 }, { id: 'a' }, { name: 'no id' }],
    cuts: [{ time: 3, camera: 'a' }, { time: 1, camera: 'ghost' }, { time: 'x', camera: 'a' }, { time: 1, camera: 'a' }],
  });
  assert.equal(set.lights.find((l) => l.id === 'key').intensity, 5);
  assert.ok(set.lights.some((l) => l.id === 'lamp'), 'extra lights are kept');
  assert.deepEqual(set.cameras.map((c) => c.id), ['a']);
  assert.deepEqual(set.cuts, [{ time: 1, camera: 'a' }, { time: 3, camera: 'a' }]);
});

test('a set survives JSON', () => {
  const set = defaultSet();
  addCut(set, 1.5, 'three');
  assert.deepEqual(normalizeSet(JSON.parse(JSON.stringify(set))), set);
});
