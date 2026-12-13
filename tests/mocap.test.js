// The mocap clips are reference data: they must fit the Cornelius rig, the
// committed profile must be what the analysis produces, and the puppet's
// limits/defaults must be consistent with what the clips show.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { ROOT, loadRig, makePuppet, simulate } from './helpers/rig.js';
import { analyzeMocap, renderProfileModule } from '../scripts/analyze-mocap.js';
import { sampleClip, applyFrame } from '../scripts/lib/mocap.js';
import { Rig } from '../renderer/puppet/rig.js';
import { JointModel } from '../renderer/puppet/joints.js';
import { CHANNELS, CHANNEL_INDEX } from '../core/puppet-spec.js';
import { TwoBoneChain, naturalElbowPole } from '../renderer/puppet/ik.js';
import profile from '../renderer/puppet/mocap-profile.js';
import * as THREE from 'three';
import { HAS_MOCAP, SKIP_MOCAP } from './helpers/assets.js';

const analysed = HAS_MOCAP ? await analyzeMocap() : null;

test('committed mocap-profile.js is exactly what analyze-mocap.js derives from the clips', { skip: SKIP_MOCAP }, async () => {
  const committed = await readFile(path.join(ROOT, 'renderer', 'puppet', 'mocap-profile.js'), 'utf8');
  assert.equal(committed, renderProfileModule(analysed));
  assert.deepEqual(profile, analysed);
});

test('every clip animates only bones of the Cornelius rig and has the same skeleton size', { skip: SKIP_MOCAP }, async () => {
  const rig = new Rig(await loadRig());
  for (const file of ['Breathing Idle.fbx', 'Reacting.fbx', 'Walking.fbx']) {
    const clip = await sampleClip(rig, path.join(ROOT, 'assets', 'mocap', file));
    assert.equal(clip.sourceBoneCount, 33, `${file} bone count`);
    assert.ok(clip.frames.length > 30);
    for (const frame of clip.frames) for (const quat of frame.q) assert.ok(Math.abs(quat.length() - 1) < 1e-4);
  }
});

test('joint limits contain every value observed in the clips', { skip: SKIP_MOCAP }, () => {
  for (const [id, [min, max]] of Object.entries(profile.observedRange)) {
    const channel = CHANNELS[CHANNEL_INDEX[id]];
    assert.ok(min >= channel.min - 1e-9, `${id} mocap min ${min} is inside the limit ${channel.min}`);
    assert.ok(max <= channel.max + 1e-9, `${id} mocap max ${max} is inside the limit ${channel.max}`);
  }
});

test('mocap strokes have a minimum-jerk shaped velocity profile (what the timeline uses)', { skip: SKIP_MOCAP }, () => {
  const { shapeFactor, timeToPeak, count } = profile.strokes;
  assert.ok(count > 100);
  assert.ok(shapeFactor.q1 < 1.875 && shapeFactor.q3 > 1.875, 'minimum jerk (1.875) lies inside the interquartile range of the clips');
  assert.ok(Math.abs(shapeFactor.median - 1.875) < 0.15, `median shape factor ${shapeFactor.median}`);
  assert.ok(timeToPeak.median > 0.35 && timeToPeak.median < 0.6);
});

test('relaxed pose and idle rhythm come from the Breathing Idle clip', { skip: SKIP_MOCAP }, async () => {
  const { puppet } = await makePuppet();
  for (const side of ['l', 'r']) {
    assert.equal(puppet.rest[CHANNEL_INDEX[`arm_${side}.out`]], profile.relaxed['arm.out']);
    assert.equal(puppet.rest[CHANNEL_INDEX[`elbow_${side}.bend`]], profile.relaxed['elbow.bend']);
  }
  assert.ok(profile.breathing.hz > 0.2 && profile.breathing.hz < 0.7, 'breathing rate is in a human range');
  assert.ok(profile.sway.hz > 0.05 && profile.sway.hz < 0.4);
  assert.ok(Math.abs(profile.shares.spine.reduce((a, b) => a + b, 0) - 1) < 0.01);
  assert.ok(profile.shares.neckOfHead > 0.05 && profile.shares.neckOfHead < 0.5);
});

test('the elbow model reproduces mocap elbow positions', { skip: SKIP_MOCAP }, async () => {
  const model = await loadRig();
  const rig = new Rig(model); const joints = new JointModel(rig);
  assert.ok(profile.elbowPole.meanErrorDeg < 8, `pole fit error ${profile.elbowPole.meanErrorDeg} deg`);
  assert.ok(profile.elbowPole.straightDownErrorDeg > 3 * profile.elbowPole.meanErrorDeg, 'the fitted pole is far better than a naive straight-down pole');
  // Re-solve mocap frames with IK: wrist from the clip, elbow from the fitted pole.
  const clip = await sampleClip(rig, path.join(ROOT, 'assets', 'mocap', 'Reacting.fbx'));
  const chains = { l: new TwoBoneChain(rig, 'arm_l', 'forearm_l', 'hand_l', joints.frames[rig.index.forearm_l].a1), r: new TwoBoneChain(rig, 'arm_r', 'forearm_r', 'hand_r', joints.frames[rig.index.forearm_r].a1) };
  let total = 0; let count = 0; let worstWrist = 0;
  for (const frame of clip.frames) {
    applyFrame(rig, frame);
    for (const side of ['l', 'r']) {
      const chain = chains[side];
      const shoulder = rig.wp[chain.root].clone(); const elbow = rig.wp[chain.mid].clone(); const wrist = rig.wp[chain.end].clone();
      const pole = naturalElbowPole(rig.wq[rig.index.spine2], rig.side[side], profile.elbowPole, new THREE.Vector3());
      chain.solve(shoulder, wrist, pole);
      worstWrist = Math.max(worstWrist, chain.endPos.distanceTo(wrist));
      total += chain.midPos.distanceTo(elbow); count += 1;
    }
  }
  assert.ok(worstWrist < 1e-9, 'IK lands the wrist exactly on the mocap wrist');
  assert.ok(total / count < 0.012, `mean elbow position error ${(total / count).toFixed(4)} (1.2 % of body height)`);
});

test('idle motion stays inside the envelope of the mocap idle', { skip: SKIP_MOCAP }, async () => {
  const { ProceduralMotion } = await import('../renderer/motion.js');
  const model = await loadRig();
  const motion = new ProceduralMotion(model);
  const C = CHANNEL_INDEX;
  let maxTorso = 0; let maxHips = 0;
  for (let i = 0; i < 30 * 30; i += 1) {
    motion.update(1 / 30, i / 30, { speaking: false, viseme: 'X', expression: 'neutral', motionAmount: 1, clock: i / 30 });
    maxTorso = Math.max(maxTorso, Math.abs(motion.idle[C['torso.bend']]));
    maxHips = Math.max(maxHips, Math.abs(motion.idle[C['hips.x']]));
  }
  assert.ok(maxTorso > 0.3 && maxTorso <= Math.abs(profile.breathing.channels['torso.bend']), `breathing amplitude ${maxTorso} within mocap ${profile.breathing.channels['torso.bend']}`);
  assert.ok(maxHips > 0.002 && maxHips <= profile.sway.channels['hips.x'] / motion.puppet.height, 'weight shift within the mocap amplitude');
});
