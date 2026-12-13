// studio/normals.js: the supplied Cornelius mesh has no normals; the stage
// lights him from directions, so he gets smooth ones, and nothing else changes.
import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { loadRig } from './helpers/rig.js';
import { PuppetController } from '../renderer/puppet/puppet.js';
import { ensureSmoothNormals, addSmoothNormals } from '../studio/normals.js';

test('the reference rig arrives without normals, gets smooth unit normals, and keeps every other attribute', async () => {
  const root = await loadRig();
  let mesh = null;
  root.traverse((node) => { if (!mesh && node.isSkinnedMesh) mesh = node; });
  assert.equal(mesh.geometry.attributes.normal, undefined, 'the supplied file has none (why the avatar lit him with an ambient light)');
  const before = Object.fromEntries(Object.entries(mesh.geometry.attributes).map(([name, attribute]) => [name, Array.from(attribute.array)]));
  assert.equal(ensureSmoothNormals(root), 1);
  const normal = mesh.geometry.attributes.normal;
  assert.equal(normal.count, mesh.geometry.attributes.position.count);
  for (let i = 0; i < normal.count; i += 1) assert.ok(Math.abs(Math.hypot(normal.getX(i), normal.getY(i), normal.getZ(i)) - 1) < 1e-4, `unit normal at ${i}`);
  for (const [name, values] of Object.entries(before)) assert.deepEqual(Array.from(mesh.geometry.attributes[name].array), values, `${name} unchanged`);
  assert.equal(ensureSmoothNormals(root), 0, 'a mesh that has normals is left alone');
  // The puppet fits its body to the same mesh either way.
  assert.ok(new PuppetController(root).height > 0.9);
});

test('smooth, not faceted: copies of one position share a normal', () => {
  // Two triangles of a folded quad, unindexed (as FBXLoader delivers them): the shared edge gets the mean.
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 0, 0, 0, 0, -1, 0, 1, 0], 3));
  addSmoothNormals(geometry);
  const n = geometry.attributes.normal;
  const at = (i) => [n.getX(i), n.getY(i), n.getZ(i)].map((v) => Math.round(v * 1000) / 1000);
  assert.deepEqual(at(1), at(3), 'both copies of (1,0,0)');
  assert.deepEqual(at(2), at(5), 'both copies of (0,1,0)');
  assert.notDeepEqual(at(1), [0, 0, 1], 'not the flat normal of the first face: a blend of both');
});
