// Rig contract for the Cornelius puppet.
//
// Everything here is derived from the loaded FBX skeleton at start-up: bone
// rest transforms, limb lengths, which side a limb is on and the character's
// axes. Nothing about Mixamo local-axis conventions is hard-coded; the only
// fixed inputs are the bone names (taken verbatim from cornelius.fbx as
// three.js exposes them, i.e. "mixamorig:Hips" -> "mixamorigHips").
import * as THREE from 'three';

/** Logical joint key -> exact bone name in assets/cornelius.fbx. */
export const BONE_NAMES = Object.freeze({
  hips: 'mixamorigHips',
  spine: 'mixamorigSpine',
  spine1: 'mixamorigSpine1',
  spine2: 'mixamorigSpine2',
  neck: 'mixamorigNeck',
  head: 'mixamorigHead',
  headEnd: 'mixamorigHeadTop_End',
  clavicle_l: 'mixamorigLeftShoulder',
  arm_l: 'mixamorigLeftArm',
  forearm_l: 'mixamorigLeftForeArm',
  hand_l: 'mixamorigLeftHand',
  finger1_l: 'mixamorigLeftHandIndex1',
  finger2_l: 'mixamorigLeftHandIndex2',
  finger3_l: 'mixamorigLeftHandIndex3',
  fingerEnd_l: 'mixamorigLeftHandIndex4',
  clavicle_r: 'mixamorigRightShoulder',
  arm_r: 'mixamorigRightArm',
  forearm_r: 'mixamorigRightForeArm',
  hand_r: 'mixamorigRightHand',
  finger1_r: 'mixamorigRightHandIndex1',
  finger2_r: 'mixamorigRightHandIndex2',
  finger3_r: 'mixamorigRightHandIndex3',
  fingerEnd_r: 'mixamorigRightHandIndex4',
  upleg_l: 'mixamorigLeftUpLeg',
  leg_l: 'mixamorigLeftLeg',
  foot_l: 'mixamorigLeftFoot',
  toe_l: 'mixamorigLeftToeBase',
  toeEnd_l: 'mixamorigLeftToe_End',
  upleg_r: 'mixamorigRightUpLeg',
  leg_r: 'mixamorigRightLeg',
  foot_r: 'mixamorigRightFoot',
  toe_r: 'mixamorigRightToeBase',
  toeEnd_r: 'mixamorigRightToe_End',
});

/** Expected parent of every bone (logical keys). Used to verify the hierarchy. */
export const BONE_PARENTS = Object.freeze({
  spine: 'hips', spine1: 'spine', spine2: 'spine1', neck: 'spine2', head: 'neck', headEnd: 'head',
  clavicle_l: 'spine2', arm_l: 'clavicle_l', forearm_l: 'arm_l', hand_l: 'forearm_l',
  finger1_l: 'hand_l', finger2_l: 'finger1_l', finger3_l: 'finger2_l', fingerEnd_l: 'finger3_l',
  clavicle_r: 'spine2', arm_r: 'clavicle_r', forearm_r: 'arm_r', hand_r: 'forearm_r',
  finger1_r: 'hand_r', finger2_r: 'finger1_r', finger3_r: 'finger2_r', fingerEnd_r: 'finger3_r',
  upleg_l: 'hips', leg_l: 'upleg_l', foot_l: 'leg_l', toe_l: 'foot_l', toeEnd_l: 'toe_l',
  upleg_r: 'hips', leg_r: 'upleg_r', foot_r: 'leg_r', toe_r: 'foot_r', toeEnd_r: 'toe_r',
});

const _m = new THREE.Matrix4();
const _s = new THREE.Vector3();
const _q = new THREE.Quaternion();

/**
 * Flat, allocation-free view of the skeleton used by the puppet solver.
 * All "world" quantities are in model space (the FBX root group's space), so
 * they are unaffected by where AvatarView places or scales the model.
 */
export class Rig {
  constructor(root) {
    const found = new Map();
    root.traverse((node) => { if (node.isBone) found.set(node.name, node); });
    const missing = Object.entries(BONE_NAMES).filter(([, name]) => !found.has(name)).map(([, name]) => name);
    if (missing.length) throw new Error(`Rig is missing expected bones: ${missing.join(', ')}`);

    this.root = root;
    this.keys = Object.keys(BONE_NAMES);
    // Hierarchy order: a parent always precedes its children.
    this.keys.sort((a, b) => depth(found.get(BONE_NAMES[a])) - depth(found.get(BONE_NAMES[b])));
    this.index = Object.fromEntries(this.keys.map((key, i) => [key, i]));
    this.count = this.keys.length;
    this.bones = this.keys.map((key) => found.get(BONE_NAMES[key]));
    this.parent = new Int16Array(this.count).fill(-1);

    for (let i = 0; i < this.count; i += 1) {
      const key = this.keys[i];
      const expected = BONE_PARENTS[key];
      const actual = this.bones[i].parent;
      if (expected) {
        if (actual?.name !== BONE_NAMES[expected]) {
          throw new Error(`Rig hierarchy mismatch: ${BONE_NAMES[key]} should be parented to ${BONE_NAMES[expected]} but is under ${actual?.name || 'nothing'}.`);
        }
        this.parent[i] = this.index[expected];
      }
      if (Math.abs(this.bones[i].scale.x - 1) > 1e-4 || Math.abs(this.bones[i].scale.y - 1) > 1e-4 || Math.abs(this.bones[i].scale.z - 1) > 1e-4) {
        throw new Error(`Rig bone ${BONE_NAMES[key]} has a non-unit scale; the puppet solver expects unscaled bones.`);
      }
    }

    // Transform of the hips' parent relative to the root (identity for this
    // asset, but derived rather than assumed).
    root.updateMatrixWorld(true);
    const hipsParent = this.bones[this.index.hips].parent;
    _m.copy(root.matrixWorld).invert().multiply(hipsParent.matrixWorld);
    this.basePos = new THREE.Vector3();
    this.baseQuat = new THREE.Quaternion();
    _m.decompose(this.basePos, this.baseQuat, _s);
    this.baseScale = _s.x;

    this.restPos = this.bones.map((bone) => bone.position.clone());
    this.restQuat = this.bones.map((bone) => bone.quaternion.clone());
    this.q = this.restQuat.map((quat) => quat.clone());
    this.hipsPos = this.restPos[this.index.hips].clone();
    this.wq = this.restQuat.map(() => new THREE.Quaternion());
    this.wp = this.restPos.map(() => new THREE.Vector3());
    this.updateWorld();
    this.restWorldQuat = this.wq.map((quat) => quat.clone());
    this.restWorldPos = this.wp.map((pos) => pos.clone());
    this.parentRestWorldQuat = this.keys.map((_, i) => (this.parent[i] >= 0 ? this.restWorldQuat[this.parent[i]].clone() : this.baseQuat.clone()));
    this.parentRestWorldQuatInv = this.parentRestWorldQuat.map((quat) => quat.clone().invert());

    this.side = { l: 1, r: -1 };
    for (const side of ['l', 'r']) {
      const x = this.restWorldPos[this.index[`arm_${side}`]].x;
      if (Math.sign(x) !== this.side[side]) throw new Error('Rig left/right bones are not on the expected sides of the character (+X must be the character\'s left).');
    }
    const toe = this.restWorldPos[this.index.toeEnd_l].z + this.restWorldPos[this.index.toeEnd_r].z;
    const ankle = this.restWorldPos[this.index.foot_l].z + this.restWorldPos[this.index.foot_r].z;
    if (!(toe > ankle)) throw new Error('Rig is not facing +Z (toes must point toward +Z).');

    this.lengths = {};
    for (const side of ['l', 'r']) {
      this.lengths[`upperArm_${side}`] = this.restDistance(`arm_${side}`, `forearm_${side}`);
      this.lengths[`foreArm_${side}`] = this.restDistance(`forearm_${side}`, `hand_${side}`);
      this.lengths[`hand_${side}`] = this.restDistance(`hand_${side}`, `fingerEnd_${side}`);
      this.lengths[`thigh_${side}`] = this.restDistance(`upleg_${side}`, `leg_${side}`);
      this.lengths[`shin_${side}`] = this.restDistance(`leg_${side}`, `foot_${side}`);
    }
  }

  restDistance(a, b) {
    return this.restWorldPos[this.index[a]].distanceTo(this.restWorldPos[this.index[b]]);
  }

  /** Reset the working pose to the bind/rest pose. */
  resetPose() {
    for (let i = 0; i < this.count; i += 1) this.q[i].copy(this.restQuat[i]);
    this.hipsPos.copy(this.restPos[this.index.hips]);
  }

  /** Forward kinematics for the working pose, from bone index `start` on. */
  updateWorld(start = 0) {
    for (let i = start; i < this.count; i += 1) {
      const parent = this.parent[i];
      if (parent < 0) {
        this.wq[i].copy(this.baseQuat).multiply(this.q[i]);
        this.wp[i].copy(this.hipsPos).multiplyScalar(this.baseScale).applyQuaternion(this.baseQuat).add(this.basePos);
      } else {
        this.wq[i].copy(this.wq[parent]).multiply(this.q[i]);
        this.wp[i].copy(this.restPos[i]).applyQuaternion(this.wq[parent]).add(this.wp[parent]);
      }
    }
  }

  /** Set bone `i` from a desired model-space orientation (parent world must be current). */
  setWorldQuat(i, worldQuat) {
    const parent = this.parent[i];
    const parentWorld = parent < 0 ? this.baseQuat : this.wq[parent];
    this.q[i].copy(parentWorld).invert().multiply(worldQuat);
    this.wq[i].copy(worldQuat);
  }

  /** Write the working pose to the three.js bones. */
  apply() {
    for (let i = 0; i < this.count; i += 1) this.bones[i].quaternion.copy(this.q[i]);
    this.bones[this.index.hips].position.copy(this.hipsPos);
    for (let i = 1; i < this.count; i += 1) this.bones[i].position.copy(this.restPos[i]);
  }

  /** Model-space position of a point given in a bone's local frame. */
  localToWorld(i, local, out = new THREE.Vector3()) {
    return out.copy(local).applyQuaternion(this.wq[i]).add(this.wp[i]);
  }

  worldToLocal(i, world, out = new THREE.Vector3()) {
    return out.copy(world).sub(this.wp[i]).applyQuaternion(_q.copy(this.wq[i]).invert());
  }
}

function depth(node) {
  let value = 0;
  for (let parent = node.parent; parent; parent = parent.parent) value += 1;
  return value;
}
