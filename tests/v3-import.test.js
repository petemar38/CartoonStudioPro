import test from 'node:test';
import assert from 'node:assert/strict';
import { importV3Set, V3_SAMPLE, propTypeFor } from '../studio/v3-import.js';
import { findTarget } from '../studio/props.js';
import { cameraAt, normalizeSet } from '../studio/set.js';

test('a file that is not a v3 project is refused with the reason', () => {
  assert.equal(importV3Set(null).ok, false);
  assert.match(importV3Set({ format: 'studiov4_project' }).error, /not a Studio v3 project/);
});

test('camera, lighting, stage cameras with cuts, props and the backdrop come across', () => {
  const { ok, set, report } = importV3Set(structuredClone(V3_SAMPLE));
  assert.ok(ok);
  const key = set.lights.find((l) => l.id === 'key');
  assert.equal(key.intensity, 1.8);
  assert.ok(key.position[0] > 0 && key.position[1] > 2 && key.position[2] > 0, 'the key comes from the azimuth and elevation');
  assert.deepEqual(set.cameras.find((c) => c.name === 'v3 view').position, [0, 1.2, 3.8]);
  const close = set.cameras.find((c) => c.name === 'Close');
  assert.equal(close.fov, 30);
  assert.deepEqual(set.cuts, [{ time: 2, camera: close.id }], 'frame 24 at 12 fps is 2 s');
  assert.equal(cameraAt(set, 3).name, 'Close');
  assert.deepEqual(set.props.map((p) => [p.type, p.yaw, p.scale]), [['chair', 270, 1], ['tv', 0, 1.2]], 'radians become degrees, scale becomes a number');
  assert.equal(findTarget(set, 'chair1.seat').kind, 'seat');
  assert.deepEqual(set.backdrop, { image: '/studiov4/studio/favicon.svg', name: 'Lab' });
  assert.ok(report.imported.length >= 5);
});

test('what v4 does not keep, and what it cannot match, is listed rather than silently dropped', () => {
  const { report } = importV3Set(structuredClone(V3_SAMPLE));
  const text = report.skipped.join(' | ');
  assert.match(text, /Mystery statue/);
  assert.match(text, /2 clip blocks/); assert.match(text, /1 waypoints/); assert.match(text, /1 speech events/);
});

test('the pilot shape (no props, no stage cameras) still gives its camera, lighting and backdrop', () => {
  const { set } = importV3Set({ format: 'cornelius_project', timeline: { fps: 12 }, camera: { position: { x: 0, y: 1.2, z: 3.8 }, target: { x: 0, y: 0.9, z: 0 } }, calibration: { lighting: { azimuth: 35, elevation: 55, keyIntensity: 1.8, ambientIntensity: 1.3, ambientColor: '#ffffff', stageLights: [] } }, props: [], stageCameras: [], imagePlateUrl: '/assets/scenes/lab.jpg', imagePlateFilename: 'Lab' });
  assert.equal(set.cameras.length, 5);
  assert.equal(set.props.length, 0);
  assert.equal(set.backdrop.name, 'Lab');
});

test('the imported set is already valid, and unsafe backdrop addresses are dropped', () => {
  const { set } = importV3Set(structuredClone(V3_SAMPLE));
  assert.deepEqual(normalizeSet(set), set);
  assert.equal(importV3Set({ format: 'cornelius_project', imagePlateUrl: 'javascript:alert(1)' }).set.backdrop, null);
  assert.equal(importV3Set({ format: 'cornelius_project', imagePlateUrl: 'data:image/png;base64,AAAA' }).set.backdrop, null);
});

test('prop types are guessed from stock type, catalog id or name', () => {
  assert.equal(propTypeFor({ name: 'Office desk' }), 'table');
  assert.equal(propTypeFor({ stockType: 'monitor' }), 'tv');
  assert.equal(propTypeFor({ catalogId: 'floor_lamp' }), 'lamp');
  assert.equal(propTypeFor({ name: 'Gizmo' }), null);
});
