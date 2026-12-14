// PoseTrack: a baked performance. One entry per frame at a fixed rate:
// every bone's rotation, the hips position, and the face state. Typed arrays,
// so a minute at 30 fps is about 1 MB and two bakes can be compared bit for bit.
//
//   bones   Float32Array(frames * boneCount * 4)   x y z w per bone
//   hips    Float32Array(frames * 3)               hips bone local position
//   blink   Float32Array(frames)                   0..1 eyelid closure
//   gaze    Float32Array(frames * 2)               gazeX, gazeY as the face takes them
//   viseme  Uint8Array(frames)                     index into VISEMES
//   expression Uint8Array(frames)                  index into EXPRESSIONS
//   speaking   Uint8Array(frames)                  1 while a clip sounds
//   carry   Int16Array(frames)                     0, or (index + 1) * 2 + (right hand ? 1 : 0) into `carried` while a prop is in a hand
//   root    Float32Array(frames * 4)               where the body is: x, y (above the floor), z (units), yaw (radians)
//
// Frame k is the pose at time k / fps (frame 0 is time 0).
import * as THREE from 'three';
import { EXPRESSIONS } from '../core/puppet-spec.js';

export const VISEMES = Object.freeze(['X', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);
export const POSE_TRACK_VERSION = 1;

export class PoseTrack {
  /**
   * @param options { fps, boneKeys, capacity }  capacity: frames to allocate up front (grows if exceeded)
   */
  constructor({ fps = 30, boneKeys, capacity = 256 } = {}) {
    if (!Array.isArray(boneKeys) || !boneKeys.length) throw new Error('PoseTrack needs the rig bone keys');
    this.version = POSE_TRACK_VERSION;
    this.fps = fps;
    this.boneKeys = [...boneKeys];
    this.boneCount = boneKeys.length;
    this.frames = 0;
    this.capacity = 0;
    this.seed = null;
    this.beats = [];          // [{ id, start, end }] seconds
    this.speech = [];         // [{ start, duration, text, audioUrl, beatId }]
    this.warnings = [];
    this.carried = [];        // prop ids that were in a hand at some time
    this.drops = [];          // [{ time, prop, position: [x, y, z], yaw (degrees) }]  where a released prop was put down
    this.#allocate(Math.max(1, capacity));
  }

  #allocate(capacity) {
    const grow = (Type, per, old) => { const next = new Type(capacity * per); if (old) next.set(old.subarray(0, this.frames * per)); return next; };
    this.bones = grow(Float32Array, this.boneCount * 4, this.bones);
    this.hips = grow(Float32Array, 3, this.hips);
    this.blink = grow(Float32Array, 1, this.blink);
    this.gaze = grow(Float32Array, 2, this.gaze);
    this.viseme = grow(Uint8Array, 1, this.viseme);
    this.expression = grow(Uint8Array, 1, this.expression);
    this.speaking = grow(Uint8Array, 1, this.speaking);
    this.root = grow(Float32Array, 4, this.root);
    this.carry = grow(Int16Array, 1, this.carry);
    this.capacity = capacity;
  }

  get duration() { return this.frames > 1 ? (this.frames - 1) / this.fps : 0; }

  /** Bytes of frame data in use (not the spare capacity). */
  get bytes() {
    return this.frames * (this.boneCount * 16 + 12 + 4 + 8 + 3 + 16 + 2);
  }

  /**
   * Append a frame.
   * @param bones  array of THREE.Quaternion (rig.bones[i].quaternion), one per boneKey
   * @param hips   THREE.Vector3
   * @param face   { blink, gazeX, gazeY, viseme: 'A'.., expression: 'happy', speaking }
   * @param root   { x, y, z, yaw } or null
   * @param held   { prop, side: 'l'|'r' } while he carries something, else null
   */
  push(bones, hips, face, root = null, held = null) {
    if (this.frames >= this.capacity) this.#allocate(this.capacity * 2);
    const k = this.frames;
    const base = k * this.boneCount * 4;
    for (let i = 0; i < this.boneCount; i += 1) {
      const q = bones[i];
      const o = base + i * 4;
      this.bones[o] = q.x; this.bones[o + 1] = q.y; this.bones[o + 2] = q.z; this.bones[o + 3] = q.w;
    }
    this.hips[k * 3] = hips.x; this.hips[k * 3 + 1] = hips.y; this.hips[k * 3 + 2] = hips.z;
    this.blink[k] = face.blink || 0;
    this.gaze[k * 2] = face.gazeX || 0; this.gaze[k * 2 + 1] = face.gazeY || 0;
    this.viseme[k] = Math.max(0, VISEMES.indexOf(face.viseme));
    this.expression[k] = Math.max(0, EXPRESSIONS.indexOf(face.expression));
    this.speaking[k] = face.speaking ? 1 : 0;
    this.root[k * 4] = root ? root.x : 0; this.root[k * 4 + 1] = root ? root.y || 0 : 0; this.root[k * 4 + 2] = root ? root.z : 0; this.root[k * 4 + 3] = root ? root.yaw : 0;
    if (held) {
      let index = this.carried.indexOf(held.prop);
      if (index < 0) { this.carried.push(held.prop); index = this.carried.length - 1; }
      this.carry[k] = (index + 1) * 2 + (held.side === 'r' ? 1 : 0);
    } else this.carry[k] = 0;
    this.frames += 1;
  }

  /** What is in a hand at frame k: { prop, side } or null. */
  heldAt(k) {
    const code = this.carry[Math.max(0, Math.min(this.frames - 1, k))];
    return code ? { prop: this.carried[(code >> 1) - 1], side: code & 1 ? 'r' : 'l' } : null;
  }

  /**
   * Where every prop that moves in this bake is at `time`: Map prop id -> { hand: 'l'|'r' } while carried, or
   * { position, yaw } once put down (the latest drop at or before the time). Props the bake never touches are absent.
   */
  propsAt(time) {
    const states = new Map();
    for (const drop of this.drops) if (drop.time <= time + 1e-9) states.set(drop.prop, { position: drop.position, yaw: drop.yaw });
    const held = this.frames ? this.heldAt(Math.floor(time * this.fps + 1e-9)) : null;
    if (held) states.set(held.prop, { hand: held.side });
    // A prop that is not carried yet but will be keeps its set position until then (absent). A prop that was picked up again after a drop is carried (set above).
    return states;
  }

  /** The recorded face of frame k as plain values. */
  faceAt(k) {
    return {
      blink: this.blink[k], gazeX: this.gaze[k * 2], gazeY: this.gaze[k * 2 + 1],
      viseme: VISEMES[this.viseme[k]], expression: EXPRESSIONS[this.expression[k]], speaking: Boolean(this.speaking[k]),
    };
  }

  /** True when the body moved on the floor at any time (a walk was baked). */
  get hasLocomotion() {
    for (let k = 1; k < this.frames; k += 1) for (let c = 0; c < 4; c += 1) if (this.root[k * 4 + c] !== this.root[c]) return true;
    return false;
  }

  /** Bit-for-bit comparison of the frame data (not the metadata). */
  equals(other) {
    if (!other || other.frames !== this.frames || other.boneCount !== this.boneCount || other.fps !== this.fps) return false;
    if (JSON.stringify(other.carried) !== JSON.stringify(this.carried) || JSON.stringify(other.drops) !== JSON.stringify(this.drops)) return false;
    for (const name of ['bones', 'hips', 'blink', 'gaze', 'viseme', 'expression', 'speaking', 'root', 'carry']) {
      const a = this[name]; const b = other[name];
      const n = this.frames * (a.length / this.capacity);
      for (let i = 0; i < n; i += 1) if (!Object.is(a[i], b[i])) return false;
    }
    return true;
  }

  /**
   * Pose at `time` (seconds): rotations are slerped between the two surrounding
   * frames, the hips and the face's continuous values are lerped, and the
   * discrete ones (viseme, expression, speaking) are held from the earlier frame.
   * A lookup, no solver. At a frame time the result is that frame exactly.
   *
   * @param target { q: Quaternion[boneCount], hips: Vector3, root?: { x, y, z, yaw } }  usually rig.q and rig.hipsPos
   * @returns the face { blink, gazeX, gazeY, viseme, expression, speaking }
   */
  sample(time, target) {
    if (!this.frames) return null;
    const last = this.frames - 1;
    const position = Math.min(last, Math.max(0, time * this.fps));
    let k = Math.floor(position + 1e-9);
    if (k > last) k = last;
    let f = position - k;
    if (f < 1e-9 || k === last) f = 0;
    const next = Math.min(last, k + 1);
    const n = this.boneCount;
    for (let i = 0; i < n; i += 1) {
      const a = (k * n + i) * 4;
      const q = target.q[i];
      if (f === 0) q.set(this.bones[a], this.bones[a + 1], this.bones[a + 2], this.bones[a + 3]);
      else {
        _a.set(this.bones[a], this.bones[a + 1], this.bones[a + 2], this.bones[a + 3]);
        const b = (next * n + i) * 4;
        _b.set(this.bones[b], this.bones[b + 1], this.bones[b + 2], this.bones[b + 3]);
        q.copy(_a).slerp(_b, f);
      }
    }
    const lerp = (array, stride, c) => array[k * stride + c] + (array[next * stride + c] - array[k * stride + c]) * f;
    target.hips.set(lerp(this.hips, 3, 0), lerp(this.hips, 3, 1), lerp(this.hips, 3, 2));
    if (target.root) {
      target.root.x = lerp(this.root, 4, 0); target.root.y = lerp(this.root, 4, 1); target.root.z = lerp(this.root, 4, 2);
      const a = this.root[k * 4 + 3]; let d = this.root[next * 4 + 3] - a; d -= Math.round(d / (2 * Math.PI)) * 2 * Math.PI;      // the short way round
      target.root.yaw = a + d * f;
    }
    return {
      blink: lerp(this.blink, 1, 0), gazeX: lerp(this.gaze, 2, 0), gazeY: lerp(this.gaze, 2, 1),
      viseme: VISEMES[this.viseme[k]], expression: EXPRESSIONS[this.expression[k]], speaking: Boolean(this.speaking[k]),
    };
  }
}

const _a = new THREE.Quaternion();
const _b = new THREE.Quaternion();
