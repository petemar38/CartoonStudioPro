// Capsule geometry helpers for self-collision avoidance.
import * as THREE from 'three';

const _d1 = new THREE.Vector3();
const _d2 = new THREE.Vector3();
const _r = new THREE.Vector3();

/**
 * Closest points between segments p1-q1 and p2-q2 (Ericson, Real-Time
 * Collision Detection 5.1.9). Writes the points to c1/c2 and returns
 * { s, t, distance } with s,t in [0,1] along each segment.
 */
export function closestSegmentPoints(p1, q1, p2, q2, c1, c2, result = {}) {
  _d1.subVectors(q1, p1);
  _d2.subVectors(q2, p2);
  _r.subVectors(p1, p2);
  const a = _d1.dot(_d1); const e = _d2.dot(_d2); const f = _d2.dot(_r);
  let s; let t;
  if (a <= 1e-12 && e <= 1e-12) { s = 0; t = 0; }
  else if (a <= 1e-12) { s = 0; t = Math.min(1, Math.max(0, f / e)); }
  else {
    const c = _d1.dot(_r);
    if (e <= 1e-12) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
    else {
      const b = _d1.dot(_d2);
      const denominator = a * e - b * b;
      s = denominator > 1e-12 ? Math.min(1, Math.max(0, (b * f - c * e) / denominator)) : 0;
      t = (b * s + f) / e;
      if (t < 0) { t = 0; s = Math.min(1, Math.max(0, -c / a)); }
      else if (t > 1) { t = 1; s = Math.min(1, Math.max(0, (b - c) / a)); }
    }
  }
  c1.copy(p1).addScaledVector(_d1, s);
  c2.copy(p2).addScaledVector(_d2, t);
  result.s = s; result.t = t; result.distance = c1.distanceTo(c2);
  return result;
}

const _c1 = new THREE.Vector3();
const _c2 = new THREE.Vector3();
const _hit = {};

/**
 * Penetration of capsule A (a0-a1, ra) into capsule B (b0-b1, rb).
 * Returns depth > 0 when overlapping and writes the unit push direction for A
 * into `normal` and A's segment parameter into `out.s`.
 */
export function capsulePenetration(a0, a1, ra, b0, b1, rb, margin, normal, out = _hit) {
  closestSegmentPoints(a0, a1, b0, b1, _c1, _c2, out);
  const depth = ra + rb + margin - out.distance;
  if (depth > 0) {
    if (out.distance > 1e-7) normal.subVectors(_c1, _c2).multiplyScalar(1 / out.distance);
    else normal.set(0, 0, 1);
  }
  out.depth = depth;
  return depth;
}

/** Signed clearance of a sphere (centre, radius) from a capsule; negative = inside. */
export function sphereCapsuleClearance(centre, radius, b0, b1, rb, outNormal = null) {
  _d1.subVectors(b1, b0);
  const lengthSq = _d1.dot(_d1);
  const t = lengthSq > 1e-12 ? Math.min(1, Math.max(0, _r.subVectors(centre, b0).dot(_d1) / lengthSq)) : 0;
  _c2.copy(b0).addScaledVector(_d1, t);
  const distance = centre.distanceTo(_c2);
  if (outNormal) {
    if (distance > 1e-7) outNormal.subVectors(centre, _c2).multiplyScalar(1 / distance);
    else outNormal.set(0, 0, 1);
  }
  return distance - radius - rb;
}
