// Brings a freshly loaded character into the conventions of the reference rig
// (assets/cornelius.fbx), so the puppet solver, the collision body, the desktop
// stage and the camera can treat every character alike:
//
//   bones      the names and parent/child links of renderer/puppet/rig.js (BONE_NAMES / BONE_PARENTS)
//   hierarchy  hips directly under the model root; no armature node in between
//   scale      unscaled bones, a body about 1 unit tall, soles at y = -0.5, facing +Z, +X his left
//   mesh       bind matrix = identity (vertices are stored in model space)
//
// The reference asset itself is never touched. For any other character this
// module measures what the file contains and bakes the difference into the
// loaded three.js objects - the file on disk stays byte-identical:
//
//   * an armature / mesh node that carries a rotation, a scale or an offset (Blender's
//     "-90 degrees about X, scale 100") is folded into the bone offsets, the inverse bind
//     matrices and the vertex positions;
//   * a body that is not 1 unit tall, or does not stand on y = -0.5, is scaled and shifted;
//   * a hand without finger bones gets the reference finger chain as unskinned ("virtual")
//     bones laid along the hand's mesh, so reach targets, palm contacts and hand capsules
//     work; with nothing skinned to them, finger curl simply does not show.
//
// What is never changed: bone names and rest rotations, skin indices and
// weights, UVs, the index buffer, materials and textures. tests/characters.test.js
// holds it to that, and to the skinned result being the same body, only placed
// and sized like the reference.
//
// Runs once per character load (not per frame); synchronous, no I/O.
import * as THREE from 'three';
import { BONE_NAMES, BONE_PARENTS } from '../puppet/rig.js';

/** What "like the reference" means, in model units. */
export const REFERENCE_CONVENTION = Object.freeze({ height: 1, floorY: -0.5, tolerance: 0.01 });

/** Bones a character may lack; they are synthesised (see above). Everything else in BONE_NAMES is required. */
const FINGER_KEYS = Object.freeze(['finger1', 'finger2', 'finger3', 'fingerEnd']);
/**
 * Where the joints of a synthesised finger chain lie between the wrist (0) and the tip of the
 * hand's mesh (1): the mean of the reference rig's two hands.
 */
const VIRTUAL_FINGER_FRACTIONS = Object.freeze([0.42, 0.61, 0.85, 1]);
const SIDES = Object.freeze([['l', 'Left'], ['r', 'Right']]);
const RAD = 180 / Math.PI;
/**
 * A node transform this close to identity is left alone (exporters write rotations like 2.5e-6 degrees).
 * In a 1-unit body that is a displacement below a millionth of its height.
 */
const IDENTITY_TOLERANCE = 1e-6;

/** How far from 1 the scale of a bone of the reference rig is at most (tests/rig-contract.test.js holds it to this). */
const SCALE_NOISE = 1e-6;

const isOptional = (key) => FINGER_KEYS.includes(key.split('_')[0]);
const near = (a, b, tolerance) => Math.abs(a - b) <= tolerance;
const isUnitScale = (bone) => Math.hypot(bone.scale.x - 1, bone.scale.y - 1, bone.scale.z - 1) < SCALE_NOISE;

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

function maxDeviationFromIdentity(matrix) {
  const e = matrix.elements;
  let worst = 0;
  for (let i = 0; i < 16; i += 1) worst = Math.max(worst, Math.abs(e[i] - (i % 5 === 0 ? 1 : 0)));
  return worst;
}

/** Index of the skeleton bone with the largest weight on each vertex. */
function dominantBones(mesh) {
  const { skinIndex, skinWeight } = mesh.geometry.attributes;
  const dominant = new Int32Array(skinIndex.count);
  const indices = skinIndex.array; const weights = skinWeight.array;
  for (let i = 0; i < dominant.length; i += 1) {
    let best = 0; let weight = -1;
    for (let k = 0; k < 4; k += 1) { const w = weights[i * 4 + k]; if (w > weight) { weight = w; best = indices[i * 4 + k]; } }
    dominant[i] = best;
  }
  return dominant;
}

/**
 * The mesh's vertices where the skeleton's current pose puts them, in the root's space.
 * `visit(x, y, z, vertexIndex)` is called for every `step`-th vertex. Typed-array maths: the
 * meshes this runs on have several hundred thousand vertices.
 */
function forEachSkinnedVertex(mesh, rootInverse, visit, step = 1) {
  const { position, skinIndex, skinWeight } = mesh.geometry.attributes;
  const { bones, boneInverses } = mesh.skeleton;
  const scratch = new THREE.Matrix4();
  // Per bone: root^-1 * boneWorld * boneInverse * bindMatrix, the whole way from a stored vertex to the root's space.
  const palette = new Float64Array(bones.length * 12);
  for (let j = 0; j < bones.length; j += 1) {
    scratch.copy(rootInverse).multiply(bones[j].matrixWorld).multiply(boneInverses[j]).multiply(mesh.bindMatrix);
    const e = scratch.elements;
    palette.set([e[0], e[4], e[8], e[12], e[1], e[5], e[9], e[13], e[2], e[6], e[10], e[14]], j * 12);
  }
  const p = position.array; const stride = position.itemSize;
  const indices = skinIndex.array; const weights = skinWeight.array;
  for (let i = 0; i < position.count; i += step) {
    const x = p[i * stride]; const y = p[i * stride + 1]; const z = p[i * stride + 2];
    let ox = 0; let oy = 0; let oz = 0; let total = 0;
    for (let k = 0; k < 4; k += 1) {
      const w = weights[i * 4 + k];
      if (w === 0) continue;
      const m = indices[i * 4 + k] * 12;
      ox += w * (palette[m] * x + palette[m + 1] * y + palette[m + 2] * z + palette[m + 3]);
      oy += w * (palette[m + 4] * x + palette[m + 5] * y + palette[m + 6] * z + palette[m + 7]);
      oz += w * (palette[m + 8] * x + palette[m + 9] * y + palette[m + 10] * z + palette[m + 11]);
      total += w;
    }
    if (total > 0 && total !== 1) { ox /= total; oy /= total; oz /= total; }
    visit(ox, oy, oz, i);
  }
}

function collect(root) {
  const bones = new Map(); const meshes = [];
  root.traverse((node) => { if (node.isBone) bones.set(node.name, node); if (node.isSkinnedMesh) meshes.push(node); });
  return { bones, meshes };
}

/**
 * Measures a loaded character against the reference contract. Changes nothing.
 * @param root  the Group FBXLoader returned, not yet placed in a scene (its world matrix must be identity)
 * @param options.step  measure the body's size on every `step`-th vertex (1 = all of them, the default)
 * @returns report (plain data) - see the fields below; `problems` lists what conformToReference() cannot fix
 */
export function inspectCharacter(root, { step = 1 } = {}) {
  root.updateMatrixWorld(true);
  if (maxDeviationFromIdentity(root.matrixWorld) > 1e-9) throw new Error('A character must be inspected before it is placed in the scene (its root is not at the origin).');
  const rootInverse = new THREE.Matrix4();          // identity, see above
  const { bones, meshes } = collect(root);
  const problems = [];
  if (meshes.length !== 1) problems.push(`expected exactly one skinned mesh, found ${meshes.length}`);
  const mesh = meshes[0] || null;

  const required = Object.entries(BONE_NAMES).filter(([key]) => !isOptional(key));
  const missing = required.filter(([, name]) => !bones.has(name)).map(([, name]) => name);
  if (missing.length) problems.push(`missing bones: ${missing.join(', ')}`);
  const known = new Set(Object.values(BONE_NAMES));
  const extraBones = [...bones.keys()].filter((name) => !known.has(name));
  for (const [key, parentKey] of Object.entries(BONE_PARENTS)) {
    const bone = bones.get(BONE_NAMES[key]);
    if (bone && bone.parent?.name !== BONE_NAMES[parentKey]) problems.push(`${BONE_NAMES[key]} hangs under ${bone.parent?.name || 'nothing'}, not ${BONE_NAMES[parentKey]}`);
  }
  const scaled = [...bones.values()].filter((bone) => !near(bone.scale.x, 1, 1e-4) || !near(bone.scale.y, 1, 1e-4) || !near(bone.scale.z, 1, 1e-4)).map((bone) => bone.name);
  if (scaled.length) problems.push(`bones with a scale of their own: ${scaled.join(', ')}`);
  // Scales like 1.0000069 are what an exporter's single-precision arithmetic leaves behind, not a rig that scales its
  // bones. The reference rig's own are within SCALE_NOISE of 1; anything between that and "scaled" is rounding to remove.
  const scaleNoise = [...bones.values()].filter((bone) => !scaled.includes(bone.name) && !isUnitScale(bone)).length;

  // Finger chains: whole, absent (to be synthesised) or broken.
  const fingers = {};
  for (const [side] of SIDES) {
    const present = FINGER_KEYS.filter((key) => bones.has(BONE_NAMES[`${key}_${side}`]));
    fingers[side] = present.length === FINGER_KEYS.length ? 'bones' : present.length === 0 ? 'absent' : 'partial';
    if (fingers[side] === 'partial') problems.push(`the ${side === 'l' ? 'left' : 'right'} finger chain is incomplete (${present.length} of ${FINGER_KEYS.length} bones)`);
  }

  const report = {
    unitScaleFactor: root.userData?.unitScaleFactor ?? null,
    bones: { inAsset: bones.size, contract: Object.keys(BONE_NAMES).length, missing, extra: extraBones, scaleNoise },
    fingers,
    problems,
  };
  const hips = bones.get(BONE_NAMES.hips);
  if (!mesh || !hips) return report;

  // The node the hips hang under (the root for the reference; an armature node for Blender exports).
  const parentPos = new THREE.Vector3(); const parentQuat = new THREE.Quaternion(); const parentScale = new THREE.Vector3();
  hips.parent.matrixWorld.decompose(parentPos, parentQuat, parentScale);
  const uniform = near(parentScale.x, parentScale.y, 1e-4 * Math.abs(parentScale.x)) && near(parentScale.x, parentScale.z, 1e-4 * Math.abs(parentScale.x)) && parentScale.x > 0;
  if (!uniform) problems.push('the armature node is scaled non-uniformly (or mirrored)');
  report.armature = {
    node: hips.parent === root ? null : hips.parent.name || hips.parent.type,
    scale: parentScale.x,
    rotationDeg: Number((2 * Math.acos(Math.min(1, Math.abs(parentQuat.w))) * RAD).toFixed(4)),
    offset: parentPos.toArray(),
    identity: hips.parent === root || maxDeviationFromIdentity(hips.parent.matrixWorld) < IDENTITY_TOLERANCE,
  };

  // Is the pose the bones are in the pose the mesh was bound in? (The collision body is fitted to the bind pose.)
  let restBind = 0;
  const scratch = new THREE.Matrix4();
  mesh.skeleton.bones.forEach((bone, j) => { restBind = Math.max(restBind, maxDeviationFromIdentity(scratch.multiplyMatrices(bone.matrixWorld, mesh.skeleton.boneInverses[j]))); });
  report.restBindDeviation = restBind;
  if (restBind > 1e-3) problems.push(`the rest pose differs from the bind pose (by ${restBind.toExponential(1)})`);

  // Size and floor of the body as the skeleton shows it.
  const min = [Infinity, Infinity, Infinity]; const max = [-Infinity, -Infinity, -Infinity];
  forEachSkinnedVertex(mesh, rootInverse, (x, y, z) => {
    if (x < min[0]) min[0] = x; if (x > max[0]) max[0] = x;
    if (y < min[1]) min[1] = y; if (y > max[1]) max[1] = y;
    if (z < min[2]) min[2] = z; if (z > max[2]) max[2] = z;
  }, step);
  report.body = { min, max, height: max[1] - min[1], floorY: min[1], everyNthVertex: step };

  const geometry = mesh.geometry;
  const weighted = new Set();
  const { skinIndex, skinWeight } = geometry.attributes;
  for (let i = 0; i < skinWeight.array.length; i += 1) if (skinWeight.array[i] > 0) weighted.add(skinIndex.array[i]);
  const unweighted = mesh.skeleton.bones.filter((_, j) => !weighted.has(j)).map((bone) => bone.name);
  const materials = [].concat(mesh.material);
  report.mesh = {
    name: mesh.name,
    vertices: geometry.attributes.position.count,
    triangles: (geometry.index ? geometry.index.count : geometry.attributes.position.count) / 3,
    indexed: Boolean(geometry.index),
    attributes: Object.keys(geometry.attributes),
    skinBones: mesh.skeleton.bones.length,
    bonesWithoutWeights: unweighted,
    bindIdentity: maxDeviationFromIdentity(mesh.bindMatrix) < IDENTITY_TOLERANCE && maxDeviationFromIdentity(mesh.matrixWorld) < IDENTITY_TOLERANCE,
    materials: materials.map((material) => ({ type: material.type, name: material.name || '', hasMap: Boolean(material.map), transparent: Boolean(material.transparent) })),
  };
  // A finger chain that is in the skeleton but moves no skin is as good as none for what is seen.
  for (const [side] of SIDES) {
    if (fingers[side] !== 'bones') continue;
    const names = ['finger1', 'finger2', 'finger3'].map((key) => BONE_NAMES[`${key}_${side}`]);
    if (names.every((name) => unweighted.includes(name) || !mesh.skeleton.bones.some((bone) => bone.name === name))) fingers[side] = 'unskinned';
  }

  // Which pose the file rests in: how far the arms hang below the horizontal.
  const world = (key) => bones.get(BONE_NAMES[key])?.getWorldPosition(new THREE.Vector3());
  const droop = SIDES.map(([side]) => {
    const shoulder = world(`arm_${side}`); const wrist = world(`hand_${side}`);
    return shoulder && wrist ? Math.asin(Math.min(1, Math.max(-1, -(wrist.y - shoulder.y) / wrist.distanceTo(shoulder)))) * RAD : NaN;
  });
  const meanDroop = (droop[0] + droop[1]) / 2;
  report.restPose = { armsBelowHorizontalDeg: droop.map((value) => Number(value.toFixed(1))), kind: !Number.isFinite(meanDroop) ? 'unknown' : meanDroop < 15 ? 'T-pose' : meanDroop < 75 ? 'A-pose' : 'arms down' };

  const { height, floorY, tolerance } = REFERENCE_CONVENTION;
  report.conventional = {
    hipsUnderRoot: hips.parent === root,
    armature: report.armature.identity,
    meshBind: report.mesh.bindIdentity,
    height: near(report.body.height, height, tolerance * height),
    floor: near(report.body.floorY, floorY, tolerance * height),
    fingers: fingers.l !== 'absent' && fingers.r !== 'absent',
  };
  return report;
}

/** Lays an unskinned finger chain along the hand's mesh. Returns the names of the bones it added. */
function addVirtualFingers(root, mesh, bones, side, dominant) {
  const hand = bones.get(BONE_NAMES[`hand_${side}`]); const forearm = bones.get(BONE_NAMES[`forearm_${side}`]);
  const wrist = hand.getWorldPosition(new THREE.Vector3());
  const along = wrist.clone().sub(forearm.getWorldPosition(new THREE.Vector3())).normalize();
  const handIndex = mesh.skeleton.bones.indexOf(hand);
  const { position } = mesh.geometry.attributes;
  // (After baking, stored vertices are model-space rest positions.)
  const points = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < position.count; i += 1) if (dominant[i] === handIndex) points.push(v.fromBufferAttribute(position, i).sub(wrist).clone());
  if (points.length < 8) throw new Error(`Cannot lay out the ${side === 'l' ? 'left' : 'right'} hand: only ${points.length} vertices are skinned to ${hand.name}.`);
  // The far end of the hand's skin, first along the forearm, then along the hand itself.
  const reach = percentile(points.map((point) => point.dot(along)), 0.98);
  const direction = new THREE.Vector3();
  let far = 0;
  for (const point of points) if (point.dot(along) > 0.7 * reach) { direction.add(point); far += 1; }
  if (far < 4 || direction.lengthSq() < 1e-12) direction.copy(along); else direction.normalize();
  const length = Math.max(percentile(points.map((point) => point.dot(direction)), 0.98), 1e-4);

  const toLocal = hand.getWorldQuaternion(new THREE.Quaternion()).invert();
  const local = direction.clone().applyQuaternion(toLocal);       // every virtual bone keeps the hand's orientation
  const added = [];
  let parent = hand; let previous = 0;
  FINGER_KEYS.forEach((key, index) => {
    const bone = new THREE.Bone();
    bone.name = BONE_NAMES[`${key}_${side}`];
    bone.userData.virtual = true;
    bone.position.copy(local).multiplyScalar((VIRTUAL_FINGER_FRACTIONS[index] - previous) * length);
    previous = VIRTUAL_FINGER_FRACTIONS[index];
    parent.add(bone);
    parent = bone;
    added.push(bone.name);
  });
  root.updateMatrixWorld(true);
  return added;
}

/**
 * Conforms a loaded character to the reference rig's conventions, in place.
 * @param root  the Group FBXLoader returned, not yet placed in a scene
 * @returns { before, after, changes: { reparentedHips, baked: null | { scale, shiftY, armatureScale, armatureRotationDeg }, virtualBones: string[],
 *            unitScales: number of bones whose scale was rounded from 1 +/- noise to exactly 1 } }
 * @throws if the character has problems this cannot fix (bones missing, re-parented or scaled, several meshes, ...)
 */
export function conformToReference(root) {
  const before = inspectCharacter(root);
  if (before.problems.length) throw new Error(`This character does not fit the rig contract: ${before.problems.join('; ')}.`);
  const { bones, meshes } = collect(root);
  const mesh = meshes[0];
  const hips = bones.get(BONE_NAMES.hips);
  const changes = { reparentedHips: false, baked: null, virtualBones: [], unitScales: 0 };
  const { height, floorY } = REFERENCE_CONVENTION;
  const fits = before.conventional;
  // Bone scales that are 1 but for an exporter's rounding (see inspectCharacter) become exactly 1.
  for (const bone of bones.values()) {
    if (isUnitScale(bone)) continue;
    bone.scale.set(1, 1, 1);
    changes.unitScales += 1;
  }
  if (changes.unitScales) root.updateMatrixWorld(true);

  if (!fits.armature || !fits.meshBind || !fits.height || !fits.floor) {
    // ---- bake: armature transform, size and floor level go into bones, inverse binds and vertices ----
    const scale = fits.height ? 1 : height / before.body.height;
    const shiftY = fits.height && fits.floor ? 0 : floorY - scale * before.body.floorY;
    const k = before.armature.scale * scale;                       // what a bone's offset from its parent grows by
    const N = new THREE.Matrix4().makeScale(scale, scale, scale).setPosition(0, shiftY, 0);
    const NInverse = N.clone().invert();

    // A few vertices, where they are now and so where they have to be afterwards: the bake checks itself.
    const step = Math.max(1, Math.floor(mesh.geometry.attributes.position.count / 400));
    const expected = [];
    forEachSkinnedVertex(mesh, new THREE.Matrix4(), (x, y, z) => { expected.push(scale * x, scale * y + shiftY, scale * z); }, step);

    const hipsPos = new THREE.Vector3(); const hipsQuat = new THREE.Quaternion(); const ignored = new THREE.Vector3();
    hips.matrixWorld.decompose(hipsPos, hipsQuat, ignored);
    const armature = hips.parent;
    root.add(hips);
    hips.position.copy(hipsPos).applyMatrix4(N);
    hips.quaternion.copy(hipsQuat);
    hips.scale.set(1, 1, 1);
    for (const bone of bones.values()) if (bone !== hips) bone.position.multiplyScalar(k);
    for (let node = armature; node && node !== root && node.children.length === 0; ) { const parent = node.parent; parent.remove(node); node = parent; }

    const S = new THREE.Matrix4().makeScale(k, k, k);
    for (const inverse of mesh.skeleton.boneInverses) inverse.premultiply(S).multiply(NInverse);
    mesh.geometry.applyMatrix4(new THREE.Matrix4().multiplyMatrices(N, mesh.bindMatrix));
    if (mesh.parent !== root) root.add(mesh);
    mesh.position.set(0, 0, 0); mesh.quaternion.identity(); mesh.scale.set(1, 1, 1);
    mesh.bindMatrix.identity(); mesh.bindMatrixInverse.identity();
    root.updateMatrixWorld(true);

    let worst = 0; let n = 0;
    forEachSkinnedVertex(mesh, new THREE.Matrix4(), (x, y, z) => {
      worst = Math.max(worst, Math.abs(x - expected[n]), Math.abs(y - expected[n + 1]), Math.abs(z - expected[n + 2]));
      n += 3;
    }, step);
    if (!(worst < 1e-4 * height)) throw new Error(`Baking the character's transform moved its skin (by ${worst.toExponential(2)} model units).`);
    changes.baked = { scale, shiftY, armatureScale: before.armature.scale, armatureRotationDeg: before.armature.rotationDeg, selfCheckError: worst };
    changes.reparentedHips = armature !== root;
  } else if (!fits.hipsUnderRoot) {
    // An armature node that does nothing: take it out, nothing moves.
    const armature = hips.parent;
    root.add(hips);
    for (let node = armature; node && node !== root && node.children.length === 0; ) { const parent = node.parent; parent.remove(node); node = parent; }
    root.updateMatrixWorld(true);
    changes.reparentedHips = true;
  }

  const absent = SIDES.filter(([side]) => before.fingers[side] === 'absent');
  if (absent.length) {
    const dominant = dominantBones(mesh);
    for (const [side] of absent) changes.virtualBones.push(...addVirtualFingers(root, mesh, bones, side, dominant));
  }

  // (The bake has checked itself vertex by vertex above; a sample is enough to see that the result is where it should be.)
  const after = inspectCharacter(root, { step: Math.max(1, Math.floor(mesh.geometry.attributes.position.count / 50000)) });
  for (const [side] of absent) after.fingers[side] = 'virtual';
  if (after.problems.length || Object.values(after.conventional).includes(false)) {
    throw new Error(`Conforming the character did not bring it to the reference conventions: ${[...after.problems, ...Object.entries(after.conventional).filter(([, ok]) => !ok).map(([what]) => what)].join('; ')}.`);
  }
  return { before, after, changes };
}
