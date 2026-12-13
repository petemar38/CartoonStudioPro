// Joint primitives: the vocabulary of anatomical degrees of freedom the LLM
// drives, and the exact mapping between those DOFs and bone-local rotations.
//
// Channel values are degrees (except hand curl, eye and translation channels).
// Signs are anatomical and mirrored: "out" lifts either arm away from the body,
// "twist" > 0 is always an inward rotation, and so on. For centre-line parts,
// positive "turn"/"lean"/"tilt" is toward the character's own left.
import * as THREE from 'three';
import { CHANNELS, CHANNEL_INDEX, CHANNEL_COUNT } from '../../core/puppet-spec.js';

const DEG = Math.PI / 180;
const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);

const SIDES = ['l', 'r'];
export { CHANNELS, CHANNEL_INDEX, CHANNEL_COUNT };

/** Finger flexion (degrees per bone) at hand curl = 1. */
export const FINGER_CURL_DEGREES = Object.freeze([70, 85, 60]);

/** Largest combined forward/out swing of a ball joint (degrees). */
export const MAX_SWING_DEGREES = 178;

/** Default split of combined rotations over bone chains (refined from mocap). */
export const DEFAULT_SHARES = Object.freeze({
  neckOfHead: 0.3,
  spine: [0.2, 0.4, 0.4],
  forearmOfWristTwist: 0.5,
});

const BONE_TYPES = {
  hips: 'ypr', spine: 'ypr', spine1: 'ypr', spine2: 'ypr', neck: 'ypr', head: 'ypr',
  clavicle: 'clavicle', arm: 'ball', forearm: 'elbow', hand: 'wrist',
  finger1: 'curl', finger2: 'curl', finger3: 'curl',
  upleg: 'ball', leg: 'knee', foot: 'ankle',
};

const _d = new THREE.Quaternion();
const _t = new THREE.Quaternion();
const _u = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _e = new THREE.Euler();

/** Quaternion from a rotation vector (radians). */
export function expMap(out, x, y, z) {
  const angle = Math.hypot(x, y, z);
  if (angle < 1e-9) return out.set(x * 0.5, y * 0.5, z * 0.5, 1).normalize();
  const k = Math.sin(angle * 0.5) / angle;
  return out.set(x * k, y * k, z * k, Math.cos(angle * 0.5));
}

/** Rotation vector (radians) of a unit quaternion, shortest arc. */
export function logMap(q, out = new THREE.Vector3()) {
  let { x, y, z, w } = q;
  if (w < 0) { x = -x; y = -y; z = -z; w = -w; }
  const s = Math.hypot(x, y, z);
  if (s < 1e-9) return out.set(2 * x, 2 * y, 2 * z);
  const k = (2 * Math.atan2(s, w)) / s;
  return out.set(x * k, y * k, z * k);
}

/** Signed rotation (radians) of `q` about unit `axis` (twist part of swing-twist). */
export function twistAngle(q, axis) {
  const p = q.x * axis.x + q.y * axis.y + q.z * axis.z;
  let angle = 2 * Math.atan2(p, q.w);
  if (angle > Math.PI) angle -= 2 * Math.PI;
  if (angle < -Math.PI) angle += 2 * Math.PI;
  return angle;
}

function perpendicular(out, vector, axis) {
  return out.copy(vector).addScaledVector(axis, -vector.dot(axis)).normalize();
}

/**
 * Builds bone rotations from channel values (and back, for mocap analysis).
 * All anatomical axes are computed from the rig's rest pose.
 */
export class JointModel {
  constructor(rig, shares = {}) {
    this.rig = rig;
    this.shares = {
      neckOfHead: shares.neckOfHead ?? DEFAULT_SHARES.neckOfHead,
      spine: shares.spine ?? DEFAULT_SHARES.spine,
      forearmOfWristTwist: shares.forearmOfWristTwist ?? DEFAULT_SHARES.forearmOfWristTwist,
    };
    this.dof = new Float64Array(rig.count * 3);
    this.frames = new Array(rig.count).fill(null);
    for (const key of rig.keys) {
      const [base, side] = key.split('_');
      const type = BONE_TYPES[base];
      if (!type) continue;
      this.frames[rig.index[key]] = this.#buildFrame(key, type, side ? rig.side[side] : 0);
    }
    this.height = 1;
  }

  #restDirection(fromKey, toKey) {
    const { rig } = this;
    return new THREE.Vector3().subVectors(rig.restWorldPos[rig.index[toKey]], rig.restWorldPos[rig.index[fromKey]]).normalize();
  }

  #buildFrame(key, type, s) {
    const { rig } = this;
    const i = rig.index[key];
    const [base, side] = key.split('_');
    const suffix = side ? `_${side}` : '';
    const frame = { type, s, i, parentInv: rig.parentRestWorldQuatInv[i], world: rig.restWorldQuat[i].clone(), zeroInv: null };
    if (type === 'clavicle') {
      frame.a1 = Z.clone().multiplyScalar(s);            // raise
      frame.a2 = Y.clone().multiplyScalar(-s);           // forward
    } else if (type === 'ball') {
      const child = base === 'arm' ? `forearm${suffix}` : `leg${suffix}`;
      const direction = this.#restDirection(key, child);
      frame.a1 = X.clone().multiplyScalar(-1);           // forward
      frame.a2 = Z.clone().multiplyScalar(s);            // out
      if (base === 'arm') {
        // Zero pose for the arms is "hanging straight down", not the T-pose.
        const zero = new THREE.Quaternion().setFromUnitVectors(direction, Y.clone().multiplyScalar(-1));
        frame.world.premultiply(zero);
        frame.zeroInv = zero.clone().invert();
        frame.twist = Y.clone().multiplyScalar(-s);      // inward rotation about the hanging arm
      } else {
        // Legs keep their bind stance as zero; swing axes are made exactly
        // perpendicular to the (slightly splayed) thigh so swing and twist separate cleanly.
        frame.twist = direction.clone().multiplyScalar(s);
        frame.a1 = perpendicular(new THREE.Vector3(), frame.a1, direction);
        frame.a2 = new THREE.Vector3().crossVectors(frame.a1, direction).normalize().multiplyScalar(s);
      }
    } else if (type === 'elbow') {
      const direction = this.#restDirection(key, `hand${suffix}`);
      frame.a1 = new THREE.Vector3().crossVectors(direction, Z).normalize();   // flexion hinge
      frame.twist = direction.clone().multiplyScalar(-s);                      // supination
      frame.direction = direction;
    } else if (type === 'wrist') {
      const direction = this.#restDirection(key, `finger1${suffix}`);
      const palm = perpendicular(new THREE.Vector3(), Y.clone().multiplyScalar(-1), direction);
      frame.a1 = new THREE.Vector3().crossVectors(direction, palm).normalize(); // flexion toward the palm
      frame.a2 = palm.clone().multiplyScalar(s);                                // toward the thumb
      frame.twist = direction.clone().multiplyScalar(-s);
      frame.direction = direction;
      frame.palm = palm;
    } else if (type === 'curl') {
      const next = { finger1: 'finger2', finger2: 'finger3', finger3: 'fingerEnd' }[base];
      const direction = this.#restDirection(key, `${next}${suffix}`);
      const palm = perpendicular(new THREE.Vector3(), Y.clone().multiplyScalar(-1), direction);
      frame.a1 = new THREE.Vector3().crossVectors(direction, palm).normalize();
    } else if (type === 'knee') {
      const direction = this.#restDirection(key, `foot${suffix}`);
      frame.a1 = new THREE.Vector3().crossVectors(Z, direction).normalize();
    }
    return frame;
  }

  /** Model-space palm normal / finger direction of a hand for the current pose. */
  restHandAxes(side) {
    const frame = this.frames[this.rig.index[`hand_${side}`]];
    return { direction: frame.direction, palm: frame.palm };
  }

  /** Distribute channel values (Float64Array, CHANNEL_COUNT) over bone DOFs. */
  channelsToDofs(values) {
    const { rig, dof, shares } = this;
    dof.fill(0);
    const C = CHANNEL_INDEX;
    const put = (key, a, b, c) => { const o = rig.index[key] * 3; dof[o] += a; dof[o + 1] += b; dof[o + 2] += c; };
    // Ball-joint swing is a rotation vector; it is only unique below 180 degrees.
    const putSwing = (key, a, b, c) => {
      const magnitude = Math.hypot(a, b);
      const k = magnitude > MAX_SWING_DEGREES ? MAX_SWING_DEGREES / magnitude : 1;
      put(key, a * k, b * k, c);
    };
    put('hips', values[C['hips.turn']], values[C['hips.bend']], values[C['hips.lean']]);
    const turn = values[C['torso.turn']]; const bend = values[C['torso.bend']]; const lean = values[C['torso.lean']];
    put('spine', turn * shares.spine[0], bend * shares.spine[0], lean * shares.spine[0]);
    put('spine1', turn * shares.spine[1], bend * shares.spine[1], lean * shares.spine[1]);
    put('spine2', turn * shares.spine[2], bend * shares.spine[2], lean * shares.spine[2]);
    const n = shares.neckOfHead;
    const ht = values[C['head.turn']]; const hn = values[C['head.nod']]; const hl = values[C['head.tilt']];
    put('neck', values[C['neck.turn']] + ht * n, values[C['neck.nod']] + hn * n, values[C['neck.tilt']] + hl * n);
    put('head', ht * (1 - n), hn * (1 - n), hl * (1 - n));
    for (const s of SIDES) {
      put(`clavicle_${s}`, values[C[`shoulder_${s}.raise`]], values[C[`shoulder_${s}.forward`]], 0);
      putSwing(`arm_${s}`, values[C[`arm_${s}.forward`]], values[C[`arm_${s}.out`]], values[C[`arm_${s}.twist`]]);
      const twist = values[C[`wrist_${s}.twist`]];
      put(`forearm_${s}`, values[C[`elbow_${s}.bend`]], twist * shares.forearmOfWristTwist, 0);
      put(`hand_${s}`, values[C[`wrist_${s}.bend`]], values[C[`wrist_${s}.side`]], twist * (1 - shares.forearmOfWristTwist));
      const curl = values[C[`hand_${s}.curl`]];
      put(`finger1_${s}`, curl * FINGER_CURL_DEGREES[0], 0, 0);
      put(`finger2_${s}`, curl * FINGER_CURL_DEGREES[1], 0, 0);
      put(`finger3_${s}`, curl * FINGER_CURL_DEGREES[2], 0, 0);
      putSwing(`upleg_${s}`, values[C[`leg_${s}.forward`]], values[C[`leg_${s}.out`]], values[C[`leg_${s}.twist`]]);
      put(`leg_${s}`, values[C[`knee_${s}.bend`]], 0, 0);
      put(`foot_${s}`, values[C[`foot_${s}.bend`]], values[C[`foot_${s}.turn`]], 0);
    }
    return dof;
  }

  /** Anatomical rotation (model axes, relative to the bone's zero pose). */
  dofQuaternion(i, a, b, c, out = new THREE.Quaternion()) {
    const frame = this.frames[i];
    a *= DEG; b *= DEG; c *= DEG;
    switch (frame.type) {
      case 'ypr':
        return out.setFromEuler(_e.set(b, a, -c, 'YXZ'));
      case 'clavicle':
        return expMap(out, frame.a1.x * a + frame.a2.x * b, frame.a1.y * a + frame.a2.y * b, frame.a1.z * a + frame.a2.z * b);
      case 'ball':
        expMap(out, frame.a1.x * a + frame.a2.x * b, frame.a1.y * a + frame.a2.y * b, frame.a1.z * a + frame.a2.z * b);
        return out.multiply(_t.setFromAxisAngle(frame.twist, c));
      case 'elbow':
        return out.setFromAxisAngle(frame.a1, a).multiply(_t.setFromAxisAngle(frame.twist, b));
      case 'wrist':
        expMap(out, frame.a1.x * a + frame.a2.x * b, frame.a1.y * a + frame.a2.y * b, frame.a1.z * a + frame.a2.z * b);
        return out.multiply(_t.setFromAxisAngle(frame.twist, c));
      case 'curl':
      case 'knee':
        return out.setFromAxisAngle(frame.a1, a);
      case 'ankle':
        return out.setFromEuler(_e.set(-a, frame.s * b, 0, 'YXZ'));
      default:
        return out.identity();
    }
  }

  /** Write bone-local rotations for every modelled bone from the DOF buffer. */
  composeDofs(dof = this.dof) {
    const { rig, frames } = this;
    for (let i = 0; i < rig.count; i += 1) {
      const frame = frames[i];
      if (!frame) { rig.q[i].copy(rig.restQuat[i]); continue; }
      const o = i * 3;
      this.dofQuaternion(i, dof[o], dof[o + 1], dof[o + 2], _d);
      rig.q[i].copy(frame.parentInv).multiply(_d).multiply(frame.world);
    }
  }

  compose(values) {
    this.composeDofs(this.channelsToDofs(values));
  }

  /** Bone-local quaternion for one bone from its three DOF values (degrees). */
  boneLocal(i, a, b, c, out = new THREE.Quaternion()) {
    const frame = this.frames[i];
    this.dofQuaternion(i, a, b, c, _d);
    return out.copy(frame.parentInv).multiply(_d).multiply(frame.world);
  }

  /**
   * Inverse of boneLocal: DOF values (degrees) of a bone-local quaternion.
   * Returns [a, b, c, residual] where residual is the rotation (degrees) the
   * joint model cannot represent (0 for ball joints; non-hinge motion for hinges).
   */
  decomposeBone(i, local) {
    const frame = this.frames[i];
    const rig = this.rig;
    // D = P0 * local * W0^-1  (anatomical delta in model axes)
    _d.copy(rig.parentRestWorldQuat[i]).multiply(local).multiply(_u.copy(frame.world).invert());
    const R = 1 / DEG;
    switch (frame.type) {
      case 'ypr': {
        _e.setFromQuaternion(_d, 'YXZ');
        return [_e.y * R, _e.x * R, -_e.z * R, 0];
      }
      case 'ankle': {
        _e.setFromQuaternion(_d, 'YXZ');
        return [-_e.x * R, frame.s * _e.y * R, 0, Math.abs(_e.z) * R];
      }
      case 'clavicle': {
        logMap(_d, _v);
        const a = _v.dot(frame.a1); const b = _v.dot(frame.a2);
        _w.copy(_v).addScaledVector(frame.a1, -a).addScaledVector(frame.a2, -b);
        return [a * R, b * R, 0, _w.length() * R];
      }
      case 'ball':
      case 'wrist': {
        const c = twistAngle(_d, frame.twist);
        _t.setFromAxisAngle(frame.twist, c).invert();
        _u.copy(_d).multiply(_t);
        logMap(_u, _v);
        const a = _v.dot(frame.a1); const b = _v.dot(frame.a2);
        _w.copy(_v).addScaledVector(frame.a1, -a).addScaledVector(frame.a2, -b);
        return [a * R, b * R, c * R, _w.length() * R];
      }
      case 'elbow': {
        const b = twistAngle(_d, frame.twist);
        _t.setFromAxisAngle(frame.twist, b).invert();
        _u.copy(_d).multiply(_t);
        logMap(_u, _v);
        const a = _v.dot(frame.a1);
        _w.copy(_v).addScaledVector(frame.a1, -a);
        return [a * R, b * R, 0, _w.length() * R];
      }
      case 'curl':
      case 'knee': {
        logMap(_d, _v);
        const a = _v.dot(frame.a1);
        _w.copy(_v).addScaledVector(frame.a1, -a);
        return [a * R, 0, 0, _w.length() * R];
      }
      default:
        return [0, 0, 0, 0];
    }
  }

  /** Channel-space description of an arbitrary pose (used for mocap analysis). */
  channelsFromLocals(locals, out = new Float64Array(CHANNEL_COUNT)) {
    const { rig } = this;
    const C = CHANNEL_INDEX;
    const get = (key) => this.decomposeBone(rig.index[key], locals[rig.index[key]]);
    out.fill(0);
    const hips = get('hips');
    out[C['hips.turn']] = hips[0]; out[C['hips.bend']] = hips[1]; out[C['hips.lean']] = hips[2];
    const spine = [get('spine'), get('spine1'), get('spine2')];
    out[C['torso.turn']] = spine[0][0] + spine[1][0] + spine[2][0];
    out[C['torso.bend']] = spine[0][1] + spine[1][1] + spine[2][1];
    out[C['torso.lean']] = spine[0][2] + spine[1][2] + spine[2][2];
    const neck = get('neck'); const head = get('head');
    out[C['head.turn']] = neck[0] + head[0]; out[C['head.nod']] = neck[1] + head[1]; out[C['head.tilt']] = neck[2] + head[2];
    for (const s of SIDES) {
      const clavicle = get(`clavicle_${s}`); const arm = get(`arm_${s}`); const forearm = get(`forearm_${s}`); const hand = get(`hand_${s}`);
      out[C[`shoulder_${s}.raise`]] = clavicle[0]; out[C[`shoulder_${s}.forward`]] = clavicle[1];
      out[C[`arm_${s}.forward`]] = arm[0]; out[C[`arm_${s}.out`]] = arm[1]; out[C[`arm_${s}.twist`]] = arm[2];
      out[C[`elbow_${s}.bend`]] = forearm[0];
      out[C[`wrist_${s}.twist`]] = forearm[1] + hand[2];
      out[C[`wrist_${s}.bend`]] = hand[0]; out[C[`wrist_${s}.side`]] = hand[1];
      const curls = [get(`finger1_${s}`)[0], get(`finger2_${s}`)[0], get(`finger3_${s}`)[0]];
      out[C[`hand_${s}.curl`]] = (curls[0] + curls[1] + curls[2]) / (FINGER_CURL_DEGREES[0] + FINGER_CURL_DEGREES[1] + FINGER_CURL_DEGREES[2]);
      const upleg = get(`upleg_${s}`); const leg = get(`leg_${s}`); const foot = get(`foot_${s}`);
      out[C[`leg_${s}.forward`]] = upleg[0]; out[C[`leg_${s}.out`]] = upleg[1]; out[C[`leg_${s}.twist`]] = upleg[2];
      out[C[`knee_${s}.bend`]] = leg[0];
      out[C[`foot_${s}.bend`]] = foot[0]; out[C[`foot_${s}.turn`]] = foot[1];
    }
    return out;
  }
}

export function clampChannel(index, value) {
  const channel = CHANNELS[index];
  return Math.min(channel.max, Math.max(channel.min, value));
}
