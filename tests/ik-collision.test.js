// Inverse kinematics and collision geometry, tested on the real rig.
import test from 'node:test';
import assert from 'node:assert/strict';
import { loadRig, makePuppet, simulate, armPenetration, bonePosition, THREE } from './helpers/rig.js';
import { Rig } from '../renderer/puppet/rig.js';
import { JointModel } from '../renderer/puppet/joints.js';
import { TwoBoneChain } from '../renderer/puppet/ik.js';
import { closestSegmentPoints, capsulePenetration, sphereCapsuleClearance } from '../renderer/puppet/collision.js';
import { TOUCH_TOLERANCE } from '../renderer/puppet/arm.js';
import { CHANNEL_COUNT, CHANNEL_INDEX, REACH_TARGET_IDS } from '../core/puppet-spec.js';

const V = (x, y, z) => new THREE.Vector3(x, y, z);

test('closest points between segments', () => {
  const c1 = V(0, 0, 0); const c2 = V(0, 0, 0);
  let r = closestSegmentPoints(V(0, 0, 0), V(1, 0, 0), V(0.5, 1, 0), V(0.5, 2, 0), c1, c2);
  assert.ok(Math.abs(r.distance - 1) < 1e-12 && Math.abs(r.s - 0.5) < 1e-12 && r.t === 0);
  r = closestSegmentPoints(V(0, 0, 0), V(1, 0, 0), V(2, 0, 1), V(3, 0, 1), c1, c2);
  assert.ok(Math.abs(r.distance - Math.SQRT2) < 1e-12 && r.s === 1 && r.t === 0);
  r = closestSegmentPoints(V(0, 0, 0), V(0, 0, 0), V(0, 3, 0), V(0, 3, 0), c1, c2);      // two points
  assert.ok(Math.abs(r.distance - 3) < 1e-12);
  r = closestSegmentPoints(V(-1, 0, 0), V(1, 0, 0), V(0, -1, 0.2), V(0, 1, 0.2), c1, c2); // crossing
  assert.ok(Math.abs(r.distance - 0.2) < 1e-12);
});

test('capsule penetration depth and push direction', () => {
  const normal = V(0, 0, 0);
  const depth = capsulePenetration(V(0, 0, 0.1), V(1, 0, 0.1), 0.08, V(0.5, -1, 0), V(0.5, 1, 0), 0.05, 0, normal, {});
  assert.ok(Math.abs(depth - 0.03) < 1e-12);
  assert.ok(normal.distanceTo(V(0, 0, 1)) < 1e-9, 'push is away from the obstacle');
  assert.ok(capsulePenetration(V(0, 0, 1), V(1, 0, 1), 0.08, V(0.5, -1, 0), V(0.5, 1, 0), 0.05, 0, normal, {}) < 0);
  assert.ok(Math.abs(sphereCapsuleClearance(V(0, 0.3, 0), 0.05, V(-1, 0, 0), V(1, 0, 0), 0.1) - 0.15) < 1e-12);
});

test('two-bone IK lands exactly on reachable targets and reproduces FK poses', async () => {
  const rig = new Rig(await loadRig()); const joints = new JointModel(rig);
  const chain = new TwoBoneChain(rig, 'arm_l', 'forearm_l', 'hand_l', joints.frames[rig.index.forearm_l].a1, { maxBend: 145 });
  let seed = 7; const random = (a, b) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return a + (seed / 0x7fffffff) * (b - a); };
  let worstWrist = 0; let worstElbow = 0;
  for (let n = 0; n < 1000; n += 1) {
    const values = new Float64Array(CHANNEL_COUNT);
    values[CHANNEL_INDEX['arm_l.forward']] = random(-40, 140); values[CHANNEL_INDEX['arm_l.out']] = random(-30, 110); values[CHANNEL_INDEX['arm_l.twist']] = random(-80, 80);
    values[CHANNEL_INDEX['elbow_l.bend']] = random(4, 140); values[CHANNEL_INDEX['torso.turn']] = random(-20, 20); values[CHANNEL_INDEX['shoulder_l.raise']] = random(0, 20);
    joints.compose(values); rig.updateWorld();
    const shoulder = rig.wp[chain.root].clone(); const elbow = rig.wp[chain.mid].clone(); const wrist = rig.wp[chain.end].clone();
    chain.solve(shoulder, wrist, chain.currentSwivel());
    rig.setWorldQuat(chain.root, chain.rootDelta.clone().multiply(rig.restWorldQuat[chain.root]));
    joints.boneLocal(chain.mid, chain.bendDegrees, 0, 0, rig.q[chain.mid]);
    rig.updateWorld(chain.root);
    worstWrist = Math.max(worstWrist, rig.wp[chain.end].distanceTo(wrist));
    worstElbow = Math.max(worstElbow, rig.wp[chain.mid].distanceTo(elbow));
    assert.ok(chain.reached);
  }
  assert.ok(worstWrist < 1e-9 && worstElbow < 1e-9, `wrist ${worstWrist}, elbow ${worstElbow}`);
});

test('IK clamps unreachable targets instead of breaking the arm', async () => {
  const rig = new Rig(await loadRig()); const joints = new JointModel(rig);
  const chain = new TwoBoneChain(rig, 'arm_r', 'forearm_r', 'hand_r', joints.frames[rig.index.forearm_r].a1, { maxBend: 145 });
  rig.updateWorld();
  const shoulder = rig.wp[chain.root];
  chain.solve(shoulder, V(-2, 3, 1), V(0, -1, 0));
  assert.equal(chain.reached, false);
  assert.ok(Math.abs(chain.endPos.distanceTo(shoulder) - chain.maxReach) < 1e-9, 'arm is fully stretched toward the target');
  assert.ok(Math.abs(chain.midPos.distanceTo(shoulder) - chain.l1) < 1e-9 && Math.abs(chain.endPos.distanceTo(chain.midPos) - chain.l2) < 1e-9, 'limb lengths preserved');
  chain.solve(shoulder, shoulder.clone().add(V(0.001, 0, 0.001)), V(0, -1, 0));
  assert.equal(chain.reached, false);
  assert.ok(chain.bendDegrees <= 145 + 1e-9);
  for (const value of [chain.rootDelta.x, chain.rootDelta.y, chain.rootDelta.z, chain.rootDelta.w]) assert.ok(Number.isFinite(value));
});

test('fingertip reach: an end point beyond the wrist is solved exactly too', async () => {
  const rig = new Rig(await loadRig()); const joints = new JointModel(rig);
  const chain = new TwoBoneChain(rig, 'arm_r', 'forearm_r', 'hand_r', joints.frames[rig.index.forearm_r].a1, { maxBend: 145 });
  rig.updateWorld();
  const tipRest = rig.restWorldPos[rig.index.fingerEnd_r].clone().sub(rig.restWorldPos[rig.index.forearm_r]);   // elbow -> fingertip at rest
  const shoulder = rig.wp[chain.root].clone();
  const target = shoulder.clone().add(V(0.05, 0.12, 0.2));
  chain.solve(shoulder, target, V(-0.3, -1, 0), tipRest);
  assert.ok(chain.reached);
  assert.ok(chain.endPos.distanceTo(target) < 1e-9);
  rig.setWorldQuat(chain.root, chain.rootDelta.clone().multiply(rig.restWorldQuat[chain.root]));
  joints.boneLocal(chain.mid, chain.bendDegrees, 0, 0, rig.q[chain.mid]);
  for (const key of ['hand_r', 'finger1_r', 'finger2_r', 'finger3_r', 'fingerEnd_r']) rig.q[rig.index[key]].copy(rig.restQuat[rig.index[key]]);
  rig.updateWorld(chain.root);
  assert.ok(rig.wp[rig.index.fingerEnd_r].distanceTo(target) < 1e-9, 'the fingertip bone itself is on the target');
});

test('the relaxed pose is collision-free and the mocap pose is only nudged, not replaced', async () => {
  const { puppet } = await makePuppet();
  simulate(puppet, 1);
  for (const side of ['l', 'r']) {
    const worst = armPenetration(puppet, side);
    assert.ok(worst.depth <= 1e-4, `${side} arm overlaps ${worst.pair} by ${worst.depth}`);
    // The mocap-derived hang would dip into the tool belt on this character; the correction is small.
    const wrist = bonePosition(puppet, `hand_${side}`);
    puppet.joints.compose(puppet.values); puppet.rig.updateWorld();
    const uncorrected = puppet.rig.wp[puppet.rig.index[`hand_${side}`]].clone();
    assert.ok(wrist.distanceTo(uncorrected) < 0.05, 'collision correction moves the hand less than 5 % of body height');
    simulate(puppet, 0.1);
  }
});

test('FK poses that would cut through the body are pushed out of it', async () => {
  const { puppet } = await makePuppet();
  simulate(puppet, 0.5);
  // Ask for something impossible: both forearms folded straight into the torso.
  for (const side of ['l', 'r']) {
    puppet.scheduleMove({ channel: `arm_${side}.out`, target: -35, start: puppet.now, hold: 'keep', owner: 'x' });
    puppet.scheduleMove({ channel: `arm_${side}.twist`, target: 85, start: puppet.now, hold: 'keep', owner: 'x' });
    puppet.scheduleMove({ channel: `elbow_${side}.bend`, target: 95, start: puppet.now, hold: 'keep', owner: 'x' });
  }
  let worst = -Infinity;
  simulate(puppet, 2.5, () => { for (const side of ['l', 'r']) worst = Math.max(worst, armPenetration(puppet, side).depth); });
  assert.ok(worst < 0.012, `deepest overlap while moving ${worst}`);
  for (const side of ['l', 'r']) {
    const settled = armPenetration(puppet, side);
    assert.ok(settled.depth < 0.004, `${side} arm settled overlap ${settled.depth} with ${settled.pair}`);
  }
  // Without correction the same channels put the wrists inside the chest.
  puppet.joints.compose(puppet.values); puppet.rig.updateWorld();
  assert.ok(armPenetration(puppet, 'l').depth > 0.03, 'the uncorrected pose really does intersect the body');
});

test('hands sent to each other meet palm to palm in front of the chest (clap / clasp)', async () => {
  const { puppet } = await makePuppet();
  const { rig, body } = puppet;
  simulate(puppet, 0.5);
  for (const side of ['l', 'r']) puppet.scheduleReach({ side, target: { landmark: `hand_${side === 'l' ? 'r' : 'l'}` }, start: puppet.now, dur: 0.6, hold: 'keep', owner: 'clap' });
  let worst = 0;
  simulate(puppet, 1.6, () => {
    for (const side of ['l', 'r']) worst = Math.max(worst, armPenetration(puppet, side, { ignore: body.capsules.filter((capsule) => capsule.group.startsWith('arm_')).map((capsule) => capsule.id) }).depth);
  });
  const palm = {}; const facing = {};
  for (const side of ['l', 'r']) {
    const arm = puppet.arms[side];
    assert.equal(arm.status.phase, 'hold');
    assert.ok(arm.status.error < 0.02, `${side} palm is within 2 % of the meeting point (${arm.status.error})`);
    palm[side] = rig.localToWorld(arm.hand, body.hands[side].localPalmPoint, new THREE.Vector3());
    facing[side] = body.hands[side].localPalmNormal.clone().applyQuaternion(rig.wq[arm.hand]);
  }
  const chest = body.capsuleById.chest;
  assert.ok(palm.l.distanceTo(palm.r) < 0.03, `palms are together (${palm.l.distanceTo(palm.r)})`);
  assert.ok(Math.abs(palm.l.x + palm.r.x) < 0.03, 'on the centre line');
  assert.ok(palm.l.x > palm.r.x - 0.005, 'left hand on the left, right hand on the right');
  assert.ok(Math.min(palm.l.z, palm.r.z) > chest.a.z + chest.radius + 0.02, 'in front of the chest, not in it');
  assert.ok(facing.l.dot(facing.r) < -0.6, `palms face each other (${facing.l.dot(facing.r)})`);
  assert.ok(facing.l.x < -0.6 && facing.r.x > 0.6, 'each palm faces the centre line');
  assert.ok(worst < 0.01, `arms stay clear of the torso and head on the way (${worst})`);
  // Letting go returns both arms to the relaxed pose.
  puppet.releaseOwners('clap'); simulate(puppet, 1.5);
  assert.equal(puppet.busy, false);
  // A mixed request (hand -> hand, hand -> wrist) is the same gesture.
  puppet.scheduleReach({ side: 'l', target: { landmark: 'hand_r' }, start: puppet.now, hold: 'keep', owner: 'rub' });
  puppet.scheduleReach({ side: 'r', target: { landmark: 'wrist_l' }, start: puppet.now, hold: 'keep', owner: 'rub' });
  simulate(puppet, 1.6);
  assert.ok(puppet.arms.l.status.error < 0.02 && puppet.arms.r.status.error < 0.02);
});

test('reach targets: which ones each hand can actually touch on this character', async () => {
  const expected = {
    touch: { r: ['nose', 'mouth', 'forehead', 'cheek_l', 'cheek_r', 'ear_r', 'back_of_head', 'heart', 'belly', 'shoulder_l'], l: ['nose', 'mouth', 'forehead', 'cheek_l', 'cheek_r', 'ear_l', 'back_of_head', 'belly', 'hip_l', 'shoulder_r'] },
    near: { r: ['chin', 'chest', 'hip_r', 'ribs_l'], l: ['chin', 'chest', 'ribs_r'] },     // within 4 % of body height
    cannot: ['head_top'],                                                        // arms are too short for this head
  };
  const { puppet } = await makePuppet();
  simulate(puppet, 0.5);
  const result = {};
  for (const id of REACH_TARGET_IDS) {
    for (const side of ['l', 'r']) {
      if (puppet.body.armLandmarks[id]?.side === side) continue;
      puppet.releaseAll(puppet.now, 0.3); simulate(puppet, 0.8);
      puppet.scheduleReach({ side, target: { landmark: id }, start: puppet.now, dur: 0.7, hold: 'keep', owner: 't' });
      simulate(puppet, 1.4);
      result[`${id}/${side}`] = { ...puppet.arms[side].status };
    }
  }
  for (const side of ['l', 'r']) {
    for (const id of expected.touch[side]) assert.ok(result[`${id}/${side}`].error <= TOUCH_TOLERANCE, `${side} hand touches ${id} (off by ${result[`${id}/${side}`].error})`);
    for (const id of expected.near[side]) assert.ok(result[`${id}/${side}`].error <= 0.04, `${side} hand gets within 4 % of ${id} (off by ${result[`${id}/${side}`].error})`);
    for (const id of expected.cannot) assert.ok(result[`${id}/${side}`].error > 0.05 && !result[`${id}/${side}`].inRange, `${id} is honestly reported as out of reach`);
  }
  for (const [key, status] of Object.entries(result)) assert.ok(Number.isFinite(status.error), `${key} produced a finite pose`);
});

test('held poses stand perfectly still, at any frame rate', async () => {
  // A pose that rests against the body must not sink in and get pushed out
  // again, hunt around its elbow direction or hop between two solutions. The
  // app renders at about 30 fps, but 40 ms frames (75/100 Hz displays) and
  // slower ones (a CPU busy decoding) are just as common.
  const poses = {
    'arms folded': [['l', 'ribs_r'], ['r', 'ribs_l']], 'palms together': [['l', 'hand_r'], ['r', 'hand_l']], 'finger on nose': [['r', 'nose']],
    'chin in hand': [['r', 'chin'], ['l', 'elbow_r']], 'hand on heart': [['r', 'heart']], 'hands on hips': [['l', 'hip_l'], ['r', 'hip_r']],
    'hands over ears': [['l', 'ear_l'], ['r', 'ear_r']], 'hand on belly': [['l', 'belly']], 'out of reach': [['r', 'head_top']],
  };
  for (const [name, reaches] of Object.entries(poses)) {
    for (const fps of [12, 20, 25, 30, 50, 60]) {
      const { puppet } = await makePuppet();
      const step = (seconds, onFrame) => { for (let i = 0; i < Math.round(seconds * fps); i += 1) { const now = puppet.now + 1 / fps; puppet.update(Math.min(0.06, 1 / fps), now); onFrame?.(); } };
      step(0.5);
      for (const [side, landmark] of reaches) puppet.scheduleReach({ side, target: { landmark }, start: puppet.now, dur: 0.8, hold: 'keep', owner: 'hold' });
      step(5);
      let previous = null; let moved = 0;
      step(1.5, () => {
        const now = ['hand_l', 'hand_r', 'forearm_l', 'forearm_r', 'fingerEnd_l', 'fingerEnd_r'].map((key) => bonePosition(puppet, key));
        if (previous) now.forEach((point, i) => { moved = Math.max(moved, point.distanceTo(previous[i])); });
        previous = now;
      });
      assert.ok(moved < 1e-4, `${name} at ${fps} fps: largest move between two frames ${(moved * 1000).toFixed(2)} per mille of body height`);
    }
  }
});

test('the arm fold comes out the same whatever the frame rate', async () => {
  const outcomes = [];
  let seed = 3; const random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  const timings = { '12 fps': () => 1 / 12, '15 fps': () => 1 / 15, '25 fps': () => 1 / 25, '30 fps': () => 1 / 30, '60 fps': () => 1 / 60, 'uneven 33-250 ms': () => (random() < 0.15 ? 0.15 + random() * 0.1 : 0.033 + random() * 0.07) };
  for (const [label, frame] of Object.entries(timings)) {
    const { puppet } = await makePuppet();
    const step = (seconds, onFrame) => { for (let t = 0; t < seconds;) { const dt = frame(); t += dt; const now = puppet.now + dt; puppet.update(Math.min(0.06, dt), now); onFrame?.(); } };
    step(0.5);
    for (const side of ['l', 'r']) puppet.scheduleReach({ side, target: { landmark: `ribs_${side === 'l' ? 'r' : 'l'}` }, start: puppet.now, dur: 0.8, hold: 'keep', owner: 'fold' });
    let transit = 0;
    const overlap = () => Math.max(...['l', 'r'].map((side) => {
      const region = puppet.arms[side].goal?.region;
      const ignore = region ? puppet.body.capsules.filter((capsule) => capsule.group === region).flatMap((capsule) => [`hand_${side}~${capsule.id}`, `forearm_${side}~${capsule.id}`]) : [];
      return armPenetration(puppet, side, { ignore }).depth;
    }));
    step(1.2, () => { transit = Math.max(transit, overlap()); });
    step(2);
    const held = overlap();
    const error = Math.max(puppet.arms.l.status.error, puppet.arms.r.status.error);
    outcomes.push({ label, error, right: bonePosition(puppet, 'hand_r'), left: bonePosition(puppet, 'hand_l') });
    assert.ok(transit < 0.02, `${label}: deepest overlap on the way ${(transit * 100).toFixed(2)} %`);
    assert.ok(held < 0.004, `${label}: overlap while folded ${(held * 100).toFixed(2)} %`);
    assert.ok(error < 0.04, `${label}: hands within 4 % of where they belong (${(error * 100).toFixed(2)} %)`);
  }
  const reference = outcomes.find((outcome) => outcome.label === '30 fps');
  for (const outcome of outcomes) {
    assert.ok(outcome.right.distanceTo(reference.right) < 0.03 && outcome.left.distanceTo(reference.left) < 0.03, `${outcome.label}: same folded pose as at 30 fps (hands ${(outcome.right.distanceTo(reference.right) * 100).toFixed(1)} / ${(outcome.left.distanceTo(reference.left) * 100).toFixed(1)} % apart)`);
  }
});

test('held poses stay smooth while the idle motion (breathing, weight shift, head sway) carries on underneath', async (t) => {
  // In the app the body never stands still: the chest breathes and the head
  // sways, so the target of a held reach keeps moving a little. The arm has to
  // follow that smoothly instead of sticking and slipping.
  const { ProceduralMotion } = await import('../renderer/motion.js');
  const poses = { 'arms folded': [['l', 'ribs_r'], ['r', 'ribs_l']], 'hand on heart': [['r', 'heart']], 'finger on nose': [['r', 'nose']], 'chin in hand': [['r', 'chin'], ['l', 'elbow_r']], 'palms together': [['l', 'hand_r'], ['r', 'hand_l']] };
  // The idle motion picks its gaze and blink moments at random; pin them down so the test always sees the same ten seconds.
  const random = Math.random;
  let seed = 20240229;
  Math.random = () => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed / 0x7fffffff; };
  t.after(() => { Math.random = random; });
  for (const [name, reaches] of Object.entries(poses)) {
    const motion = new ProceduralMotion(await loadRig());
    const { puppet } = motion;
    let time = 0;
    const frame = () => { time += 1 / 30; motion.update(1 / 30, time, { speaking: false, viseme: 'X', expression: 'neutral', motionAmount: 0.8, clock: time, thinking: false, energy: 1 }, null); };
    for (let i = 0; i < 30; i += 1) frame();
    for (const [side, landmark] of reaches) puppet.scheduleReach({ side, target: { landmark }, start: puppet.now, dur: 0.8, hold: 'keep', owner: 'hold' });
    for (let i = 0; i < 90; i += 1) frame();
    let last = null; let before = null; let roughest = 0; let fastest = 0;
    for (let i = 0; i < 300; i += 1) {
      frame();
      const now = ['hand_l', 'hand_r', 'forearm_l', 'forearm_r'].map((key) => bonePosition(puppet, key));
      if (last) fastest = Math.max(fastest, ...now.map((point, k) => point.distanceTo(last[k])));
      // Change of velocity from one frame to the next: what the eye reads as a twitch.
      if (before) roughest = Math.max(roughest, ...now.map((point, k) => point.clone().sub(last[k]).sub(last[k].clone().sub(before[k])).length()));
      before = last; last = now;
    }
    assert.ok(roughest < 0.005, `${name}: largest change of velocity between frames ${(roughest * 1000).toFixed(2)} per mille of body height`);
    assert.ok(fastest < 0.006, `${name}: largest move in one frame ${(fastest * 1000).toFixed(2)} per mille of body height`);
  }
});
