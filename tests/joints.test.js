// Joint primitives: every channel must move the right part in the right
// direction in world space, and the channel <-> bone mapping must be exact.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRig, THREE } from './helpers/rig.js';
import { Rig } from '../renderer/puppet/rig.js';
import { JointModel, MAX_SWING_DEGREES } from '../renderer/puppet/joints.js';
import { CHANNELS, CHANNEL_INDEX, CHANNEL_COUNT } from '../core/puppet-spec.js';

const model = await loadRig();
const rig = new Rig(model);
const joints = new JointModel(rig);
const P = (key) => rig.wp[rig.index[key]].clone();
const axis = (key, x, y, z) => new THREE.Vector3(x, y, z).applyQuaternion(rig.wq[rig.index[key]]);

function pose(values) {
  const channels = new Float64Array(CHANNEL_COUNT);
  for (const [id, value] of Object.entries(values)) {
    assert.ok(id in CHANNEL_INDEX, `channel ${id} exists`);
    channels[CHANNEL_INDEX[id]] = value;
  }
  joints.compose(channels);
  rig.updateWorld();
}

test('zero pose: arms hang straight down, legs keep the bind stance', () => {
  pose({});
  for (const side of ['l', 'r']) {
    const shoulder = P(`arm_${side}`); const elbow = P(`forearm_${side}`);
    assert.ok(Math.abs(elbow.x - shoulder.x) < 1e-6 && Math.abs(elbow.z - shoulder.z) < 1e-6 && elbow.y < shoulder.y, `${side} upper arm is vertical`);
    assert.ok(P(`foot_${side}`).distanceTo(rig.restWorldPos[rig.index[`foot_${side}`]]) < 1e-9);
  }
});

test('arm channels are anatomical and mirrored', () => {
  pose({ 'arm_l.forward': 90, 'arm_r.forward': 90 });
  for (const side of ['l', 'r']) assert.ok(P(`hand_${side}`).z - P(`arm_${side}`).z > 0.2, `${side} arm points forward`);
  pose({ 'arm_l.out': 90, 'arm_r.out': 90 });
  assert.ok(P('hand_l').x - P('arm_l').x > 0.2, 'left arm lifts to the left');
  assert.ok(P('arm_r').x - P('hand_r').x > 0.2, 'right arm lifts to the right');
  pose({ 'arm_l.forward': 180 });
  assert.ok(P('hand_l').y - P('arm_l').y > 0.2, 'forward 180 points straight up');
  pose({ 'elbow_l.bend': 90, 'elbow_r.bend': 90 });
  for (const side of ['l', 'r']) assert.ok(P(`hand_${side}`).z - P(`forearm_${side}`).z > 0.12, `${side} elbow folds the forearm forward`);
  pose({ 'elbow_l.bend': 90, 'elbow_r.bend': 90, 'arm_l.twist': 60, 'arm_r.twist': 60 });
  assert.ok(P('hand_l').x < P('forearm_l').x - 0.1, 'left inward twist swings the forearm toward the midline');
  assert.ok(P('hand_r').x > P('forearm_r').x + 0.1, 'right inward twist swings the forearm toward the midline');
  pose({ 'arm_r.out': 80, 'arm_r.twist': -80, 'elbow_r.bend': 90 });
  assert.ok(P('hand_r').y - P('forearm_r').y > 0.1, 'arm out + outward twist + bent elbow points the forearm up (a wave)');
});

test('wrist and hand channels', () => {
  const palm = (side) => {
    const frame = joints.frames[rig.index[`hand_${side}`]];
    return frame.palm.clone().applyQuaternion(rig.restWorldQuat[frame.i].clone().invert()).applyQuaternion(rig.wq[frame.i]);
  };
  pose({ 'elbow_l.bend': 90, 'elbow_r.bend': 90 });
  assert.ok(palm('l').x < -0.9 && palm('r').x > 0.9, 'neutral forearms: palms face each other');
  pose({ 'elbow_l.bend': 90, 'elbow_r.bend': 90, 'wrist_l.twist': 90, 'wrist_r.twist': 90 });
  assert.ok(palm('l').y > 0.9 && palm('r').y > 0.9, 'wrist twist +90 turns the palms up');
  pose({ 'elbow_l.bend': 90, 'elbow_r.bend': 90, 'wrist_l.twist': -90, 'wrist_r.twist': -90 });
  assert.ok(palm('l').y < -0.9 && palm('r').y < -0.9, 'wrist twist -90 turns the palms down');
  pose({ 'arm_l.out': 84, 'arm_r.out': 84 });
  const open = { l: P('fingerEnd_l').distanceTo(P('hand_l')), r: P('fingerEnd_r').distanceTo(P('hand_r')) };
  pose({ 'arm_l.out': 84, 'arm_r.out': 84, 'hand_l.curl': 1, 'hand_r.curl': 1 });
  for (const side of ['l', 'r']) {
    assert.ok(P(`fingerEnd_${side}`).distanceTo(P(`hand_${side}`)) < open[side] * 0.5, `${side} fist brings the fingertip to the palm`);
    assert.ok(P(`fingerEnd_${side}`).y < P(`hand_${side}`).y, `${side} fingers curl toward the palm side (down in a T-pose)`);
  }
});

test('shoulders, head, torso', () => {
  pose({});
  const rest = { l: P('arm_l'), r: P('arm_r'), head: P('head') };
  pose({ 'shoulder_l.raise': 25, 'shoulder_r.raise': 25 });
  assert.ok(P('arm_l').y - rest.l.y > 0.02 && P('arm_r').y - rest.r.y > 0.02, 'shrug lifts both shoulder joints');
  pose({ 'shoulder_l.forward': 20, 'shoulder_r.forward': 20 });
  assert.ok(P('arm_l').z - rest.l.z > 0.015 && P('arm_r').z - rest.r.z > 0.015);
  pose({ 'head.turn': 40 });
  assert.ok(axis('head', 0, 0, 1).x > 0.6, 'positive turn looks to his left (+X)');
  pose({ 'head.nod': 30 });
  assert.ok(axis('head', 0, 0, 1).y < -0.45, 'positive nod looks down');
  pose({ 'head.tilt': 30 });
  assert.ok(axis('head', 0, 1, 0).x > 0.45, 'positive tilt leans toward his left shoulder');
  pose({ 'torso.bend': 40 });
  assert.ok(P('head').z - rest.head.z > 0.08 && P('head').y < rest.head.y, 'torso bend leans forward');
  pose({ 'torso.turn': 30 });
  assert.ok(P('arm_l').z < rest.l.z - 0.02 && P('arm_r').z > rest.r.z + 0.02, 'torso turn left takes the left shoulder back');
  pose({ 'torso.lean': 20 });
  assert.ok(P('head').x > rest.head.x + 0.04);
});

test('head and torso rotations are spread over the bone chain', () => {
  pose({ 'head.turn': 40 });
  const neck = joints.decomposeBone(rig.index.neck, rig.q[rig.index.neck])[0];
  const head = joints.decomposeBone(rig.index.head, rig.q[rig.index.head])[0];
  assert.ok(neck > 0 && head > neck && Math.abs(neck + head - 40) < 1e-6);
  pose({ 'torso.bend': 30 });
  const parts = ['spine', 'spine1', 'spine2'].map((key) => joints.decomposeBone(rig.index[key], rig.q[rig.index[key]])[1]);
  assert.ok(parts.every((value) => value > 0) && Math.abs(parts.reduce((a, b) => a + b, 0) - 30) < 1e-6);
});

test('legs and feet', () => {
  pose({});
  const rest = { l: P('foot_l'), r: P('foot_r'), toeL: P('toeEnd_l'), toeR: P('toeEnd_r') };
  pose({ 'leg_l.forward': 45, 'leg_r.out': 30 });
  assert.ok(P('foot_l').z > rest.l.z + 0.2 && P('foot_r').x < rest.r.x - 0.15);
  pose({ 'knee_l.bend': 90 });
  assert.ok(P('foot_l').z < rest.l.z - 0.15 && P('foot_l').y > rest.l.y + 0.15, 'knee bends the shin backward');
  pose({ 'foot_l.bend': 20, 'foot_r.turn': 30 });
  assert.ok(P('toeEnd_l').y > rest.toeL.y + 0.02, 'foot bend lifts the toes');
  assert.ok(P('toeEnd_r').x < rest.toeR.x - 0.03, 'foot turn points the toes outward');
});

test('bone rotation <-> DOF values round-trips exactly for every modelled bone', () => {
  let seed = 12345;
  const random = (min, max) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return min + (seed / 0x7fffffff) * (max - min); };
  const ranges = {
    ypr: [[-70, 70], [-40, 40], [-35, 35]], clavicle: [[-10, 30], [-20, 25], [0, 0]], elbow: [[2, 140], [-80, 80], [0, 0]],
    wrist: [[-60, 60], [-30, 30], [-80, 80]], curl: [[0, 80], [0, 0], [0, 0]], knee: [[2, 130], [0, 0], [0, 0]], ankle: [[-35, 25], [-30, 30], [0, 0]],
  };
  let worst = 0;
  for (let n = 0; n < 300; n += 1) {
    for (let i = 0; i < rig.count; i += 1) {
      const frame = joints.frames[i];
      if (!frame) continue;
      let values;
      if (frame.type === 'ball') {
        // Swing is a rotation vector: unique below 180 degrees.
        const angle = random(0, MAX_SWING_DEGREES - 10); const direction = random(0, 2 * Math.PI);
        values = [angle * Math.cos(direction), angle * Math.sin(direction), random(-80, 80)];
      } else {
        values = ranges[frame.type].map(([min, max]) => random(min, max));
      }
      const local = joints.boneLocal(i, values[0], values[1], values[2]);
      const back = joints.decomposeBone(i, local);
      for (let k = 0; k < 3; k += 1) worst = Math.max(worst, Math.abs(back[k] - values[k]));
      assert.ok(back[3] < 1e-6, `${rig.keys[i]} has no unexplained rotation`);
    }
  }
  assert.ok(worst < 1e-6, `round-trip error ${worst}`);
});

test('bone lengths never change, whatever the channels say', () => {
  let seed = 99;
  const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  for (let n = 0; n < 50; n += 1) {
    const values = new Float64Array(CHANNEL_COUNT);
    for (const channel of CHANNELS) values[channel.index] = channel.min + random() * (channel.max - channel.min);
    joints.compose(values); rig.updateWorld();
    for (let i = 1; i < rig.count; i += 1) {
      const length = rig.wp[i].distanceTo(rig.wp[rig.parent[i]]);
      assert.ok(Math.abs(length - rig.restPos[i].length()) < 1e-9);
    }
  }
});
