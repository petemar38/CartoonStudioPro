import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSet, normalizeSet } from '../studio/set.js';
import { PROP_CATALOG, PROP_TYPES, addProp, updateProp, removeProp, addMark, updateMark, removeMark, propPoint, listTargets, findTarget } from '../studio/props.js';

const close = (a, b, eps = 1e-5) => a.every((v, i) => Math.abs(v - b[i]) < eps);

test('every catalog type has parts, and every socket has an id, a kind, a position and a yaw', () => {
  for (const type of PROP_TYPES) {
    const entry = PROP_CATALOG[type];
    assert.ok(entry.parts.length > 0, type);
    const ids = new Set();
    for (const socket of entry.sockets) {
      assert.ok(socket.id && socket.kind && socket.at.length === 3 && Number.isFinite(socket.yaw), `${type}.${socket.id}`);
      assert.ok(!ids.has(socket.id), `${type}: unique socket ids`); ids.add(socket.id);
    }
  }
});

test('props get fresh ids per type, stand on the floor, and unknown types are refused', () => {
  const set = defaultSet();
  const a = addProp(set, 'chair', { position: [1, 5, 2] });
  const b = addProp(set, 'chair');
  assert.deepEqual([a.id, b.id], ['chair1', 'chair2']);
  assert.equal(a.position[1], 0, 'y is always the floor');
  assert.throws(() => addProp(set, 'sofa'), /Unknown prop type/);
  removeProp(set, 'chair1');
  assert.equal(addProp(set, 'chair').id, 'chair1', 'a freed id is reused');
});

test('yaw wraps, scale clamps, position clamps to the floor', () => {
  const set = defaultSet();
  const p = addProp(set, 'crate', { yaw: -90, scale: 50, position: [99, 0, -99] });
  assert.equal(p.yaw, 270);
  assert.equal(p.scale, 5);
  assert.deepEqual(p.position, [6, 0, -6]);
  assert.equal(updateProp(set, p.id, { type: 'tv', yaw: 10 }).type, 'crate', 'the type cannot change');
});

test('propPoint turns with yaw: at yaw 90 the front (+z) faces +x', () => {
  const prop = { position: [1, 0, 1], yaw: 90, scale: 1 };
  assert.ok(close(propPoint(prop, [0, 0, 1]), [2, 0, 1]));
  assert.ok(close(propPoint(prop, [1, 0, 0]), [1, 0, 0]));
  assert.ok(close(propPoint({ position: [0, 0, 0], yaw: 0, scale: 2 }, [0.5, 1, 1]), [1, 2, 2]));
});

test('socket targets are in the world: a chair turned 90 degrees has its entry point to the +x side, facing back at it', () => {
  const set = defaultSet();
  addProp(set, 'chair', { position: [2, 0, 0], yaw: 90 });
  const entry = findTarget(set, 'chair1.entry');
  assert.ok(close(entry.position, [2.5, 0, 0]));
  assert.equal(entry.yaw, 270);
  const seat = findTarget(set, 'chair1.seat');
  assert.equal(seat.kind, 'seat');
  assert.ok(Math.abs(seat.position[1] - 0.3) < 1e-9);
});

test('a bare prop id means its entry socket; marks are targets', () => {
  const set = defaultSet();
  addProp(set, 'chair'); addProp(set, 'ball', { position: [1, 0, 0] });
  addMark(set, { name: 'Centre', position: [0, 0, 1], yaw: 180 });
  assert.equal(findTarget(set, 'chair1').id, 'chair1.entry');
  assert.equal(findTarget(set, 'ball1').id, 'ball1.entry');
  assert.deepEqual(findTarget(set, 'mark1').position, [0, 0, 1]);
  assert.equal(findTarget(set, 'ghost'), null);
  assert.equal(listTargets(set).length, 7, 'chair: center+seat+entry, ball: center+grip+entry, one mark');
});

test('marks: ids, edits, removal', () => {
  const set = defaultSet();
  addMark(set); addMark(set);
  assert.deepEqual(set.marks.map((m) => m.id), ['mark1', 'mark2']);
  assert.deepEqual(updateMark(set, 'mark2', { position: [1, 9, 1], yaw: 450 }).position, [1, 0, 1]);
  assert.equal(set.marks[1].yaw, 90);
  assert.equal(removeMark(set, 'mark1'), true);
  assert.throws(() => updateMark(set, 'mark1', {}), /Unknown mark/);
});

test('props and marks survive JSON; garbage entries and duplicate ids are dropped', () => {
  const set = defaultSet();
  addProp(set, 'table', { position: [0.5, 0, -1], yaw: 30 }); addMark(set);
  assert.deepEqual(normalizeSet(JSON.parse(JSON.stringify(set))), set);
  const messy = normalizeSet({ props: [{ id: 'a', type: 'chair' }, { id: 'a', type: 'table' }, { id: 'b', type: 'nope' }, null], marks: [{ id: 'm' }, { id: 'm' }, { name: 'x' }] });
  assert.deepEqual(messy.props.map((p) => p.id), ['a']);
  assert.deepEqual(messy.marks.map((m) => m.id), ['m']);
});

test('paths: need two points, clamp to the floor, are targets with a last point, and survive JSON', async () => {
  const { addPath, updatePath, removePath } = await import('../studio/props.js');
  const set = defaultSet();
  const path = addPath(set, { points: [[0, 0], [99, 1], [2, -2]] });
  assert.equal(path.id, 'path1');
  assert.deepEqual(path.points[1], [6, 1]);
  assert.throws(() => addPath(set, { points: [[0, 0]] }), /two points/);
  assert.throws(() => updatePath(set, 'path1', { points: [[0, 0]] }), /two points/);
  const target = findTarget(set, 'path1');
  assert.equal(target.kind, 'path'); assert.deepEqual(target.path.at(-1), [2, -2]);
  assert.deepEqual(normalizeSet(JSON.parse(JSON.stringify(set))), set);
  assert.equal(removePath(set, 'path1'), true);
  assert.equal(findTarget(set, 'path1'), null);
});
