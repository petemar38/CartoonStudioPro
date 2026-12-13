// The cast beyond the reference rig. Every other character is loaded through
// the app's own loader and must (1) end up in the reference rig's conventions -
// bone names, hierarchy, scale - with its file, materials, UVs, skin weights
// and embedded texture intact, and (2) behave: the supplied mocap keyframes and
// every demo scene are played on it and measured in world space, bones and
// CPU-skinned mesh alike.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { ROOT, RIG_FILE, simulate, TestStage, snapshotPose, maxRotationDelta, bonePosition, armPenetration, loadRig, FPS } from './helpers/rig.js';
import { recordImageRequests, loadPlain, skinnedMeshOf, settle, skinSample, sha256, hashArray, THREE } from './helpers/characters.js';
import { loadCharacterNode } from '../scripts/lib/load-character-node.js';
import { PuppetController } from '../renderer/puppet/puppet.js';
import { CHARACTERS, CHARACTER_IDS, DEFAULT_CHARACTER_ID, characterById, resolveCharacter, characterCapabilities, bodyOptions } from '../core/characters.js';
import { BONE_NAMES, BONE_PARENTS, Rig } from '../renderer/puppet/rig.js';
import { JointModel } from '../renderer/puppet/joints.js';
import { REACH_TARGET_IDS, CHANNELS } from '../core/puppet-spec.js';
import { inspectCharacter, conformToReference, REFERENCE_CONVENTION } from '../renderer/characters/conform.js';
import { readFbxFile, sniffImageMime, specularFactorOf, isBinaryFbx } from '../renderer/characters/fbx-file.js';
import { sampleClip, applyFrame } from '../scripts/lib/mocap.js';
import { DEMO_SCENES, demoScene } from '../core/demo-script.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { BeatPerformer } from '../core/performer.js';
import profile from '../renderer/puppet/mocap-profile.js';
import { HAS_ZOMBIES, SKIP_ZOMBIES, SKIP_MOCAP, SKIP_ZOMBIES_OR_MOCAP } from './helpers/assets.js';

const imageRequests = recordImageRequests();          // before anything is loaded
const DEG = 180 / Math.PI;
const speak = (text) => createProceduralSpeech(text, 1);
/** The fastest any joint may turn between two frames: the puppet's own output ceiling (900 deg/s at 30 fps). */
const MAX_STEP = 30.5;

/**
 * What the supplied files contain. The hashes were taken from the files themselves with a
 * separate reader (not three.js): the file, the image packed into it, and its UV set written
 * out per polygon vertex as float32 pairs - the order a non-indexed mesh stores it in.
 */
const SUPPLIED = {
  'hoodie-zombie': {
    file: 'faf1ad7a0879d100010588c0bfd060f287028c1419fc9a9eeb7b04a9ec58ee9e',
    texture: '51a2aa660d5d71d29fe2b4603b7e4c0140a161f59cd4c605f05d12d6e36a3357', textureBytes: 867268,
    uv: 'c60bf03fc934558f2867ed916d78d270fc1486183b68a118d277af89e1144bae',
    bones: 25, skinBones: 25, triangles: 282501, restPose: 'A-pose', unitScaleFactor: 1, armatureScale: 100, fingers: 'absent', height: 180, floorY: 0,
    virtualBones: 8, fingersAfter: 'virtual',
    // The scanned mesh is open at the right hip, just under the hem of the hoodie (about 1.2 % x 2.5 % of
    // body height): a ray aimed at that hip from the side goes through and lands inside the left hip.
    bridgedLandmarks: { hip_r: 'bridged' },
  },
  'office-zombie': {
    file: '622e47dcd1136244799f2809dd1a3a0e9bc07a6b6c36dbe92565440ad85488ea',
    texture: '0e7bf0f3b235bce03be36d24b0a94ad2ff235f0a4262cd4e3caddb1672c72d64', textureBytes: 1548208,
    uv: 'a34eba7bad4851b980319e74a534525e7a93e126a6c4e3de1e6bb476bfceec0a',
    bones: 33, skinBones: 33, triangles: 296272, restPose: 'T-pose', unitScaleFactor: 100, armatureScale: 1, fingers: 'unskinned', height: 1.0004, floorY: -0.5007,
    virtualBones: 0, fingersAfter: 'unskinned',
    bridgedLandmarks: {},
  },
};

/**
 * How far (degrees, worst frame) a limb may point away from where the same mocap keyframe puts
 * it on the reference rig. The reference itself is within the first column (what the channel
 * representation loses). The hoodie zombie rests in an A-pose with its elbows bent and its
 * arms held forward, and with its feet pitched: the puppet takes the rest pose of elbows and
 * ankles as their zero, so its forearms and feet carry that offset in every pose.
 */
const KEYFRAME_TOLERANCE = {
  cornelius: { upperArm: 5, foreArm: 6, thigh: 0.5, shin: 2.5, spine: 1.5, head: 9, foot: 15 },
  'office-zombie': { upperArm: 5, foreArm: 6, thigh: 2, shin: 4, spine: 2, head: 9, foot: 15 },
  'hoodie-zombie': { upperArm: 5, foreArm: 27, thigh: 5.5, shin: 5.5, spine: 3, head: 9, foot: 35 },
};
const SEGMENTS = {
  upperArm_l: ['arm_l', 'forearm_l'], upperArm_r: ['arm_r', 'forearm_r'], foreArm_l: ['forearm_l', 'hand_l'], foreArm_r: ['forearm_r', 'hand_r'],
  thigh_l: ['upleg_l', 'leg_l'], thigh_r: ['upleg_r', 'leg_r'], shin_l: ['leg_l', 'foot_l'], shin_r: ['leg_r', 'foot_r'],
  spine: ['hips', 'neck'], head: ['head', 'headEnd'], foot_l: ['foot_l', 'toe_l'], foot_r: ['foot_r', 'toe_r'],
};
const CLIPS = ['Breathing Idle.fbx', 'Reacting.fbx', 'Walking.fbx'];

const ZOMBIES = CHARACTERS.filter((character) => !character.reference);

// ---------------------------------------------------------------------------------------------
test('the cast: one reference rig, two zombies, ids and files as the app expects', async () => {
  assert.deepEqual(CHARACTER_IDS, ['cornelius', 'hoodie-zombie', 'office-zombie']);
  assert.equal(DEFAULT_CHARACTER_ID, 'cornelius');
  assert.equal(CHARACTERS.filter((character) => character.reference).length, 1);
  assert.equal(path.join(ROOT, characterById('cornelius').file), RIG_FILE, 'the reference character is the reference rig');
  for (const character of CHARACTERS) {
    if (character.reference || HAS_ZOMBIES) assert.ok(isBinaryFbx((await readFile(path.join(ROOT, character.file))).buffer), `${character.file} is there`);
    assert.ok(['decal', 'none'].includes(character.face));
    assert.equal(characterCapabilities(character).lipSync, character.face === 'decal');
    assert.equal(bodyOptions(character).fit, character.reference ? 'reference' : 'regions');
  }
  assert.equal(resolveCharacter('Office-Zombie ').id, 'office-zombie');
  for (const unknown of [undefined, null, '', 'ghoul', 42]) assert.equal(resolveCharacter(unknown).id, 'cornelius', 'an unknown id falls back to the reference character');
});

test('the supplied zombie rigs are in assets/ byte for byte', { skip: SKIP_ZOMBIES }, async () => {
  for (const character of ZOMBIES) assert.equal(sha256(await readFile(path.join(ROOT, character.file))), SUPPLIED[character.id].file, character.file);
});

test('fbx-file: finds the images FBXLoader cannot name and the highlight strength it ignores', async () => {
  const read = async (file) => { const bytes = await readFile(path.join(ROOT, file)); return readFbxFile(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength)); };
  const reference = await read('assets/cornelius.fbx');
  assert.equal(reference.media.length, 1);
  assert.equal(reference.media[0].mime, 'image/png'); assert.equal(reference.media[0].decodedByLoader, true, 'the reference texture needs no help');
  assert.ok(reference.materials.every((material) => specularFactorOf(material) === null), 'nothing to apply to the reference materials');
  for (const character of HAS_ZOMBIES ? ZOMBIES : []) {
    const { version, media, materials } = await read(character.file);
    assert.equal(version, 7400);
    assert.equal(media.length, 1);
    assert.equal(media[0].mime, 'image/webp'); assert.equal(media[0].decodedByLoader, false, `FBXLoader would drop "${media[0].relativeFileName}"`);
    assert.equal(media[0].bytes.byteLength, SUPPLIED[character.id].textureBytes);
    assert.equal(sha256(media[0].bytes), SUPPLIED[character.id].texture, 'the bytes are the packed image, untouched');
    assert.equal(materials.length, 1);
    assert.equal(materials[0].name, 'Material_0'); assert.equal(materials[0].shadingModel, 'Phong');
    assert.equal(specularFactorOf(materials[0]), 0.25);
  }
  // Not FBX, truncated, ASCII: nothing found, nothing thrown.
  assert.deepEqual(readFbxFile(new ArrayBuffer(8)), { version: 0, media: [], materials: [] });
  assert.deepEqual(readFbxFile(new TextEncoder().encode('; FBX 7.4.0 project file\n').buffer), { version: 0, media: [], materials: [] });
  assert.equal(sniffImageMime(new Uint8Array(16)), null);
  assert.equal(sniffImageMime(Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg');
});

test('conforming refuses what it cannot bring to the contract, and leaves the reference rig alone', async () => {
  const reference = await loadRig();
  const report = inspectCharacter(reference);
  assert.deepEqual(report.problems, []);
  assert.ok(Object.values(report.conventional).every(Boolean), 'the reference rig is its own convention');
  assert.equal(report.bones.inAsset, 33); assert.equal(report.restPose.kind, 'T-pose');
  const before = reference.children.map((child) => child.name);
  const result = conformToReference(reference);
  assert.deepEqual(result.changes, { reparentedHips: false, baked: null, virtualBones: [], unitScales: 0 });
  assert.deepEqual(reference.children.map((child) => child.name), before);

  const missing = await loadRig();
  missing.getObjectByName('mixamorigLeftForeArm').name = 'LeftForeArm';
  assert.throws(() => conformToReference(missing), /missing bones: mixamorigLeftForeArm/);
  const reparented = await loadRig();
  reparented.getObjectByName('mixamorigSpine').add(reparented.getObjectByName('mixamorigLeftUpLeg'));
  assert.throws(() => conformToReference(reparented), /mixamorigLeftUpLeg hangs under mixamorigSpine/);
  const scaled = await loadRig();
  scaled.getObjectByName('mixamorigHead').scale.set(2, 2, 2);
  assert.throws(() => conformToReference(scaled), /bones with a scale of their own: mixamorigHead/);
  const halfHand = await loadRig();
  halfHand.getObjectByName('mixamorigLeftHandIndex3').removeFromParent();
  assert.throws(() => conformToReference(halfHand), /left finger chain is incomplete/);
  const placed = await loadRig();
  placed.position.set(0, 1, 0);
  assert.throws(() => inspectCharacter(placed), /before it is placed in the scene/);
});

// ---------------------------------------------------------------------------------------------
for (const character of ZOMBIES) {
  const supplied = SUPPLIED[character.id];

  test(`${character.label}: reference conventions, asset preserved, body fitted`, { skip: SKIP_ZOMBIES_OR_MOCAP }, async (t) => {
    // --- what three's FBXLoader alone makes of the file: the baseline everything is compared with ---
    imageRequests.length = 0;
    let plain = await loadPlain(character);
    const plainMesh = skinnedMeshOf(plain);
    const plainMaterial = [].concat(plainMesh.material)[0];
    const plainFacts = {
      report: inspectCharacter(plain),
      uv: hashArray(plainMesh.geometry.attributes.uv.array), skinIndex: hashArray(plainMesh.geometry.attributes.skinIndex.array), skinWeight: hashArray(plainMesh.geometry.attributes.skinWeight.array),
      position: hashArray(plainMesh.geometry.attributes.position.array), vertices: plainMesh.geometry.attributes.position.count,
      material: { type: plainMaterial.type, name: plainMaterial.name, color: plainMaterial.color.getHex(), specular: plainMaterial.specular.clone(), shininess: plainMaterial.shininess, opacity: plainMaterial.opacity, transparent: plainMaterial.transparent, side: plainMaterial.side, emissiveIntensity: plainMaterial.emissiveIntensity },
      sample: skinSample(plain, 211),
      imageRequests: imageRequests.map((request) => request.url),
    };
    plain = null;

    // --- the same file through the app's loader; measured at rest before the puppet poses it ---
    imageRequests.length = 0;
    const loaded = await loadCharacterNode(character);
    const model = loaded.root;
    const mesh = skinnedMeshOf(model);
    const requested = imageRequests.slice();
    const restSkin = skinSample(model, 211);
    const restSkinFine = skinSample(model, 97);
    const puppet = new PuppetController(model, bodyOptions(character));
    const { rig, body } = puppet;

    await t.test('the file is what was supplied: bones, pose, scale as measured before anything is changed', () => {
      const { before } = loaded.report;
      assert.deepEqual(before, plainFacts.report, 'measured on the loader\'s own output');
      assert.equal(before.bones.inAsset, supplied.bones);
      assert.equal(before.mesh.skinBones, supplied.skinBones);
      assert.equal(before.mesh.triangles, supplied.triangles);
      assert.equal(before.restPose.kind, supplied.restPose);
      assert.equal(before.unitScaleFactor, supplied.unitScaleFactor);
      assert.ok(Math.abs(before.armature.scale - supplied.armatureScale) < 1e-6);
      assert.deepEqual(before.fingers, { l: supplied.fingers, r: supplied.fingers });
      assert.ok(Math.abs(before.body.height - supplied.height) < 1e-3 * supplied.height, `height ${before.body.height}`);
      assert.ok(Math.abs(before.body.floorY - supplied.floorY) < 1e-3, `floor ${before.body.floorY}`);
      assert.ok(before.restBindDeviation < 1e-4, 'the file rests in the pose its mesh was bound in');
      assert.deepEqual(before.bones.extra, []);
    });

    await t.test('bones: exactly the reference names and hierarchy, hips directly under the root, nothing scaled', () => {
      const bones = new Map();
      model.traverse((node) => { if (node.isBone) bones.set(node.name, node); });
      assert.deepEqual([...bones.keys()].sort(), Object.values(BONE_NAMES).sort(), 'every bone of the contract, none besides');
      for (const [key, parentKey] of Object.entries(BONE_PARENTS)) assert.equal(bones.get(BONE_NAMES[key]).parent.name, BONE_NAMES[parentKey], `${BONE_NAMES[key]} parent`);
      assert.equal(bones.get(BONE_NAMES.hips).parent, model, 'hips hang directly under the root, as in the reference rig');
      assert.deepEqual(model.children.map((child) => child.type).sort(), ['Bone', 'SkinnedMesh'], 'no armature node left behind');
      for (const bone of bones.values()) assert.ok(bone.scale.distanceTo(new THREE.Vector3(1, 1, 1)) < 1e-6, `${bone.name} is unscaled (to the reference rig's own tolerance)`);
      assert.equal(loaded.report.changes.unitScales, loaded.report.before.bones.scaleNoise, 'only rounding noise was removed from bone scales');
      const virtual = [...bones.values()].filter((bone) => bone.userData.virtual);
      assert.equal(virtual.length, supplied.virtualBones);
      assert.deepEqual(loaded.report.changes.virtualBones.slice().sort(), virtual.map((bone) => bone.name).sort());
      for (const bone of virtual) assert.ok(!mesh.skeleton.bones.includes(bone) && /HandIndex[1-4]$/.test(bone.name), `${bone.name} is a finger bone that moves no skin`);
      assert.equal(mesh.skeleton.bones.length, supplied.skinBones, 'the skeleton the mesh is skinned to is the file\'s own');
      assert.deepEqual(loaded.report.after.fingers, { l: supplied.fingersAfter, r: supplied.fingersAfter });
      assert.equal(rig.count, 33);
      assert.doesNotThrow(() => new Rig(model), 'the reference rig contract accepts it as it is');
    });

    await t.test('scale and axes: about 1 unit tall, soles at y = -0.5, facing +Z, +X his left, mesh stored in model space', () => {
      const { height, floorY, tolerance } = REFERENCE_CONVENTION;
      assert.ok(Math.abs(body.height - height) < tolerance, `height ${body.height}`);
      assert.ok(Math.abs(body.floorY - floorY) < tolerance, `floor ${body.floorY}`);
      assert.ok(rig.restWorldPos[rig.index.arm_l].x > 0 && rig.restWorldPos[rig.index.arm_r].x < 0);
      assert.ok(rig.restWorldPos[rig.index.toeEnd_l].z > rig.restWorldPos[rig.index.foot_l].z);
      assert.ok(Math.abs(rig.baseScale - 1) < 1e-9 && rig.basePos.length() < 1e-9 && Math.abs(rig.baseQuat.w) > 1 - 1e-12, 'nothing between the root and the hips');
      const identity = new THREE.Matrix4();
      for (const matrix of [mesh.bindMatrix, mesh.matrixWorld]) assert.ok(matrix.elements.every((value, i) => Math.abs(value - identity.elements[i]) < 1e-6));
      assert.ok(Object.values(loaded.report.after.conventional).every(Boolean));
    });

    await t.test('the skin is the same body, only placed and sized like the reference', () => {
      // Every sampled vertex, where the rest pose puts it now, against where it was in the loader's output.
      const baked = loaded.report.changes.baked;
      const scale = baked ? baked.scale : 1; const shiftY = baked ? baked.shiftY : 0;
      assert.equal(restSkin.points.length, plainFacts.sample.points.length);
      let worst = 0;
      restSkin.points.forEach((point, i) => {
        const was = plainFacts.sample.points[i];
        worst = Math.max(worst, Math.abs(point.x - scale * was.x), Math.abs(point.y - (scale * was.y + shiftY)), Math.abs(point.z - scale * was.z));
      });
      assert.ok(worst < 1e-5, `largest difference ${worst.toExponential(2)} model units`);
      if (!baked) assert.equal(hashArray(mesh.geometry.attributes.position.array), plainFacts.position, 'nothing to bake: the vertex positions are the loader\'s, bit for bit');
      else assert.ok(Math.abs(scale * supplied.height - 1) < 1e-6 && baked.armatureScale === supplied.armatureScale && Math.abs(baked.armatureRotationDeg - 90) < 1e-6, 'the bake undoes exactly the armature transform and the size');
    });

    await t.test('UVs, skin weights, index and material come through untouched', () => {
      const { attributes, index } = mesh.geometry;
      assert.equal(attributes.position.count, plainFacts.vertices);
      assert.equal(attributes.position.count, 3 * supplied.triangles, 'every triangle of the file, none merged or dropped');
      assert.equal(index, null);
      assert.equal(attributes.uv.count, attributes.position.count);
      assert.equal(hashArray(attributes.uv.array), supplied.uv, 'the UV set is the file\'s, value for value');
      assert.equal(hashArray(attributes.uv.array), plainFacts.uv);
      assert.equal(hashArray(attributes.skinIndex.array), plainFacts.skinIndex);
      assert.equal(hashArray(attributes.skinWeight.array), plainFacts.skinWeight);
      const material = [].concat(mesh.material)[0];
      assert.equal([].concat(mesh.material).length, 1);
      const { specular, ...rest } = plainFacts.material;
      assert.deepEqual({ type: material.type, name: material.name, color: material.color.getHex(), shininess: material.shininess, opacity: material.opacity, transparent: material.transparent, side: material.side, emissiveIntensity: material.emissiveIntensity }, rest);
      assert.equal(material.type, 'MeshPhongMaterial'); assert.equal(material.name, 'Material_0');
      assert.equal(material.transparent, false, 'the texture has an alpha channel (unused atlas space); the material stays opaque');
      // The one deliberate difference: the highlight is as strong as the file says (SpecularColor x SpecularFactor).
      assert.deepEqual(loaded.materialFixes, [{ name: 'Material_0', specularFactor: 0.25 }]);
      for (const channel of ['r', 'g', 'b']) assert.ok(Math.abs(material.specular[channel] - 0.25 * specular[channel]) < 1e-9);
    });

    await t.test('the embedded texture reaches the material (FBXLoader alone drops it)', async () => {
      // Baseline: the loader asks the disk for a file that is not there.
      assert.equal(plainFacts.imageRequests.length, 1);
      assert.ok(!plainFacts.imageRequests[0].startsWith('blob:') && /\.fbm/.test(plainFacts.imageRequests[0]), `plain FBXLoader asks for ${plainFacts.imageRequests[0]}`);
      // The app's loader: the image shown is the packed one, under its real type.
      assert.equal(requested.length, 1);
      assert.ok(requested[0].url.startsWith('blob:'), `asked for ${requested[0].url}`);
      assert.equal(requested[0].type, 'image/webp');
      const bytes = await requested[0].bytes;
      assert.equal(bytes.length, supplied.textureBytes);
      assert.equal(sha256(bytes), supplied.texture, 'the packed image, byte for byte');
      assert.deepEqual(loaded.repairedTextures.map((item) => [item.mime, item.bytes]), [['image/webp', supplied.textureBytes]]);
      const material = [].concat(mesh.material)[0];
      assert.ok(material.map?.image, 'the diffuse map has its image');
      assert.equal(material.map.colorSpace, THREE.SRGBColorSpace);
      assert.equal(material.map.name, 'base_color_texture');
    });

    await t.test('collision body and reach targets: every target exists, parts are where the skeleton says', () => {
      for (const id of REACH_TARGET_IDS) assert.ok(body.landmarks[id] || body.armLandmarks[id], `landmark ${id} was fitted`);
      for (const id of ['head_top_l', 'head_top_r', 'clasp_l', 'clasp_r']) assert.ok(body.landmarks[id], `${id} was fitted`);
      const radius = Object.fromEntries(body.capsules.map((capsule) => [capsule.id, capsule.radius]));
      // (Read by dominant bone, as for the reference, the office zombie's chest comes out 1 cm thin: its front is weighted to the clavicles.)
      for (const id of ['chest', 'belly', 'pelvis']) assert.ok(radius[id] > 0.045 && radius[id] < 0.11, `${id} radius ${radius[id].toFixed(3)}`);
      for (const id of ['head', 'neck']) assert.ok(radius[id] > 0.03 && radius[id] < 0.08, `${id} radius ${radius[id].toFixed(3)}`);
      for (const side of ['l', 'r']) {
        for (const id of [`thigh_${side}`, `upperarm_${side}`, `forearm_${side}`, `hand_${side}`]) assert.ok(radius[id] > 0.015 && radius[id] < 0.07, `${id} radius ${radius[id].toFixed(3)}`);
        assert.ok(radius[`upperarm_${side}`] >= radius[`forearm_${side}`] - 0.003 && radius[`forearm_${side}`] > radius[`hand_${side}`], 'limbs taper');
      }
      // The face is part of the skin: its landmarks lie on it, in front, in order from chin to forehead.
      const at = (id) => body.landmarks[id].localPoint.clone().applyQuaternion(rig.restWorldQuat[body.landmarks[id].bone]).add(rig.restWorldPos[body.landmarks[id].bone]);     // in the rest pose
      const face = Object.fromEntries(['chin', 'mouth', 'nose', 'forehead', 'cheek_l', 'cheek_r'].map((id) => [id, at(id)]));
      assert.ok(face.chin.y < face.mouth.y && face.mouth.y < face.nose.y && face.nose.y < face.forehead.y, 'chin < mouth < nose < forehead');
      assert.ok(face.cheek_l.x > face.nose.x + 0.01 && face.cheek_r.x < face.nose.x - 0.01, 'cheeks either side of the nose (his left is +X)');
      const head = rig.restWorldPos[rig.index.head];
      const headSkin = [];
      for (let i = 0; i < body.vertices.length; i += 7) if (body.dominant[i] === rig.index.head || body.dominant[i] === rig.index.neck) headSkin.push(body.vertices[i]);
      for (const [id, point] of Object.entries(face)) {
        assert.ok(point.z > head.z + 0.02, `${id} is on the front of the head`);
        assert.ok(point.y > rig.restWorldPos[rig.index.neck].y && point.y < body.floorY + body.height, `${id} is at head height`);
        const nearest = headSkin.reduce((best, vertex) => Math.min(best, vertex.distanceTo(point)), Infinity);
        assert.ok(nearest < 0.006, `${id} lies on the head's skin (${nearest.toFixed(4)} from the nearest vertex)`);
      }
      // The nose is the most forward point of the face's centre line.
      assert.ok(face.nose.z >= Math.max(face.mouth.z, face.chin.z) - 1e-6, 'nothing below the nose sticks out further');
    });

    await t.test('sided reach targets are on their own side, mirrored and on the skin - also where the scanned mesh has a hole', () => {
      const at = (id) => body.landmarks[id].localPoint.clone().applyQuaternion(rig.restWorldQuat[body.landmarks[id].bone]).add(rig.restWorldPos[body.landmarks[id].bone]);
      const outward = (id) => body.landmarks[id].localNormal.clone().applyQuaternion(rig.restWorldQuat[body.landmarks[id].bone]);
      const centre = rig.restWorldPos[rig.index.hips].x;
      for (const name of ['hip', 'shoulder', 'ribs', 'ear', 'thigh', 'cheek']) {
        const left = at(`${name}_l`); const right = at(`${name}_r`);
        // (His left is +X.) A target on the wrong side sends the hand across the body to the wrong place.
        assert.ok(left.x > centre + 0.02, `${name}_l is on his left (x ${left.x.toFixed(3)})`);
        assert.ok(right.x < centre - 0.02, `${name}_r is on his right (x ${right.x.toFixed(3)})`);
        assert.ok(Math.abs(left.x + right.x - 2 * centre) < 0.02 && Math.abs(left.y - right.y) < 0.02 && Math.abs(left.z - right.z) < 0.02, `${name}_l / ${name}_r mirror each other: ${left.toArray().map((v) => v.toFixed(3))} vs ${right.toArray().map((v) => v.toFixed(3))}`);
        if (name !== 'thigh' && name !== 'cheek') {                // (thighs and cheeks are touched from the front)
          assert.ok(outward(`${name}_l`).x > 0.2 && outward(`${name}_r`).x < -0.2, `${name}: the surface faces outward on either side`);
        }
      }
      // Every fixed target is met before the ray reaches the middle of the body: none lies on the far side.
      for (const [id, landmark] of Object.entries(body.landmarks)) {
        if (landmark.internal) continue;
        const point = at(id); const normal = outward(id);
        const inward = new THREE.Vector3(centre, point.y, rig.restWorldPos[rig.index[landmark.part === 'head' ? 'head' : 'hips']].z).sub(point);
        inward.y = 0;
        if (Math.abs(normal.y) > 0.9 || inward.length() < 0.02) continue;      // seen from above, or on the centre line
        assert.ok(normal.dot(inward) < 0.02, `${id} faces away from the body's axis (it is on the near side of the body)`);
      }
      // Where the mesh is open, the target is bridged from the skin right beside the hole - and only there.
      assert.deepEqual(body.landmarkNotes, supplied.bridgedLandmarks);
      for (const id of Object.keys(supplied.bridgedLandmarks)) {
        const point = at(id);
        let nearest = Infinity;
        for (let i = 0; i < body.vertices.length; i += 1) nearest = Math.min(nearest, body.vertices[i].distanceToSquared(point));
        assert.ok(Math.sqrt(nearest) < 0.03, `${id} is within the width of the hole of real skin (${Math.sqrt(nearest).toFixed(4)})`);
      }
    });

    // ---------------------------------------------------------------------------------------------
    await t.test('mocap keyframes in world space: joints land where the same keyframe puts them on the reference rig', async () => {
      const reference = new Rig(await loadRig());
      const referenceJoints = new JointModel(reference, profile.shares);
      const joints = new JointModel(rig, profile.shares);
      const direction = (which, [from, to]) => new THREE.Vector3().subVectors(which.wp[which.index[to]], which.wp[which.index[from]]).normalize();
      const restLengths = rig.keys.map((key, i) => (rig.parent[i] < 0 ? 0 : rig.restWorldPos[i].distanceTo(rig.restWorldPos[rig.parent[i]])));
      const tolerance = KEYFRAME_TOLERANCE[character.id];
      const dominantRig = Array.from(restSkinFine.index, (vertex) => body.dominant[vertex]);
      const restReach = restSkinFine.points.map((point, k) => point.distanceTo(rig.restWorldPos[dominantRig[k]]));
      let frames = 0; let skinned = 0;
      for (const file of CLIPS) {
        const clip = await sampleClip(reference, path.join(ROOT, 'assets', 'mocap', file));
        const worst = Object.fromEntries(Object.keys(tolerance).map((group) => [group, 0]));
        let worstChannel = 0;
        clip.frames.forEach((frame, f) => {
          // The keyframe on the reference rig (forward kinematics of the clip's own rotations) ...
          applyFrame(reference, frame);
          const channels = referenceJoints.channelsFromLocals(frame.q);
          // ... and on this character, through the joint channels, as the puppet drives it.
          rig.resetPose(); joints.compose(channels); rig.updateWorld();
          for (const [name, pair] of Object.entries(SEGMENTS)) {
            const group = name.replace(/_[lr]$/, '');
            worst[group] = Math.max(worst[group], direction(reference, pair).angleTo(direction(rig, pair)) * DEG);
          }
          // The pose is one the joint model can read back: the channels it was given.
          const back = joints.channelsFromLocals(rig.q);
          for (const channel of CHANNELS) if (channel.unit === 'deg' && !/^(body|neck)\./.test(channel.id)) worstChannel = Math.max(worstChannel, Math.abs(back[channel.index] - channels[channel.index]));
          // Bones keep their lengths and stay finite in world space.
          for (let i = 0; i < rig.count; i += 1) {
            assert.ok(Number.isFinite(rig.wp[i].x + rig.wp[i].y + rig.wp[i].z), `${rig.keys[i]} finite`);
            if (rig.parent[i] >= 0) assert.ok(Math.abs(rig.wp[i].distanceTo(rig.wp[rig.parent[i]]) - restLengths[i]) < 1e-9, `${rig.keys[i]} keeps its length`);
          }
          // The skin follows: every sampled vertex stays with the bone that moves it most (nothing flies off, nothing collapses).
          if (f % 10 === 0) {
            rig.apply();
            const posed = skinSample(model, 97);
            posed.points.forEach((point, k) => {
              assert.ok(Number.isFinite(point.x + point.y + point.z), 'finite vertex');
              const reach = point.distanceTo(rig.wp[dominantRig[k]]);
              assert.ok(reach < 1.6 * restReach[k] + 0.03 && reach > 0.4 * restReach[k] - 0.03, `${file} frame ${f}: a vertex of ${rig.keys[dominantRig[k]]} is ${reach.toFixed(3)} from its bone (${restReach[k].toFixed(3)} at rest)`);
            });
            skinned += 1;
          }
          frames += 1;
        });
        for (const [group, limit] of Object.entries(tolerance)) assert.ok(worst[group] <= limit, `${file}: ${group} is up to ${worst[group].toFixed(1)} deg off the reference pose (allowed ${limit})`);
        assert.ok(worstChannel < 0.01, `${file}: channels read back within ${worstChannel.toExponential(1)} deg`);
        t.diagnostic(`${file}: ${clip.frames.length} keyframes, worst direction error (deg) ${Object.entries(worst).map(([group, value]) => `${group} ${value.toFixed(1)}`).join(', ')}`);
      }
      assert.ok(frames > 400 && skinned > 40);
      rig.resetPose(); rig.updateWorld(); rig.apply();
      puppet.update(0, puppet.now);
    });

    await t.test('every demo scene at 30 fps: smooth, within limits, feet planted, returns to rest', () => {
      simulate(puppet, 1);
      const footRest = { l: rig.restWorldQuat[rig.index.foot_l], r: rig.restWorldQuat[rig.index.foot_r] };
      for (const scene of DEMO_SCENES) {
        settle(puppet);
        const relaxed = snapshotPose(puppet);
        const stage = new TestStage(puppet, speak);
        const metrics = { maxStep: 0, fastFrames: 0, maxSlip: 0, maxFootTilt: 0, intoBody: { depth: -Infinity, pair: '' }, intoArm: { depth: -Infinity, pair: '' }, frames: 0 };
        const bodyParts = body.capsules.filter((capsule) => !capsule.group.startsWith('arm_')).map((capsule) => capsule.id);
        let previous = snapshotPose(puppet);
        const frame = () => {
          metrics.frames += 1;
          const pose = snapshotPose(puppet);
          for (const quat of pose) assert.ok(Number.isFinite(quat.x + quat.y + quat.z + quat.w) && Math.abs(quat.length() - 1) < 1e-6, 'finite unit rotation');
          const step = maxRotationDelta(previous, pose); previous = pose;
          metrics.maxStep = Math.max(metrics.maxStep, step);
          if (step > 20) metrics.fastFrames += 1;
          for (const channel of CHANNELS) assert.ok(puppet.values[channel.index] >= channel.min - 1e-9 && puppet.values[channel.index] <= channel.max + 1e-9, `${channel.id} within its limits`);
          for (const side of ['l', 'r']) {
            const arm = puppet.arms[side];
            const elbow = puppet.joints.decomposeBone(arm.fore, rig.q[arm.fore])[0];
            assert.ok(elbow > -0.5 && elbow < 146, `${side} elbow bend ${elbow.toFixed(1)} stays anatomical`);
            const region = arm.goal?.region;
            const ignore = region ? body.capsules.filter((capsule) => capsule.group === region).flatMap((capsule) => [`hand_${side}~${capsule.id}`, `forearm_${side}~${capsule.id}`]) : [];
            // Against the body, and against the other arm (which a hand may be resting on: a fold, a hand on an elbow).
            const other = side === 'l' ? 'r' : 'l';
            const intoBody = armPenetration(puppet, side, { ignore: [...ignore, `upperarm_${other}`, `forearm_${other}`, `hand_${other}`] });
            const intoArm = armPenetration(puppet, side, { ignore: [...ignore, ...bodyParts] });
            if (intoBody.depth > metrics.intoBody.depth) metrics.intoBody = intoBody;
            if (intoArm.depth > metrics.intoArm.depth) metrics.intoArm = intoArm;
            metrics.maxSlip = Math.max(metrics.maxSlip, puppet.legs[side].slip);
            metrics.maxFootTilt = Math.max(metrics.maxFootTilt, rig.wq[puppet.legs[side].foot].angleTo(footRest[side]) * DEG);
          }
        };
        stage.perform(demoScene(scene.id).reply.beats, frame);
        simulate(puppet, 3, frame, stage.performer);
        assert.deepEqual(stage.warnings, [], `${scene.id}: every motion of the payload is understood (all reach targets exist)`);
        assert.ok(metrics.frames > 60);
        assert.ok(metrics.maxStep <= MAX_STEP, `${scene.id}: largest joint step ${metrics.maxStep.toFixed(1)} deg/frame`);
        assert.ok(metrics.maxSlip < 1e-6, `${scene.id}: feet slipped ${metrics.maxSlip}`);
        assert.ok(metrics.maxFootTilt < 0.01, `${scene.id}: feet tilted ${metrics.maxFootTilt} deg`);
        assert.ok(metrics.intoBody.depth < 0.012, `${scene.id}: an arm is ${(metrics.intoBody.depth * 1000).toFixed(1)} per mille of body height into the body (${metrics.intoBody.pair})`);
        assert.ok(metrics.intoArm.depth < 0.03, `${scene.id}: the arms overlap by ${(metrics.intoArm.depth * 1000).toFixed(1)} per mille of body height (${metrics.intoArm.pair})`);
        assert.equal(puppet.busy, false, `${scene.id}: everything released`);
        const after = snapshotPose(puppet);
        for (let i = 0; i < after.length; i += 1) assert.ok(relaxed[i].angleTo(after[i]) * DEG < 0.5, `${scene.id}: ${rig.keys[i]} returned to rest`);
        t.diagnostic(`${scene.id}: ${metrics.frames} frames, largest step ${metrics.maxStep.toFixed(1)} deg/frame (${metrics.fastFrames} above 20), arm into body ${(metrics.intoBody.depth * 1000).toFixed(1)} per mille (${metrics.intoBody.pair}), arm on arm ${(metrics.intoArm.depth * 1000).toFixed(1)} per mille (${metrics.intoArm.pair})`);
      }
    });

    await t.test('touch the nose: the fingertip arrives at the nose on the face, in front of the skin, and holds', () => {
      settle(puppet);
      const stage = new TestStage(puppet, speak);
      const errors = []; let inspected = false;
      stage.perform(demoScene('nose').reply.beats, () => {
        const arm = puppet.arms.r;
        if (!(arm.status.active && arm.status.phase === 'hold')) return;
        errors.push(arm.status.error);
        if (inspected || arm.goal.holdUntil - puppet.now > 0.6) return;
        inspected = true;
        const nose = new THREE.Vector3(); const normal = new THREE.Vector3();
        body.resolveLandmark('nose', rig.wp[arm.arm], nose, normal);
        const tip = bonePosition(puppet, 'fingerEnd_r');
        // In world space: the end of the hand is at the nose, and on the viewer's side of the face, not inside the head.
        assert.ok(tip.distanceTo(nose) < 0.045, `fingertip ${tip.distanceTo(nose).toFixed(4)} from the nose`);
        assert.ok(tip.clone().sub(nose).dot(normal) > -0.004, 'the fingertip is not behind the surface of the face');
        const headJoint = bonePosition(puppet, 'head');
        assert.ok(tip.z > headJoint.z + 0.03, 'the hand is in front of the head');
      });
      assert.ok(inspected && errors.length > 20, 'the hold was inspected');
      // What the solver reports while it holds (reach table in the README: the office zombie's short upper arms fall 3-4 % short).
      const worst = Math.max(...errors);
      assert.ok(worst <= (character.id === 'office-zombie' ? 0.04 : 0.005), `worst miss during the hold ${worst.toFixed(4)}`);
      assert.ok(Math.max(...errors) - Math.min(...errors) < 0.003, 'the hand holds still');
      t.diagnostic(`nose: fingertip within ${(worst * 100).toFixed(2)} % of body height while held`);
    });

    await t.test('standing idle for 10 s: the skinned soles stay on the floor, the feet do not move', () => {
      settle(puppet);
      const feet = new Set(['foot_l', 'foot_r', 'toe_l', 'toe_r'].map((key) => rig.index[key]));
      const pick = [];
      for (let i = 0; i < body.vertices.length; i += 23) if (feet.has(body.dominant[i]) && body.vertices[i].y < body.floorY + 0.02) pick.push(i);
      assert.ok(pick.length > 100, `${pick.length} sole vertices sampled`);
      const mesh2 = skinnedMeshOf(model); const position = mesh2.geometry.attributes.position; const v = new THREE.Vector3();
      const ankles = { l: bonePosition(puppet, 'foot_l'), r: bonePosition(puppet, 'foot_r') };
      let lowest = Infinity; let highest = -Infinity; let moved = 0;
      // The app's idle layer (renderer/motion.js) at the full amplitude of the mocap idle: breathing and weight shift
      // as offsets on the joint channels, on top of the relaxed pose.
      const C = Object.fromEntries(CHANNELS.map((channel) => [channel.id, channel.index]));
      const { breathing, sway } = profile;
      for (let frame = 0; frame < 10 * FPS; frame += 1) {
        const time = frame / FPS;
        const breath = Math.sin(2 * Math.PI * breathing.hz * time); const shift = Math.sin(2 * Math.PI * sway.hz * time);
        puppet.idle.fill(0);
        puppet.idle[C['torso.bend']] = breathing.channels['torso.bend'] * breath;
        puppet.idle[C['head.nod']] = breathing.channels['head.nod'] * breath;
        puppet.idle[C['hips.y']] = (breathing.channels['hips.y'] / body.height) * breath;
        puppet.idle[C['hips.x']] = (sway.channels['hips.x'] / body.height) * shift;
        puppet.idle[C['hips.turn']] = sway.channels['hips.turn'] * shift;
        puppet.idle[C['hips.lean']] = sway.channels['hips.lean'] * shift;
        puppet.idle[C['torso.lean']] = sway.channels['torso.lean'] * shift;
        puppet.update(1 / FPS, puppet.now + 1 / FPS);
        for (const side of ['l', 'r']) moved = Math.max(moved, bonePosition(puppet, `foot_${side}`).distanceTo(ankles[side]), puppet.legs[side].slip);
        if (frame % 15 === 0) {
          model.updateMatrixWorld(true);
          let min = Infinity;
          for (const i of pick) { v.fromBufferAttribute(position, i); mesh2.applyBoneTransform(i, v); min = Math.min(min, v.y); }
          lowest = Math.min(lowest, min); highest = Math.max(highest, min);
        }
      }
      puppet.idle.fill(0);
      assert.ok(moved < 1e-6, `ankles moved ${moved}`);
      assert.ok(Math.abs(lowest - body.floorY) < 0.004 && Math.abs(highest - body.floorY) < 0.004, `soles between ${(lowest - body.floorY).toFixed(4)} and ${(highest - body.floorY).toFixed(4)} of the floor`);
    });
  });
}

test('the reference rig reads its own mocap keyframes back within the documented tolerance (the baseline the zombies are held to)', { skip: SKIP_MOCAP }, async () => {
  const reference = new Rig(await loadRig());
  const joints = new JointModel(reference, profile.shares);
  const target = new Rig(await loadRig());
  const targetJoints = new JointModel(target, profile.shares);
  const direction = (which, [from, to]) => new THREE.Vector3().subVectors(which.wp[which.index[to]], which.wp[which.index[from]]).normalize();
  for (const file of CLIPS) {
    const clip = await sampleClip(reference, path.join(ROOT, 'assets', 'mocap', file));
    const worst = Object.fromEntries(Object.keys(KEYFRAME_TOLERANCE.cornelius).map((group) => [group, 0]));
    for (const frame of clip.frames) {
      applyFrame(reference, frame);
      target.resetPose(); targetJoints.compose(joints.channelsFromLocals(frame.q)); target.updateWorld();
      for (const [name, pair] of Object.entries(SEGMENTS)) { const group = name.replace(/_[lr]$/, ''); worst[group] = Math.max(worst[group], direction(reference, pair).angleTo(direction(target, pair)) * DEG); }
    }
    for (const [group, limit] of Object.entries(KEYFRAME_TOLERANCE.cornelius)) assert.ok(worst[group] <= limit, `${file}: ${group} ${worst[group].toFixed(1)} deg (allowed ${limit})`);
  }
});
