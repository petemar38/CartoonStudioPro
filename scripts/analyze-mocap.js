#!/usr/bin/env node
// Derives the puppet's motion profile from the supplied Mixamo clips and writes
// renderer/puppet/mocap-profile.js. The clips are analysis input only; the app
// never plays them back.
//
//   node scripts/analyze-mocap.js            # regenerate the profile
//   node scripts/analyze-mocap.js --print    # print the report without writing
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { writeFile } from 'node:fs/promises';
import * as THREE from 'three';
import { loadFbx } from './lib/load-fbx-node.js';
import { sampleClip, applyFrame, median, quantile, fourierBin } from './lib/mocap.js';
import { Rig } from '../renderer/puppet/rig.js';
import { JointModel, CHANNELS, CHANNEL_INDEX } from '../renderer/puppet/joints.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const CLIPS = { idle: 'Breathing Idle.fbx', reacting: 'Reacting.fbx', walking: 'Walking.fbx' };
const round = (value, digits = 3) => Number(value.toFixed(digits));
const groupOf = (id) => id.split('.')[0].replace(/_[lr]$/, '');

export async function analyzeMocap({ rigFile = path.join(ROOT, 'assets', 'cornelius.fbx'), mocapDir = path.join(ROOT, 'assets', 'mocap') } = {}) {
  const model = await loadFbx(rigFile);
  const rig = new Rig(model);
  const joints = new JointModel(rig);
  const clips = {};
  for (const [name, file] of Object.entries(CLIPS)) clips[name] = await sampleClip(rig, path.join(mocapDir, file), name);
  const series = {};
  for (const [name, clip] of Object.entries(clips)) series[name] = clip.frames.map((frame) => joints.channelsFromLocals(frame.q));
  const column = (name, id) => series[name].map((values) => values[CHANNEL_INDEX[id]]);
  const mean = (values) => values.reduce((a, b) => a + b, 0) / values.length;

  // --- 1. Relaxed standing pose: mean of the idle clip, mirrored left/right. ----
  const relaxed = {};
  for (const dof of ['arm.forward', 'arm.out', 'arm.twist', 'elbow.bend', 'wrist.bend', 'wrist.side', 'wrist.twist', 'hand.curl']) {
    const [part, name] = dof.split('.');
    relaxed[dof] = round((mean(column('idle', `${part}_l.${name}`)) + mean(column('idle', `${part}_r.${name}`))) / 2, 2);
  }
  // How far the hips sit below the T-pose height in the idle stance (model units).
  const tPoseClip = model.animations[0];
  const tPoseHipsTrack = tPoseClip?.tracks.find((track) => track.name === 'mixamorigHips.position');
  const tPoseHipsY = tPoseHipsTrack ? tPoseHipsTrack.values[1] : NaN;
  const idleHipsY = mean(clips.idle.frames.map((frame) => frame.hips.y));
  relaxed['hips.y'] = Number.isFinite(tPoseHipsY) ? round(idleHipsY - tPoseHipsY, 4) : 0;

  // --- 2. How rotations are shared along the spine and neck. -----------------
  const share = (keys, component) => {
    let rows = [];
    for (const clip of Object.values(clips)) for (const frame of clip.frames) rows.push(keys.map((key) => joints.decomposeBone(rig.index[key], frame.q[rig.index[key]])[component]));
    const totals = rows.map((row) => row.reduce((a, b) => a + b, 0));
    return keys.map((_, j) => rows.reduce((a, row, i) => a + row[j] * totals[i], 0) / totals.reduce((a, t) => a + t * t, 0));
  };
  const spineShares = [0, 1, 2].map((component) => share(['spine', 'spine1', 'spine2'], component));
  const spine = [0, 1, 2].map((j) => mean(spineShares.map((row) => row[j])));
  const spineTotal = spine.reduce((a, b) => a + b, 0);
  const neckShares = [0, 1].map((component) => share(['neck', 'head'], component)[0]);   // turn + nod (tilt is too small to fit)
  const shares = { spine: spine.map((value) => round(value / spineTotal)), neckOfHead: round(mean(neckShares)) };

  // --- 3. Breathing and weight-shift rhythm of the idle clip. ----------------
  const idleFrames = clips.idle.frames.length;
  const binHz = 1 / (idleFrames * clips.idle.dt);
  const strongestBin = (values, lowHz, highHz) => {
    let best = null;
    for (let bin = Math.max(1, Math.ceil(lowHz / binHz)); bin * binHz <= highHz; bin += 1) {
      const amplitude = fourierBin(values, bin).amplitude;
      if (!best || amplitude > best.amplitude) best = { bin, amplitude };
    }
    return best;
  };
  const hipsX = clips.idle.frames.map((frame) => frame.hips.x);
  const hipsY = clips.idle.frames.map((frame) => frame.hips.y);
  const breathBin = strongestBin(column('idle', 'torso.bend'), 0.25, 0.7).bin;
  const swayBin = strongestBin(hipsX, 0.05, 0.3).bin;
  const rhythm = (bin, reference, entries) => {
    const ref = fourierBin(reference, bin);
    const out = {};
    for (const [label, values] of entries) {
      const c = fourierBin(values, bin);
      // Signed amplitude: component in phase with the reference signal.
      out[label] = round((c.re * ref.re + c.im * ref.im) / ref.amplitude, 4);
    }
    return out;
  };
  const mirrored = (id) => [0.5, 0.5].map((_, k) => column('idle', id.replace('_S', k ? '_r' : '_l')));
  const symmetric = (bin, reference, ids) => {
    const out = {};
    for (const id of ids) {
      const [left, right] = mirrored(id);
      const pair = rhythm(bin, reference, [['l', left], ['r', right]]);
      out[id.replace('_S', '')] = round((pair.l + pair.r) / 2, 4);
    }
    return out;
  };
  const breathing = {
    hz: round(breathBin * binHz, 3),
    channels: {
      ...rhythm(breathBin, column('idle', 'torso.bend'), [['torso.bend', column('idle', 'torso.bend')], ['head.nod', column('idle', 'head.nod')], ['hips.y', hipsY]]),
      ...symmetric(breathBin, column('idle', 'torso.bend'), ['shoulder_S.raise', 'shoulder_S.forward', 'arm_S.out', 'elbow_S.bend']),
    },
  };
  const sway = {
    hz: round(swayBin * binHz, 3),
    channels: rhythm(swayBin, hipsX, [['hips.x', hipsX], ['hips.turn', column('idle', 'hips.turn')], ['hips.lean', column('idle', 'hips.lean')],
      ['torso.lean', column('idle', 'torso.lean')], ['torso.turn', column('idle', 'torso.turn')], ['head.tilt', column('idle', 'head.tilt')]]),
  };

  // --- 4. Stroke statistics: shape of the velocity profile, pace per joint. --
  const strokes = [];
  for (const [name, clip] of Object.entries(clips)) {
    for (const channel of CHANNELS) {
      if (channel.unit !== 'deg' || /^(body|neck)\./.test(channel.id)) continue;
      const x = column(name, channel.id);
      const n = x.length; const dt = clip.dt;
      const v = x.map((_, i) => (i === 0 ? (x[1] - x[0]) / dt : i === n - 1 ? (x[n - 1] - x[n - 2]) / dt : (x[i + 1] - x[i - 1]) / (2 * dt)));
      let start = 0;
      for (let i = 1; i <= n; i += 1) {
        if (i < n && Math.sign(v[i]) === Math.sign(v[start])) continue;
        const end = Math.min(i, n - 1);
        const amplitude = Math.abs(x[end] - x[start]); const duration = (end - start) * dt;
        if (amplitude >= 6 && duration > 0.1 && start > 0 && i < n) {
          let peak = 0; let peakAt = start;
          for (let k = start; k < i; k += 1) if (Math.abs(v[k]) > peak) { peak = Math.abs(v[k]); peakAt = k; }
          strokes.push({ clip: name, channel: channel.id, group: groupOf(channel.id), amplitude, duration, peak, shape: (peak * duration) / amplitude, timeToPeak: ((peakAt - start) * dt) / duration });
        }
        start = i;
      }
    }
  }
  const shapes = strokes.map((s) => s.shape); const peaks = strokes.map((s) => s.timeToPeak);
  const peakByGroup = {};
  for (const stroke of strokes) peakByGroup[stroke.group] = Math.max(peakByGroup[stroke.group] || 0, stroke.peak);
  const strokeStats = {
    count: strokes.length,
    shapeFactor: { median: round(median(shapes)), q1: round(quantile(shapes, 0.25)), q3: round(quantile(shapes, 0.75)), minimumJerk: 1.875 },
    timeToPeak: { median: round(median(peaks)), q1: round(quantile(peaks, 0.25)), q3: round(quantile(peaks, 0.75)) },
    purposefulDuration: round(median(strokes.filter((s) => s.clip === 'reacting').map((s) => s.duration)), 2),
    fastestPeakDegPerSec: Object.fromEntries(Object.entries(peakByGroup).map(([group, value]) => [group, Math.round(value)])),
  };

  // --- 5. Observed range of every channel (limits must contain these). -------
  const observedRange = {};
  for (const channel of CHANNELS) {
    if (/^(body|neck|eyes)\./.test(channel.id) || /^hips\.[xyz]$/.test(channel.id)) continue;
    let min = Infinity; let max = -Infinity;
    for (const name of Object.keys(clips)) for (const value of column(name, channel.id)) { min = Math.min(min, value); max = Math.max(max, value); }
    observedRange[channel.id] = [round(min, 2), round(max, 2)];
  }

  // --- 6. Natural elbow direction (IK swivel) as a pole vector in the chest frame.
  const samples = [];
  for (const clip of Object.values(clips)) {
    for (const frame of clip.frames) {
      applyFrame(rig, frame);
      const chestInverse = rig.wq[rig.index.spine2].clone().invert();
      for (const side of ['l', 'r']) {
        const S = rig.wp[rig.index[`arm_${side}`]]; const E = rig.wp[rig.index[`forearm_${side}`]]; const W = rig.wp[rig.index[`hand_${side}`]];
        const line = W.clone().sub(S).normalize();
        const elbow = E.clone().sub(S); elbow.addScaledVector(line, -elbow.dot(line));
        if (elbow.length() < 0.012) continue;        // arm too straight for the swivel to be defined
        samples.push({ clip: clip.name, sign: rig.side[side], line: line.applyQuaternion(chestInverse), elbow: elbow.normalize().applyQuaternion(chestInverse) });
      }
    }
  }
  const poleError = (out, back, set = samples) => {
    let sum = 0;
    const pole = new THREE.Vector3();
    for (const sample of set) {
      pole.set(out * sample.sign, -1, -back);
      pole.addScaledVector(sample.line, -pole.dot(sample.line)).normalize();
      sum += Math.acos(Math.min(1, Math.max(-1, pole.dot(sample.elbow)))) * (180 / Math.PI);
    }
    return sum / set.length;
  };
  let pole = null;
  for (let out = -0.5; out <= 2.001; out += 0.05) for (let back = -0.5; back <= 2.001; back += 0.05) {
    const error = poleError(out, back);
    if (!pole || error < pole.error) pole = { out, back, error };
  }
  const elbowPole = {
    out: round(pole.out, 2), back: round(pole.back, 2), meanErrorDeg: round(pole.error, 1), samples: samples.length,
    meanErrorByClip: Object.fromEntries(Object.keys(clips).map((name) => [name, round(poleError(pole.out, pole.back, samples.filter((s) => s.clip === name)), 1)])),
    straightDownErrorDeg: round(poleError(0, 0), 1),
  };

  // --- 7. How well the joint model explains the clips. -----------------------
  const residual = {};
  for (const key of ['forearm_l', 'forearm_r', 'leg_l', 'leg_r']) {
    const values = [];
    for (const clip of Object.values(clips)) for (const frame of clip.frames) values.push(joints.decomposeBone(rig.index[key], frame.q[rig.index[key]])[3]);
    residual[key] = round(mean(values), 1);
  }

  // --- 8. Gait: what a walking step looks like on this character. ---------------
  // The walking clip is one full stride with root motion along +Z. Lengths are in
  // model units (like relaxed['hips.y']); the puppet's procedural walk is built
  // from these numbers, the clip itself is never played back.
  const walk = clips.walking;
  const steps = walk.frames.length - 1;
  const track = walk.frames.map((frame) => {
    applyFrame(rig, frame, { keepHipsAtRest: false });
    const at = (key) => rig.wp[rig.index[key]].clone();
    return { hips: at('hips'), ankle: { l: at('foot_l'), r: at('foot_r') }, ball: { l: at('toe_l'), r: at('toe_r') } };
  });
  const strideLength = track[steps].hips.z - track[0].hips.z;
  const cycleSeconds = steps * walk.dt;
  const walkSpeed = strideLength / cycleSeconds;
  const derivative = (values) => values.map((_, i) => (i === 0 ? (values[1] - values[0]) / walk.dt : i === values.length - 1 ? (values[i] - values[i - 1]) / walk.dt : (values[i + 1] - values[i - 1]) / (2 * walk.dt)));
  const perFoot = ['l', 'r'].map((side) => {
    const ankleSpeed = derivative(track.map((row) => row.ankle[side].z));
    const ballSpeed = derivative(track.map((row) => row.ball[side].z));
    // In contact while either the heel end or the ball of the foot is (nearly) at rest on the ground.
    const contact = ankleSpeed.map((value, i) => Math.min(Math.abs(value), Math.abs(ballSpeed[i])) < 0.3 * walkSpeed);
    const heights = track.map((row) => row.ankle[side].y);
    const ahead = track.map((row) => row.ankle[side].z - row.hips.z);
    return {
      duty: contact.slice(0, steps).filter(Boolean).length / steps,
      lift: Math.max(...heights) - Math.min(...heights),
      ahead: Math.max(...ahead), behind: -Math.min(...ahead),
      lateral: Math.abs(mean(track.map((row) => row.ankle[side].x - row.hips.x))),
    };
  });
  const both = (key) => (perFoot[0][key] + perFoot[1][key]) / 2;
  const swing = (id) => { const values = column('walking', id); return (Math.max(...values) - Math.min(...values)) / 2; };
  const sided = (measure, id) => (measure(id.replace('_S', '_l')) + measure(id.replace('_S', '_r'))) / 2;
  const average = (id) => mean(column('walking', id));
  const walkHipsY = track.map((row) => row.hips.y); const walkHipsX = track.map((row) => row.hips.x);
  const gait = {
    cycleSeconds: round(cycleSeconds, 3),
    strideLength: round(strideLength, 4),
    speed: round(walkSpeed, 4),
    duty: round(both('duty'), 3),
    stepLift: round(both('lift'), 4),
    reachAhead: round(both('ahead'), 4),
    reachBehind: round(both('behind'), 4),
    stanceHalfWidth: round(both('lateral'), 4),
    hipBob: round((Math.max(...walkHipsY) - Math.min(...walkHipsY)) / 2, 4),
    hipSway: round((Math.max(...walkHipsX) - Math.min(...walkHipsX)) / 2, 4),
    pelvisTurn: round(swing('hips.turn'), 2),
    torsoTurn: round(swing('torso.turn'), 2),
    torsoBend: round(average('torso.bend'), 2),
    armForward: round(sided(average, 'arm_S.forward'), 2),
    armSwing: round(sided(swing, 'arm_S.forward'), 2),
    elbowBend: round(sided(average, 'elbow_S.bend'), 2),
    elbowSwing: round(sided(swing, 'elbow_S.bend'), 2),
    footPitch: round(sided(swing, 'foot_S.bend'), 2),
  };

  return {
    source: {
      rig: 'assets/cornelius.fbx',
      clips: Object.fromEntries(Object.entries(clips).map(([name, clip]) => [name, { file: `assets/mocap/${CLIPS[name]}`, seconds: round(clip.duration, 2), frames: clip.frames.length, bones: clip.sourceBoneCount }])),
    },
    relaxed, shares, breathing, sway, strokes: strokeStats, observedRange, elbowPole, hingeResidualDeg: residual, gait,
  };
}

function render(profile) {
  return `// GENERATED by scripts/analyze-mocap.js from the Mixamo clips in assets/mocap.
// Do not edit by hand; re-run \`npm run analyze:mocap\` after changing the rig or clips.
//
// relaxed        mean pose of "Breathing Idle" (left/right averaged), in puppet channels
// shares         how spine / neck+head rotations are distributed over the bone chain
// breathing/sway dominant idle rhythms and their per-channel amplitudes
//                (degrees, or model units for hips.x / hips.y), signed relative to the first entry
// strokes        velocity-profile statistics of every >= 6 degree stroke in the clips
// observedRange  min/max of each channel across all clips (joint limits must contain these)
// elbowPole      best-fit pole vector (chest frame) predicting where the elbow points
// gait           one stride of the walking clip: cadence, stride, foot contact, lift and the swing
//                (half peak-to-peak, degrees) of pelvis, torso, arms and feet; lengths in model units
export default ${JSON.stringify(profile, null, 2)};
`;
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const profile = await analyzeMocap();
  const text = render(profile);
  if (process.argv.includes('--print')) {
    process.stdout.write(text);
  } else {
    const target = path.join(ROOT, 'renderer', 'puppet', 'mocap-profile.js');
    await writeFile(target, text);
    console.log(`Wrote ${path.relative(ROOT, target)}`);
    console.log(JSON.stringify({ relaxed: profile.relaxed, shares: profile.shares, breathing: profile.breathing, sway: profile.sway, strokes: profile.strokes, elbowPole: profile.elbowPole, hingeResidualDeg: profile.hingeResidualDeg, gait: profile.gait }, null, 2));
  }
}

export { render as renderProfileModule };
