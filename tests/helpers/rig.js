// Shared helpers for tests that exercise the real rig (assets/cornelius.fbx)
// through the same FBXLoader and puppet code the app uses.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { loadFbx } from '../../scripts/lib/load-fbx-node.js';
import { PuppetController } from '../../renderer/puppet/puppet.js';
import { BeatPerformer } from '../../core/performer.js';
import { normalizePerformance } from '../../core/protocol.js';
import { capsulePenetration } from '../../renderer/puppet/collision.js';
import { ARM_ON_ARM_SOFTNESS } from '../../renderer/puppet/arm.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
export const RIG_FILE = path.join(ROOT, 'assets', 'cornelius.fbx');
export const FPS = 30;

export async function loadRig() {
  return loadFbx(RIG_FILE);
}

export async function makePuppet() {
  const model = await loadRig();
  const puppet = new PuppetController(model);
  return { model, puppet };
}

/** Advance the puppet at a fixed frame rate; onFrame(now, frameIndex) after each update. */
export function simulate(puppet, seconds, onFrame = null, performer = null) {
  const frames = Math.round(seconds * FPS);
  for (let i = 0; i < frames; i += 1) {
    const now = puppet.now + 1 / FPS;
    performer?.update(now);
    puppet.update(1 / FPS, now);
    onFrame?.(now, i);
  }
}

/** Model-space position of a logical bone. */
export function bonePosition(puppet, key) {
  return puppet.rig.wp[puppet.rig.index[key]].clone();
}

/**
 * Deepest overlap (model units, > 0 = intersecting) between an arm's capsules
 * and everything it must stay clear of, measured independently of the solver.
 * The upper arm is not tested against the torso it is attached to.
 */
export function armPenetration(puppet, side, { ignore = [] } = {}) {
  const { body } = puppet;
  body.updateCapsules();
  const normal = new THREE.Vector3();
  let worst = { depth: -Infinity, pair: null };
  for (const part of ['upperarm', 'forearm', 'hand']) {
    const capsule = body.capsuleById[`${part}_${side}`];
    for (const other of body.capsules) {
      if (other.group === `arm_${side}`) continue;
      if (part === 'upperarm' && other.group === 'torso') continue;
      if (ignore.includes(other.id) || ignore.includes(`${capsule.id}~${other.id}`)) continue;
      const soft = other.group.startsWith('arm_') ? ARM_ON_ARM_SOFTNESS : 1;
      const depth = capsulePenetration(capsule.a, capsule.b, capsule.radius * soft, other.a, other.b, other.radius * soft, 0, normal, {});
      if (depth > worst.depth) worst = { depth, pair: `${capsule.id}~${other.id}` };
    }
  }
  return worst;
}

/** Largest change of any bone's local rotation between two pose snapshots, in degrees. */
export function maxRotationDelta(previous, current) {
  let worst = 0;
  for (let i = 0; i < current.length; i += 1) worst = Math.max(worst, previous[i].angleTo(current[i]) * (180 / Math.PI));
  return worst;
}

export function snapshotPose(puppet) {
  return puppet.rig.q.map((quat) => quat.clone());
}

/**
 * Schedules beats on a puppet the way the app does, but on the simulation
 * clock: speech is laid out from exact word timings supplied by `speak(text)`.
 */
export class TestStage {
  constructor(puppet, speak) {
    this.puppet = puppet;
    this.speak = speak;
    this.expressions = [];
    this.warnings = [];
    this.performer = new BeatPerformer({
      puppet,
      face: { setExpression: (name) => this.expressions.push({ at: puppet.now, name }), blink: () => {} },
      onWarning: (message) => this.warnings.push(message),
    });
    this.beat = 0;
    this.words = [];          // { text, time } absolute puppet-clock times of spoken words
  }

  /** Perform a payload beat by beat; returns the puppet time when it is all over. */
  perform(payload, onFrame = null) {
    for (const beat of normalizePerformance(payload)) {
      this.warnings.push(...beat.warnings);
      const id = this.beat; this.beat += 1;
      const start = this.puppet.now;
      this.performer.begin(beat, id, start);
      let duration = beat.wait || 0;
      if (beat.say) {
        const speech = this.speak(beat.say);
        const timings = speech.words.map((word) => ({ time: word.start, endTime: word.end }));
        this.performer.speech(id, { start: 0, end: beat.say.length }, timings, start);
        for (const word of speech.words) this.words.push({ text: word.word, time: start + word.start, endTime: start + word.end });
        duration = speech.duration + (beat.wait || 0);
      } else if (!duration) {
        duration = 1.5;
      }
      simulate(this.puppet, duration, onFrame, this.performer);
      this.performer.end(id, this.puppet.now);
    }
    return this.puppet.now;
  }
}

/** CPU skinning of the character mesh for the bones' current pose (model space). */
export function skinVertices(model, filter = null) {
  let mesh = null;
  model.traverse((node) => { if (node.isSkinnedMesh && !mesh) mesh = node; });
  model.updateMatrixWorld(true);
  mesh.skeleton.update();
  const inverseRoot = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const position = mesh.geometry.attributes.position;
  const out = [];
  const v = new THREE.Vector3();
  for (let i = 0; i < position.count; i += 1) {
    if (filter && !filter(i, mesh)) continue;
    v.fromBufferAttribute(position, i);
    mesh.applyBoneTransform(i, v);
    v.applyMatrix4(mesh.matrixWorld).applyMatrix4(inverseRoot);
    out.push(v.clone());
  }
  return out;
}

/** Predicate for skinVertices: vertices whose strongest weight is on one of `boneNames`. */
export function dominatedBy(boneNames) {
  const wanted = new Set(boneNames);
  return (i, mesh) => {
    const { skinIndex, skinWeight } = mesh.geometry.attributes;
    let best = 0; let weight = -1;
    for (let k = 0; k < 4; k += 1) { const w = skinWeight.getComponent(i, k); if (w > weight) { weight = w; best = skinIndex.getComponent(i, k); } }
    return wanted.has(mesh.skeleton.bones[best].name);
  };
}

export { THREE };
