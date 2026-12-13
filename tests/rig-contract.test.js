// The puppet must match the reference rig exactly: bone names, hierarchy,
// scale conventions, and the asset itself (materials, UVs, embedded texture)
// must be left untouched.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { loadRig, makePuppet, simulate, snapshotPose, ROOT, RIG_FILE, THREE } from './helpers/rig.js';
import { BONE_NAMES, BONE_PARENTS, Rig } from '../renderer/puppet/rig.js';
import { LANDMARK_IDS } from '../renderer/puppet/body.js';
import { REACH_TARGET_IDS, CHANNELS } from '../core/puppet-spec.js';
import { FACE_LAYOUT, faceLandmarkPoint } from '../renderer/face-layout.js';

// sha256 of the cornelius_final_rigged.fbx that was supplied with the project.
const SUPPLIED_RIG_SHA256 = '6dceed5cdb6846121d295c83cf661c3668745d292ef3c35b9b33c86a1570a95d';

test('assets/cornelius.fbx is byte-identical to the supplied rig', async () => {
  const hash = createHash('sha256').update(await readFile(RIG_FILE)).digest('hex');
  assert.equal(hash, SUPPLIED_RIG_SHA256);
});

test('the rig exposes exactly the expected bones and hierarchy', async () => {
  const model = await loadRig();
  const bones = new Map();
  model.traverse((node) => { if (node.isBone) bones.set(node.name, node); });
  assert.equal(bones.size, 33, 'cornelius.fbx has 33 bones');
  assert.deepEqual([...bones.keys()].sort(), Object.values(BONE_NAMES).sort(), 'every bone is mapped, none invented');
  for (const [key, parentKey] of Object.entries(BONE_PARENTS)) {
    assert.equal(bones.get(BONE_NAMES[key]).parent.name, BONE_NAMES[parentKey], `${BONE_NAMES[key]} parent`);
  }
  assert.equal(bones.get(BONE_NAMES.hips).parent, model, 'hips hang directly under the FBX root');
});

test('Rig refuses a skeleton with missing or re-parented bones', async () => {
  const model = await loadRig();
  model.getObjectByName('mixamorigLeftHand').name = 'renamed';
  assert.throws(() => new Rig(model), /missing expected bones: mixamorigLeftHand/);
  const other = await loadRig();
  const forearm = other.getObjectByName('mixamorigLeftForeArm');
  other.getObjectByName('mixamorigSpine').add(forearm);
  assert.throws(() => new Rig(other), /hierarchy mismatch/);
});

test('scale and axis conventions are read from the asset, and match what the app assumes', async () => {
  const { model, puppet } = await makePuppet();
  const { rig, body } = puppet;
  assert.equal(model.userData.unitScaleFactor, 1);
  assert.ok(Math.abs(body.height - 1) < 0.01, `character is ~1 unit tall (got ${body.height})`);
  assert.ok(Math.abs(body.floorY + 0.5) < 0.01, 'feet at y = -0.5: the model is centred on the origin');
  assert.ok(rig.restWorldPos[rig.index.arm_l].x > 0 && rig.restWorldPos[rig.index.arm_r].x < 0, "+X is the character's left");
  assert.ok(rig.restWorldPos[rig.index.toeEnd_l].z > rig.restWorldPos[rig.index.foot_l].z, 'the character faces +Z');
  for (const bone of rig.bones) assert.ok(bone.scale.distanceTo(new THREE.Vector3(1, 1, 1)) < 1e-6, `${bone.name} is unscaled`);
});

test('mesh, UVs, material and embedded texture survive loading untouched', async () => {
  const model = await loadRig();
  let mesh = null;
  model.traverse((node) => { if (node.isSkinnedMesh) mesh = node; });
  assert.ok(mesh, 'skinned mesh present');
  const { attributes } = mesh.geometry;
  assert.equal(attributes.position.count, 20562);          // 6854 triangles, as in the FBX
  assert.ok(attributes.uv && attributes.uv.count === attributes.position.count, 'UV set present');
  assert.ok(attributes.skinIndex && attributes.skinWeight, 'skin weights present');
  assert.equal(mesh.skeleton.bones.length, 28);
  assert.ok(mesh.material.map, 'diffuse texture is still attached to the material');
});

test('driving the puppet never changes bone lengths or scale, and release restores the relaxed pose', async () => {
  const { puppet } = await makePuppet();
  const { rig } = puppet;
  simulate(puppet, 1);
  const relaxed = snapshotPose(puppet);
  const restOffsets = rig.bones.map((bone) => bone.position.clone());
  puppet.scheduleMove({ channel: 'arm_l.forward', target: 120, start: puppet.now, hold: 'keep', owner: 'a' });
  puppet.scheduleMove({ channel: 'torso.bend', target: 35, start: puppet.now, hold: 'keep', owner: 'a' });
  puppet.scheduleMove({ channel: 'hips.y', target: -0.08, start: puppet.now, hold: 'keep', owner: 'a' });
  puppet.scheduleReach({ side: 'r', target: { landmark: 'nose' }, start: puppet.now, hold: 'keep', owner: 'a' });
  simulate(puppet, 2);
  for (let i = 1; i < rig.count; i += 1) {
    assert.ok(rig.bones[i].position.distanceTo(restOffsets[i]) < 1e-9, `${rig.bones[i].name} offset unchanged`);
    assert.ok(Math.abs(rig.bones[i].quaternion.length() - 1) < 1e-6, 'unit quaternion');
  }
  puppet.releaseAll(puppet.now);
  simulate(puppet, 3);
  assert.equal(puppet.busy, false, 'nothing is held after release');
  const after = snapshotPose(puppet);
  // Collision correction is path dependent to a hair (which point of the body the arm settles against).
  for (let i = 0; i < after.length; i += 1) assert.ok(relaxed[i].angleTo(after[i]) < 0.5 * (Math.PI / 180), `${rig.bones[i].name} back to the relaxed pose (within 0.5 deg)`);
  assert.ok(rig.bones[rig.index.hips].position.distanceTo(restOffsets[rig.index.hips]) < 0.02);
});

test('reach targets advertised to the LLM are exactly the ones the body implements', async () => {
  assert.deepEqual([...LANDMARK_IDS].sort(), [...REACH_TARGET_IDS].sort());
  const { puppet } = await makePuppet();
  for (const id of REACH_TARGET_IDS) assert.ok(puppet.body.landmarks[id] || puppet.body.armLandmarks[id], `landmark ${id} was fitted`);
});

test('face landmarks come from the layout the face is drawn with', async () => {
  const { puppet } = await makePuppet();
  const { rig, body } = puppet;
  const head = rig.index.head;
  const nose = faceLandmarkPoint('nose');
  const eye = faceLandmarkPoint('eye_l'); const mouth = faceLandmarkPoint('mouth');
  assert.ok(nose.y < eye.y && nose.y > mouth.y, 'nose lies between the eyes and the mouth');
  assert.ok(Math.abs(nose.x) < 1e-9, 'nose is on the centre line');
  const landmark = body.landmarks.nose;
  // The drawn face (decal) sits in front of the head mesh; the landmark is on the visible surface.
  assert.ok(landmark.localPoint.distanceTo(nose) < 1e-6);
  assert.equal(landmark.bone, head);
  assert.equal(FACE_LAYOUT.decalPosition[2], 0.127);
});

test('every channel has sane limits', () => {
  for (const channel of CHANNELS) assert.ok(channel.min < channel.max && channel.min <= 0 && channel.max >= 0, channel.id);
  assert.equal(new Set(CHANNELS.map((channel) => channel.id)).size, CHANNELS.length);
});

test('package.json: three 0.180.0 for the tests only; the page uses the vendored copy of the same release', async () => {
  const pkg = JSON.parse(await readFile(path.join(ROOT, 'package.json'), 'utf8'));
  assert.equal(pkg.dependencies, undefined, 'nothing to install on the server');
  assert.deepEqual(pkg.devDependencies, { three: '0.180.0' });
  const vendored = await readFile(path.join(ROOT, 'vendor', 'three', 'build', 'three.core.js'), 'utf8');
  assert.match(vendored, /const REVISION = '180'/, 'vendor/three is release 180, like the tests');
});
