// Shared mocap sampling helpers for the offline analysis script and tests.
import * as THREE from 'three';
import { loadFbx } from './load-fbx-node.js';

export const MOCAP_FPS = 30;

/**
 * Sample a Mixamo clip onto the Cornelius rig at 30 fps.
 * Returns { name, dt, frames: [{ q: Quaternion[] (rig order), hips: Vector3 }] }.
 * Throws if the clip animates a bone the rig does not have.
 */
export async function sampleClip(rig, file, name = file) {
  const source = await loadFbx(file);
  const clip = source.animations[0];
  if (!clip) throw new Error(`${file} contains no animation clip.`);
  const byName = new Map(rig.bones.map((bone, i) => [bone.name, i]));
  const dt = 1 / MOCAP_FPS;
  const count = Math.round(clip.duration / dt) + 1;
  const frames = [];
  for (let f = 0; f < count; f += 1) frames.push({ q: rig.restQuat.map((quat) => quat.clone()), hips: rig.restPos[rig.index.hips].clone() });
  const animated = new Set();
  for (const track of clip.tracks) {
    const [boneName, property] = track.name.split('.');
    const i = byName.get(boneName);
    if (i === undefined) throw new Error(`${file} animates "${boneName}", which is not in the Cornelius rig.`);
    animated.add(boneName);
    const interpolant = track.createInterpolant();
    const last = track.times[track.times.length - 1];
    for (let f = 0; f < count; f += 1) {
      const value = interpolant.evaluate(Math.min(f * dt, last));
      if (property === 'quaternion') frames[f].q[i].fromArray(value).normalize();
      else if (property === 'position') frames[f].hips.fromArray(value);
    }
  }
  return { name, dt, frames, duration: clip.duration, animatedBones: animated, sourceBoneCount: countBones(source) };
}

function countBones(root) {
  let n = 0;
  root.traverse((node) => { if (node.isBone) n += 1; });
  return n;
}

/** Copy a sampled frame into the rig's working pose and run FK. */
export function applyFrame(rig, frame, { keepHipsAtRest = true } = {}) {
  for (let i = 0; i < rig.count; i += 1) rig.q[i].copy(frame.q[i]);
  if (keepHipsAtRest) rig.hipsPos.copy(rig.restPos[rig.index.hips]);
  else rig.hipsPos.copy(frame.hips);
  rig.updateWorld();
}

export function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.floor(sorted.length / 2)] : NaN;
}

export function quantile(values, p) {
  const sorted = [...values].sort((a, b) => a - b);
  return sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))] : NaN;
}

/** Complex DFT coefficient of a detrended series at an integer bin. */
export function fourierBin(series, bin) {
  const n = series.length;
  const mean = series.reduce((a, b) => a + b, 0) / n;
  let numerator = 0; let denominator = 0;
  for (let i = 0; i < n; i += 1) { const x = i - (n - 1) / 2; numerator += x * (series[i] - mean); denominator += x * x; }
  const slope = numerator / denominator;
  let re = 0; let im = 0;
  for (let i = 0; i < n; i += 1) {
    const value = series[i] - mean - slope * (i - (n - 1) / 2);
    const angle = (2 * Math.PI * bin * i) / n;
    re += value * Math.cos(angle); im -= value * Math.sin(angle);
  }
  return { re: (2 * re) / n, im: (2 * im) / n, amplitude: (2 * Math.hypot(re, im)) / n };
}

export { THREE };
