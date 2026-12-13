// World-space validation of real motion: every demo scene (the same payloads
// an LLM would send) is simulated at 30 fps on the real rig and checked frame
// by frame for continuity, joint limits, planted feet, self-collision, touch
// accuracy and timing.
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  makePuppet, simulate, TestStage, armPenetration, maxRotationDelta, snapshotPose, bonePosition, skinVertices, dominatedBy, FPS, THREE,
} from './helpers/rig.js';
import { DEMO_SCENES, demoScene } from '../core/demo-script.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { CHANNELS, CHANNEL_INDEX } from '../core/puppet-spec.js';
import { TOUCH_TOLERANCE } from '../renderer/puppet/arm.js';
import { FACE_LAYOUT } from '../renderer/face-layout.js';

const speak = (text) => createProceduralSpeech(text, 1);
const DEG = 180 / Math.PI;
/** Hard ceiling of the arm output filter: 900 deg/s at 30 fps. */
const MAX_STEP = 30.5;

async function runScene(id, onFrame = null) {
  const { model, puppet } = await makePuppet();
  simulate(puppet, 1);
  const relaxed = snapshotPose(puppet);
  const stage = new TestStage(puppet, speak);
  const start = puppet.now;
  const metrics = { maxStep: 0, fastFrames: 0, worstPenetration: -Infinity, worstPair: '', maxSlip: 0, maxFootTilt: 0, frames: 0, holdErrors: { l: [], r: [] } };
  let previous = snapshotPose(puppet);
  const footRest = { l: puppet.rig.restWorldQuat[puppet.rig.index.foot_l], r: puppet.rig.restWorldQuat[puppet.rig.index.foot_r] };
  const frame = (now) => {
    metrics.frames += 1;
    const pose = snapshotPose(puppet);
    for (const quat of pose) {
      assert.ok(Number.isFinite(quat.x + quat.y + quat.z + quat.w), 'finite rotation');
      assert.ok(Math.abs(quat.length() - 1) < 1e-6, 'unit rotation');
    }
    const step = maxRotationDelta(previous, pose);
    metrics.maxStep = Math.max(metrics.maxStep, step);
    if (step > 20) metrics.fastFrames += 1;
    previous = pose;
    for (const channel of CHANNELS) {
      const value = puppet.values[channel.index];
      assert.ok(value >= channel.min - 1e-9 && value <= channel.max + 1e-9, `${channel.id} within its limits`);
    }
    for (const side of ['l', 'r']) {
      const arm = puppet.arms[side];
      const elbow = puppet.joints.decomposeBone(arm.fore, puppet.rig.q[arm.fore])[0];
      assert.ok(elbow > -0.5 && elbow < 146, `${side} elbow bend ${elbow.toFixed(1)} stays anatomical`);
      // The hand and wrist end of the forearm may rest on the region being touched.
      const region = arm.goal?.region;
      const ignore = region ? puppet.body.capsules.filter((capsule) => capsule.group === region).flatMap((capsule) => [`hand_${side}~${capsule.id}`, `forearm_${side}~${capsule.id}`]) : [];
      const overlap = armPenetration(puppet, side, { ignore });
      if (overlap.depth > metrics.worstPenetration) { metrics.worstPenetration = overlap.depth; metrics.worstPair = overlap.pair; }
      if (arm.status.active && arm.status.phase === 'hold') metrics.holdErrors[side].push(arm.status.error);
      const leg = puppet.legs[side];
      metrics.maxSlip = Math.max(metrics.maxSlip, leg.slip);
      metrics.maxFootTilt = Math.max(metrics.maxFootTilt, puppet.rig.wq[leg.foot].angleTo(footRest[side]) * DEG);
    }
    onFrame?.(now - start, { puppet, stage, model });
  };
  stage.perform(demoScene(id).reply.beats, frame);
  simulate(puppet, 3, frame, stage.performer);
  return { model, puppet, stage, metrics, relaxed, start };
}

for (const scene of DEMO_SCENES) {
  test(`scene "${scene.id}": smooth, within limits, feet planted, no self-penetration, returns to rest`, async () => {
    const { puppet, stage, metrics, relaxed } = await runScene(scene.id);
    assert.deepEqual(stage.warnings, [], 'the payload is valid protocol');
    assert.ok(metrics.frames > 60);
    assert.ok(metrics.maxStep <= MAX_STEP, `largest joint step ${metrics.maxStep.toFixed(1)} deg/frame`);
    // Feet: the scenes never drive the legs, so both soles stay exactly where they were.
    assert.ok(metrics.maxSlip < 1e-6, `feet slipped ${metrics.maxSlip}`);
    assert.ok(metrics.maxFootTilt < 0.01, `feet tilted ${metrics.maxFootTilt} deg`);
    // Arms against body and each other (transient, while moving fast).
    assert.ok(metrics.worstPenetration < 0.02, `deepest overlap ${(metrics.worstPenetration * 1000).toFixed(1)} mm (${metrics.worstPair})`);
    // Everything released: back to the relaxed pose.
    assert.equal(puppet.busy, false);
    const after = snapshotPose(puppet);
    for (let i = 0; i < after.length; i += 1) assert.ok(relaxed[i].angleTo(after[i]) * DEG < 0.5, `${puppet.rig.keys[i]} returned to rest`);
  });
}

test('single-arm scenes stay well below the speed ceiling', async () => {
  for (const id of ['hello', 'shrug', 'nose', 'think']) {
    const { metrics } = await runScene(id);
    assert.equal(metrics.fastFrames, 0, `${id}: no frame above 20 deg (largest ${metrics.maxStep.toFixed(1)})`);
  }
});

test('touch the nose: fingertip lands on the drawn nose, in front of the face, and stays there', async () => {
  let checked = false;
  const { metrics } = await runScene('nose', (t, { puppet, model }) => {
    const arm = puppet.arms.r;
    if (checked || !(arm.status.active && arm.status.phase === 'hold') || arm.goal.holdUntil - puppet.now > 0.6) return;
    checked = true;
    const { rig, body } = puppet;
    const nose = new THREE.Vector3(); const normal = new THREE.Vector3();
    body.resolveLandmark('nose', rig.wp[arm.arm], nose, normal);
    const tip = bonePosition(puppet, 'fingerEnd_r');
    // Bone-level: fingertip centre sits one fingertip radius off the nose point.
    assert.ok(Math.abs(tip.distanceTo(nose) - body.hands.r.tipRadius) < 0.002, `fingertip ${tip.distanceTo(nose).toFixed(4)} from the nose`);
    // Mesh-level (CPU-skinned vertices): the finger touches the face surface but is not behind it.
    rig.apply();
    const finger = skinVertices(model, dominatedBy(['mixamorigRightHandIndex3', 'mixamorigRightHandIndex2']));
    assert.ok(finger.length > 20);
    const head = rig.index.head;
    const depth = finger.map((vertex) => vertex.clone().sub(nose).dot(normal));            // + = in front of the face plane at the nose
    const nearest = finger.reduce((best, vertex) => Math.min(best, vertex.distanceTo(nose)), Infinity);
    assert.ok(nearest < 0.02, `closest finger vertex is ${nearest.toFixed(4)} from the nose point`);
    // The camera-facing side of the finger is in front of the drawn face (so the
    // face decal cannot paint over it) ...
    assert.ok(Math.max(...depth) > 0.005, `finger front is ${(Math.max(...depth) * 1000).toFixed(1)} mm in front of the face plane`);
    // ... and no part of the finger is pushed into the head mesh, which lies
    // 3 cm behind the decal on this model.
    const meshFace = body.raycast(nose.clone().addScaledVector(normal, 1), normal.clone().negate(), ['head']);
    const gap = nose.clone().sub(meshFace.point).dot(normal);
    assert.ok(gap > 0.02, `the decal floats ${(gap * 1000).toFixed(0)} mm in front of the head mesh`);
    assert.ok(Math.min(...depth) > -gap, `deepest finger vertex is ${(-Math.min(...depth) * 1000).toFixed(1)} mm behind the decal, short of the head mesh at ${(gap * 1000).toFixed(0)} mm`);
    // And the nose itself is where the face is drawn: between eyes and mouth on the head's centre line.
    const local = rig.worldToLocal(head, nose);
    assert.ok(Math.abs(local.x) < 1e-6 && Math.abs(local.z - FACE_LAYOUT.decalPosition[2]) < 1e-6);
  });
  assert.ok(checked, 'the hold phase was inspected');
  assert.ok(metrics.holdErrors.r.length > 20);
  assert.ok(Math.max(...metrics.holdErrors.r) <= TOUCH_TOLERANCE, `worst miss during the hold ${Math.max(...metrics.holdErrors.r)}`);
});

test('fold the arms: both hands settle on the far side with the arms stacked, not interpenetrating', async () => {
  const samples = [];
  const { metrics } = await runScene('cross', (t, { puppet }) => {
    const { l, r } = puppet.arms;
    if (l.status.phase === 'hold' && r.status.phase === 'hold') {
      samples.push({
        l: bonePosition(puppet, 'hand_l'), r: bonePosition(puppet, 'hand_r'),
        elbowL: bonePosition(puppet, 'forearm_l'), elbowR: bonePosition(puppet, 'forearm_r'),
        errL: l.status.error, errR: r.status.error, chest: bonePosition(puppet, 'spine2'),
        overlap: Math.max(armPenetration(puppet, 'l', { ignore: ['hand_l~forearm_r', 'hand_l~upperarm_r', 'hand_l~hand_r', 'forearm_l~forearm_r', 'forearm_l~hand_r', 'forearm_l~upperarm_r'] }).depth,
          armPenetration(puppet, 'r', { ignore: ['hand_r~chest', 'hand_r~belly', 'forearm_r~chest', 'forearm_r~belly', 'hand_r~forearm_l', 'hand_r~upperarm_l', 'forearm_r~forearm_l', 'hand_r~hand_l', 'forearm_r~hand_l', 'forearm_r~upperarm_l'] }).depth),
      });
    }
  });
  assert.ok(samples.length > 20, 'both arms held the fold');
  const last = samples[samples.length - 1];
  assert.ok(last.r.x > last.chest.x + 0.01, 'right hand is on the left side of the chest');
  assert.ok(last.l.x < last.chest.x - 0.01, 'left hand is on the right side');
  assert.ok(last.l.z > last.chest.z + 0.03 && last.r.z > last.chest.z + 0.03, 'both hands are in front of the chest, not inside it');
  assert.ok(last.elbowL.x > 0.05 && last.elbowR.x < -0.05, 'elbows stay at the sides');
  assert.ok(last.errR < 0.04 && last.errL < 0.04, `hands within 4 % of their targets (L ${last.errL.toFixed(3)}, R ${last.errR.toFixed(3)})`);
  assert.ok(last.overlap < 0.004, `arms clear of head/pelvis/legs while folded (${last.overlap})`);
  // The fold is steady: the hands do not wander while it is held.
  const tail = samples.slice(-15);
  for (const sample of tail) assert.ok(sample.l.distanceTo(last.l) < 0.004 && sample.r.distanceTo(last.r) < 0.004, 'steady hold');
  assert.ok(metrics.maxStep <= MAX_STEP);
});

test('word sync: the shrug peaks on "know", not before the sentence gets there', async () => {
  const trace = [];
  const { stage, start, puppet } = await runScene('shrug', (t, { puppet: p }) => trace.push({ t, raise: p.value('shoulder_l.raise'), elbow: p.value('elbow_l.bend'), palm: p.value('wrist_l.twist') }));
  const word = stage.words.find((entry) => entry.text === 'know');
  const wordTime = word.time - start;
  const rest = puppet.rest[CHANNEL_INDEX['shoulder_l.raise']];
  const peak = trace.reduce((best, sample) => (sample.raise > best.raise ? sample : best), trace[0]);
  assert.ok(peak.raise > 24, `shoulders rose to ${peak.raise.toFixed(1)} deg`);
  const arrival = trace.find((sample) => sample.raise >= rest + 0.9 * (26 - rest));
  assert.ok(arrival.t >= wordTime - 0.05 && arrival.t <= word.endTime - start + 0.05, `shrug arrived at ${arrival.t.toFixed(2)} s, "know" is spoken ${wordTime.toFixed(2)}-${(word.endTime - start).toFixed(2)} s`);
  const early = trace.filter((sample) => sample.t < wordTime - 0.55);
  assert.ok(early.every((sample) => Math.abs(sample.raise - rest) < 1.5), 'nothing moves before the lead-in to the word');
  const atPeak = trace.find((sample) => sample.t >= arrival.t + 0.2);
  assert.ok(atPeak.elbow > 70 && atPeak.palm > 70, 'elbows bend and palms turn up with the shrug');
  const late = trace[trace.length - 1];
  assert.ok(Math.abs(late.raise - rest) < 0.01, 'shoulders are back down afterwards');
});

test('timed sequence: the wave hits its keyframes at the requested times', async () => {
  const trace = [];
  await runScene('hello', (t, { puppet }) => trace.push({ t, twist: puppet.timeline.pos[CHANNEL_INDEX['arm_r.twist']], out: puppet.timeline.pos[CHANNEL_INDEX['arm_r.out']] }));
  const at = (time) => trace.reduce((best, sample) => (Math.abs(sample.t - time) < Math.abs(best.t - time) ? sample : best), trace[0]);
  // Keyframes in the payload: twist -100 @0.5 (+0.2 travel), -60 @0.72, -100 @0.94, -60 @1.16, -80 @1.38.
  // The speed governor may stretch a stroke, so check the direction of travel at each keyframe time and the extremes reached.
  assert.ok(at(0.45).out > 70, 'arm is raised by 0.45 s');
  const window = trace.filter((sample) => sample.t > 0.5 && sample.t < 1.7).map((sample) => sample.twist);
  assert.ok(Math.min(...window) < -92 && Math.max(...window) > -68, `forearm rocks between ${Math.min(...window).toFixed(0)} and ${Math.max(...window).toFixed(0)} deg`);
  assert.ok(at(0.72).twist < at(0.94).twist - 15, 'first swing out is followed by a swing back');
  assert.ok(at(1.16).twist < at(1.38).twist - 15, 'and again');
  let reversals = 0; let direction = 0;
  for (let i = 1; i < trace.length; i += 1) {
    if (trace[i].t < 0.4 || trace[i].t > 1.8) continue;
    const delta = trace[i].twist - trace[i - 1].twist;
    if (Math.abs(delta) < 0.5) continue;                       // ignore the slow frames around each turning point
    if (direction !== 0 && Math.sign(delta) !== direction) reversals += 1;
    direction = Math.sign(delta);
  }
  assert.ok(reversals >= 3 && reversals <= 5, `${reversals} direction changes in the wave`);
});

test('"keep" holds survive across beats until something releases them', async () => {
  const { puppet } = await makePuppet();
  simulate(puppet, 0.5);
  const stage = new TestStage(puppet, speak);
  stage.perform([{ say: 'Watch this.', motions: [{ part: 'arm_l', forward: 90, hold: 'keep' }, { part: 'head', turn: 30, hold: 'beat' }] }]);
  simulate(puppet, 1.5, null, stage.performer);
  assert.ok(puppet.value('arm_l.forward') > 85, 'arm still raised after the beat');
  assert.ok(Math.abs(puppet.value('head.turn')) < 1, '"beat" hold was released when the sentence ended');
  stage.perform([{ say: 'Still up.' }]);
  assert.ok(puppet.value('arm_l.forward') > 85);
  stage.perform([{ say: 'And down.', motions: [{ part: 'all' }] }]);
  simulate(puppet, 2, null, stage.performer);
  assert.ok(Math.abs(puppet.value('arm_l.forward') - puppet.rest[CHANNEL_INDEX['arm_l.forward']]) < 0.5, 'released by {"part":"all"}');
});

test('releasing between two frames also catches moves that came due since the last frame', async () => {
  // A keyframe that is due after the last rendered frame but before a release (end of the
  // sentence, Stop) has not taken its channel yet. It must not slip through and keep the joint.
  for (const release of ['beat-end', 'stop']) {
    const { puppet } = await makePuppet();
    const twist = CHANNEL_INDEX['arm_r.twist'];
    simulate(puppet, 0.5);
    const t0 = puppet.now;
    puppet.scheduleMove({ channel: twist, target: -100, start: t0, dur: 0.2, hold: 'beat', owner: 'b0:beat:0' });
    puppet.scheduleMove({ channel: twist, target: -60, start: t0 + 0.31, dur: 0.2, hold: 'beat', owner: 'b0:beat:1' });    // due 10 ms after the next frame
    puppet.scheduleMove({ channel: twist, target: -100, start: t0 + 0.6, dur: 0.2, hold: 'beat', owner: 'b0:beat:2' });   // still in the future
    simulate(puppet, 0.3);
    assert.equal(puppet.timeline.owner[twist], 'b0:beat:0');
    const now = puppet.now + 0.02;                                                         // between two frames
    if (release === 'stop') puppet.releaseAll(now);
    else puppet.releaseOwners((owner) => typeof owner === 'string' && owner.startsWith('b0:beat:'), now);
    simulate(puppet, 2);
    assert.equal(puppet.timeline.owner[twist], null, `${release}: nothing holds the joint`);
    assert.ok(Math.abs(puppet.timeline.pos[twist] - puppet.rest[twist]) < 0.01, `${release}: the arm is back at rest (${puppet.timeline.pos[twist].toFixed(1)})`);
    assert.equal(puppet.busy, false, release);
  }
});

test('hips move, feet stay: crouch and sway bend the knees instead of sliding the feet', async () => {
  const { puppet } = await makePuppet();
  simulate(puppet, 0.5);
  const foot = { l: bonePosition(puppet, 'foot_l'), r: bonePosition(puppet, 'foot_r') };
  const hips = bonePosition(puppet, 'hips');
  const knee = () => puppet.joints.decomposeBone(puppet.rig.index.leg_l, puppet.rig.q[puppet.rig.index.leg_l])[0];
  const standing = knee();
  puppet.scheduleMove({ channel: 'hips.y', target: -0.1, start: puppet.now, hold: 'keep', owner: 'x' });
  puppet.scheduleMove({ channel: 'hips.x', target: 0.04, start: puppet.now, hold: 'keep', owner: 'x' });
  puppet.scheduleMove({ channel: 'hips.turn', target: 20, start: puppet.now, hold: 'keep', owner: 'x' });
  let slip = 0;
  simulate(puppet, 2, () => { for (const side of ['l', 'r']) slip = Math.max(slip, bonePosition(puppet, `foot_${side}`).distanceTo(foot[side])); });
  assert.ok(slip < 1e-6, `feet moved ${slip}`);
  assert.ok(hips.y - bonePosition(puppet, 'hips').y > 0.08, 'hips dropped');
  assert.ok(knee() > standing + 40, `knees bent to take it up (${knee().toFixed(0)} deg)`);
  // A leg the model drives directly is lifted off its plant.
  puppet.scheduleMove({ channel: 'leg_r.forward', target: 60, start: puppet.now, hold: 'keep', owner: 'y' });
  simulate(puppet, 1.5);
  assert.ok(bonePosition(puppet, 'foot_r').distanceTo(foot.r) > 0.1, 'driven leg leaves the floor');
  assert.ok(bonePosition(puppet, 'foot_l').distanceTo(foot.l) < 1e-6, 'the other foot stays planted');
});

test('an interrupted move blends into the next one without a velocity jump', async () => {
  const { puppet } = await makePuppet();
  simulate(puppet, 0.5);
  const index = CHANNEL_INDEX['head.turn'];
  puppet.scheduleMove({ channel: 'head.turn', target: 60, start: puppet.now, dur: 0.6, hold: 'keep', owner: 'a' });
  const values = [];
  simulate(puppet, 0.3, () => values.push(puppet.timeline.pos[index]));
  puppet.scheduleMove({ channel: 'head.turn', target: -60, start: puppet.now, dur: 0.6, hold: 'keep', owner: 'b' });   // interrupt mid-flight
  simulate(puppet, 1.0, () => values.push(puppet.timeline.pos[index]));
  let worstJerk = 0;                 // largest frame-to-frame acceleration
  for (let i = 2; i < values.length; i += 1) {
    const acceleration = (values[i] - 2 * values[i - 1] + values[i - 2]) * FPS * FPS;
    worstJerk = Math.max(worstJerk, Math.abs(acceleration));
  }
  assert.ok(Math.abs(values[values.length - 1] + 60) < 0.01, 'ends on the new target');
  // A 120 degree minimum-jerk stroke in 0.6 s peaks near 1900 deg/s^2; an abrupt
  // velocity change of the same size within one frame would be ~12000.
  assert.ok(worstJerk < 3500, `acceleration stays bounded through the interruption (${worstJerk.toFixed(0)} deg/s^2)`);
  const velocities = values.slice(1).map((value, i) => (value - values[i]) * FPS);
  const peak = Math.max(...velocities.map(Math.abs));
  assert.ok(peak <= 480 * 1.05, `peak speed ${peak.toFixed(0)} deg/s respects the head's mocap-derived pace limit`);
});

test('the speed governor stretches moves the model asks to do impossibly fast', async () => {
  const { puppet } = await makePuppet();
  simulate(puppet, 0.5);
  const index = CHANNEL_INDEX['arm_l.forward'];
  puppet.scheduleMove({ channel: 'arm_l.forward', target: 170, start: puppet.now, dur: 0.05, hold: 'keep', owner: 'a' });
  let peak = 0; let previous = puppet.timeline.pos[index];
  simulate(puppet, 2, () => { peak = Math.max(peak, Math.abs(puppet.timeline.pos[index] - previous) * FPS); previous = puppet.timeline.pos[index]; });
  assert.ok(Math.abs(previous - 170) < 0.01);
  assert.ok(peak < 2 * puppet.paceTable[index] * 1.05, `peak ${peak.toFixed(0)} deg/s is capped at twice the default pace (${puppet.paceTable[index]})`);
});

test('whatever is sent and whenever it is interrupted, the puppet ends up relaxed and never breaks a limit', async () => {
  // Beats are started, ended and cancelled at arbitrary moments (not aligned to
  // frames), the way speech and the user's Stop button cut into a performance.
  const { BeatPerformer } = await import('../core/performer.js');
  const { normalizePerformance } = await import('../core/protocol.js');
  const pool = [
    ...DEMO_SCENES.flatMap((scene) => scene.reply.beats),
    { say: 'Clap now.', motions: [{ part: 'hands', reach: 'hand', hold: 'beat' }, { part: 'head', nod: 12, repeat: 3, dur: 0.15 }] },
    { say: 'Keep this up there.', motions: [{ part: 'arm_l', forward: 150, hold: 'keep' }, { part: 'hand_r', reach: 'ear', hold: 'keep' }, { part: 'hips', y: -0.1, turn: 20, hold: 'keep' }] },
    { say: 'Too fast and too far.', motions: [{ part: 'arms', out: 999, dur: 0.01, repeat: 12, alt: true }, { part: 'leg_r', forward: 100, on: 'far' }, { part: 'hand_l', reach: { x: 0.5, y: 1.2, z: -0.4 }, on: 'fast' }] },
    { motions: [{ part: 'hand_l', reach: 'nose', at: 0.1, dur: 0.2, hold: 0.1 }, { part: 'hand_l', reach: 'hip', at: 0.3 }, { part: 'hand_r', reach: 'elbow_l', at: 0.2 }, { part: 'body', turn: 170, at: 0.1 }], wait: 0.5 },
  ];
  let state = Number(process.env.PUPPET_FUZZ_SEED) || 12345;
  const random = () => { state = (state * 1103515245 + 12345) & 0x7fffffff; return state / 0x7fffffff; };
  const { puppet } = await makePuppet();
  simulate(puppet, 1);
  const relaxed = snapshotPose(puppet);
  const performer = new BeatPerformer({ puppet, face: { setExpression: () => {}, blink: () => {} } });
  let id = 0; let frames = 0;
  const frame = () => {
    frames += 1;
    for (const quat of puppet.rig.q) assert.ok(Number.isFinite(quat.x + quat.y + quat.z + quat.w) && Math.abs(quat.length() - 1) < 1e-6, 'finite unit rotations');
    for (const channel of CHANNELS) assert.ok(puppet.values[channel.index] >= channel.min - 1e-9 && puppet.values[channel.index] <= channel.max + 1e-9, `${channel.id} within limits`);
  };
  const onlyKeeps = (label) => {
    const owners = [...puppet.timeline.owner, puppet.arms.l.goal?.owner ?? null, puppet.arms.r.goal?.owner ?? null].filter((owner) => owner !== null);
    assert.deepEqual(owners.filter((owner) => !/:keep:/.test(owner)), [], `${label}: nothing but "keep" holds outlives its beat`);
    assert.equal(puppet.timeline.queue.length, 0, `${label}: no move is still waiting to start`);
  };
  for (let round = 0; round < 60; round += 1) {
    const beat = normalizePerformance(pool[Math.floor(random() * pool.length)])[0];
    const start = puppet.now + random() / FPS;                       // between two frames
    performer.begin(beat, id, start);
    if (beat.say) {
      const speech = speak(beat.say);
      performer.speech(id, { start: 0, end: beat.say.length }, speech.words.map((word) => ({ time: word.start, endTime: word.end })), start);
    }
    // Half of the time the interruption falls just after a keyframe came due,
    // before the next frame has seen it.
    const keyframes = beat.motions.map((motion) => motion.at?.t).filter((t) => t > 0);
    let when;
    if (keyframes.length && random() < 0.5) {
      const due = start + keyframes[Math.floor(random() * keyframes.length)] + 0.002;
      simulate(puppet, Math.max(0, Math.floor((due - puppet.now) * FPS) / FPS), frame, performer);
      when = Math.max(due, puppet.now + 1e-4);
    } else {
      simulate(puppet, 0.05 + random() * 2.2, frame, performer);
      when = puppet.now + random() / FPS;
    }
    const dice = random();
    if (dice < 0.3) performer.cancel(when);                          // Stop pressed
    else if (dice < 0.9) performer.end(id, when);                    // the sentence ended
    /* else: the next beat starts on top of this one */
    id += 1;
    if (performer.beats.size === 0 && random() < 0.5) { simulate(puppet, 5, frame, performer); onlyKeeps(`after round ${round}`); }
  }
  // Every sentence is over: only "keep" holds may still own a joint or an arm.
  for (let k = 0; k < id; k += 1) performer.end(k, puppet.now + random() / FPS);
  simulate(puppet, 12, frame, performer);
  onlyKeeps('at the end');
  // Stop: everything lets go.
  performer.cancel(puppet.now + 0.01);
  simulate(puppet, 4, frame, performer);
  assert.ok(frames > 1500);
  assert.equal(puppet.busy, false, 'nothing is pending or held');
  assert.deepEqual(puppet.getStatus().heldChannels, []);
  assert.deepEqual([puppet.arms.l.status.phase, puppet.arms.r.status.phase], ['idle', 'idle']);
  const after = snapshotPose(puppet);
  for (let i = 0; i < after.length; i += 1) assert.ok(relaxed[i].angleTo(after[i]) * DEG < 0.5, `${puppet.rig.keys[i]} is back in the relaxed pose (${(relaxed[i].angleTo(after[i]) * DEG).toFixed(2)} deg off)`);
});
