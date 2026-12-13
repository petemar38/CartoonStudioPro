// Analytic two-bone inverse kinematics for the arms and legs.
//
// The solver works on the rig's real rest geometry (including the slight
// bind-pose kink between upper and lower limb), so a solved chain lands on its
// target exactly instead of approximately.
import * as THREE from 'three';

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _e = new THREE.Vector3();
const _f = new THREE.Vector3();
const _q1 = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const RAD = 180 / Math.PI;

function rotateAbout(out, vector, axis, angle) {
  // Rodrigues' rotation formula.
  const cos = Math.cos(angle); const sin = Math.sin(angle);
  const dot = axis.dot(vector);
  _c.crossVectors(axis, vector);
  return out.copy(vector).multiplyScalar(cos).addScaledVector(_c, sin).addScaledVector(axis, dot * (1 - cos));
}

/**
 * One limb (root bone -> hinge bone -> end bone).
 * `hinge` is the hinge bone's flexion axis in model axes at the rest pose.
 */
export class TwoBoneChain {
  constructor(rig, rootKey, midKey, endKey, hingeAxis, { minBend = 2, maxBend = 150 } = {}) {
    this.rig = rig;
    this.root = rig.index[rootKey];
    this.mid = rig.index[midKey];
    this.end = rig.index[endKey];
    this.u0 = new THREE.Vector3().subVectors(rig.restWorldPos[this.mid], rig.restWorldPos[this.root]);
    this.f0 = new THREE.Vector3().subVectors(rig.restWorldPos[this.end], rig.restWorldPos[this.mid]);
    this.h0 = hingeAxis.clone().normalize();
    this.l1 = this.u0.length();
    this.l2 = this.f0.length();
    this.minBendLimit = minBend / RAD;
    this.maxBendLimit = maxBend / RAD;
    this.#prepare(this.f0);
    this.maxReach = this.reachMax;            // limits of the plain root -> end chain
    this.minReach = this.reachMin;
    // Outputs of the last solve.
    this.bend = 0;                               // hinge angle, radians
    this.rootDelta = new THREE.Quaternion();      // rotation of the root bone away from its rest orientation
    this.midPos = new THREE.Vector3();
    this.endPos = new THREE.Vector3();
    this.reached = true;
    this.w0 = new THREE.Vector3();
  }

  // |u0 + R(h0, t) f|^2 = l1^2 + |f|^2 + 2 (K + R cos(t - delta)) for an end vector f.
  #prepare(f) {
    const K = this.u0.dot(this.h0) * this.h0.dot(f);
    const A = this.u0.dot(f) - K;
    const B = this.u0.dot(_a.crossVectors(this.h0, f));
    this.K = K;
    this.R = Math.hypot(A, B);
    this.delta = Math.atan2(B, A);
    this.fSq = f.lengthSq();
    this.minBend = this.minBendLimit; this.maxBend = this.maxBendLimit;
    // Furthest reach is at t = delta (clamped into the joint range); nearest at the far bound.
    const straight = Math.min(this.maxBend, Math.max(this.minBend, this.delta));
    const folded = Math.abs(this.maxBend - this.delta) > Math.abs(this.minBend - this.delta) ? this.maxBend : this.minBend;
    this.straightBend = straight;
    this.reachMax = this.distanceAt(straight);
    this.reachMin = this.distanceAt(folded);
  }

  distanceAt(bend) {
    return Math.sqrt(Math.max(0, this.l1 * this.l1 + this.fSq + 2 * (this.K + this.R * Math.cos(bend - this.delta))));
  }

  /**
   * @param origin   model-space position of the root joint
   * @param target   model-space position wanted for the end point
   * @param swivel   model-space direction the hinge joint (elbow/knee) should point
   * @param endVector optional: hinge joint -> end point at zero bend, in rest-pose
   *                 model axes. Defaults to the end bone itself; pass the vector
   *                 to a fingertip to make that the point that hits the target.
   */
  solve(origin, target, swivel, endVector = null) {
    const f = endVector || this.f0;
    this.#prepare(f);
    _a.subVectors(target, origin);
    let distance = _a.length();
    if (distance < 1e-9) { _a.set(0, -1, 0); distance = 1e-9; }
    _a.multiplyScalar(1 / distance);                                  // _a = unit direction to target
    this.reached = distance <= this.reachMax + 1e-6 && distance >= this.reachMin - 1e-6;
    const d = Math.min(this.reachMax, Math.max(this.reachMin, distance));
    const cosine = ((d * d - this.l1 * this.l1 - this.fSq) / 2 - this.K) / this.R;
    const spread = Math.acos(Math.min(1, Math.max(-1, cosine)));
    // Two mirror solutions; take the one inside the joint range (the flexed one).
    let bend = this.delta + spread;
    if (bend > this.maxBend + 1e-9 || bend < this.minBend - 1e-9) {
      const other = this.delta - spread;
      if (other >= this.minBend - 1e-9 && other <= this.maxBend + 1e-9) bend = other;
    }
    bend = Math.min(this.maxBend, Math.max(this.minBend, bend));
    this.bend = bend;

    // Rest-frame triangle for this bend, then rotate it onto the target line.
    rotateAbout(_f, f, this.h0, bend);
    this.w0.addVectors(this.u0, _f);
    const length = this.w0.length();
    _b.copy(this.w0).multiplyScalar(1 / length);
    _q1.setFromUnitVectors(_b, _a);
    // Spin about the target line so the hinge joint points along `swivel`.
    _e.copy(this.u0).applyQuaternion(_q1);
    _e.addScaledVector(_a, -_e.dot(_a));                               // current hinge direction, perpendicular to the line
    _b.copy(swivel).addScaledVector(_a, -swivel.dot(_a));               // wanted hinge direction
    if (_e.lengthSq() > 1e-12 && _b.lengthSq() > 1e-12) {
      const angle = Math.atan2(_a.dot(_c.crossVectors(_e, _b)), _e.dot(_b));
      _q2.setFromAxisAngle(_a, angle);
      this.rootDelta.copy(_q2).multiply(_q1);
    } else {
      this.rootDelta.copy(_q1);
    }
    this.midPos.copy(this.u0).applyQuaternion(this.rootDelta).add(origin);
    this.endPos.copy(this.w0).applyQuaternion(this.rootDelta).add(origin);
    return this;
  }

  /** Hinge bend in degrees. */
  get bendDegrees() { return this.bend * RAD; }

  /**
   * Direction the hinge joint points for the rig's current world pose,
   * perpendicular to the line from the root joint to `endPoint` (defaults to
   * the end bone). Used to seed/continue the swivel.
   */
  currentSwivel(out = new THREE.Vector3(), endPoint = null) {
    const { rig } = this;
    _a.subVectors(endPoint || rig.wp[this.end], rig.wp[this.root]);
    const length = _a.length();
    if (length < 1e-9) return out.set(0, 0, 0);
    _a.multiplyScalar(1 / length);
    out.subVectors(rig.wp[this.mid], rig.wp[this.root]);
    return out.addScaledVector(_a, -out.dot(_a));
  }
}

/**
 * Natural elbow direction for a wrist target, fitted to the supplied mocap
 * (scripts/analyze-mocap.js): a pole vector in the chest frame that points
 * down, slightly outward and slightly back. Returns the pole in model axes;
 * the solver projects it perpendicular to the shoulder->wrist line.
 */
export function naturalElbowPole(chestQuat, sideSign, pole, out = new THREE.Vector3()) {
  return out.set(pole.out * sideSign, -1, -pole.back).applyQuaternion(chestQuat);
}
