import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { PoseTrack } from '../studio/pose-track.js';

const keys = ['a', 'b'];
const bones = [new THREE.Quaternion(), new THREE.Quaternion()];
const face = { blink: 0, gazeX: 0, gazeY: 0, viseme: 'X', expression: 'neutral', speaking: false };
const push = (track, held) => track.push(bones, new THREE.Vector3(), face, { x: 0, y: 0, z: 0, yaw: 0 }, held);

test('carry: frames record which prop is in which hand; propsAt reads them back with the put-down points', () => {
  const track = new PoseTrack({ fps: 10, boneKeys: keys });
  for (let i = 0; i < 5; i += 1) push(track, null);
  for (let i = 0; i < 10; i += 1) push(track, { prop: 'ball1', side: i < 5 ? 'l' : 'r' });
  track.drops.push({ time: 1.4, prop: 'ball1', position: [1, 0.64, 2], yaw: 90 });
  for (let i = 0; i < 5; i += 1) push(track, null);
  assert.equal(track.heldAt(2), null);
  assert.deepEqual(track.heldAt(6), { prop: 'ball1', side: 'l' });
  assert.deepEqual(track.heldAt(12), { prop: 'ball1', side: 'r' });
  assert.equal(track.propsAt(0.2).size, 0, 'untouched until it is picked up');
  assert.deepEqual(track.propsAt(0.7).get('ball1'), { hand: 'l' });
  assert.deepEqual(track.propsAt(1.2).get('ball1'), { hand: 'r' });
  assert.deepEqual(track.propsAt(1.9).get('ball1'), { position: [1, 0.64, 2], yaw: 90 });
});

test('carry: two tracks differing only in what is carried are not equal', () => {
  const a = new PoseTrack({ fps: 10, boneKeys: keys }); const b = new PoseTrack({ fps: 10, boneKeys: keys });
  push(a, null); push(b, { prop: 'ball1', side: 'l' });
  assert.equal(a.equals(b), false);
  const c = new PoseTrack({ fps: 10, boneKeys: keys }); push(c, null);
  assert.equal(a.equals(c), true);
});
