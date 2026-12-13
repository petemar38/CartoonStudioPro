// PuppetController: evaluates the joint channels, plants the feet, runs hand
// reaches and self-collision avoidance, and writes the result to the bones.
//
// Layers, bottom to top:
//   relaxed pose (mocap-derived, or the current stance) + idle offsets supplied by the caller
//   -> scheduled channel moves (timeline.js)
//   -> locomotion layer: per-frame channel offsets supplied by the caller (gait, swinging feet)
//   -> leg IK that keeps the feet planted while the hips move, or puts them where locomotion wants them
//   -> arm reach goals (IK) and collision correction (arm.js)
import * as THREE from 'three';
import { Rig } from './rig.js';
import { JointModel, CHANNELS, CHANNEL_INDEX, CHANNEL_COUNT } from './joints.js';
import { BodyModel } from './body.js';
import { ChannelTimeline } from './timeline.js';
import { TwoBoneChain } from './ik.js';
import { ArmController } from './arm.js';
import mocapProfile from './mocap-profile.js';

const SIDES = ['l', 'r'];
const DEG = Math.PI / 180;

/**
 * Peak-velocity ceilings (units per second) that set the default pace of a
 * move. Groups with fast strokes in the supplied clips use the fastest stroke
 * measured there; the clips contain no fast arm/shoulder/torso/hip gestures, so
 * those groups use the floor value instead of the (slow) measured one.
 */
const PACE_FLOOR = { head: 300, neck: 300, torso: 150, hips: 90, body: 140, shoulder: 120, arm: 300, elbow: 300, wrist: 250, leg: 200, knee: 300, foot: 300 };
const UNIT_PACE = { 'hand.curl': 5, 'eyes.x': 8, 'eyes.y': 8, 'eyes.closed': 12, 'hips.x': 0.25, 'hips.y': 0.25, 'hips.z': 0.25 };

function buildPace(profile) {
  const measured = profile?.strokes?.fastestPeakDegPerSec || {};
  return CHANNELS.map((channel) => {
    const [part, dof] = channel.id.split('.');
    const group = part.replace(/_[lr]$/, '');
    const unit = UNIT_PACE[`${group}.${dof}`];
    if (unit) return unit;
    return Math.max(PACE_FLOOR[group] ?? 200, measured[group] ?? 0);
  });
}

function buildRest(profile, height) {
  const rest = new Float64Array(CHANNEL_COUNT);
  const relaxed = profile?.relaxed || {};
  for (const [key, value] of Object.entries(relaxed)) {
    const [part, dof] = key.split('.');
    if (`${part}.${dof}` in CHANNEL_INDEX) {
      // hips.y is measured in model units; the channel is in body heights.
      rest[CHANNEL_INDEX[key]] = key === 'hips.y' ? value / height : value;
    } else {
      for (const side of SIDES) {
        const id = `${part}_${side}.${dof}`;
        if (id in CHANNEL_INDEX) rest[CHANNEL_INDEX[id]] = value;
      }
    }
  }
  for (const channel of CHANNELS) rest[channel.index] = Math.min(channel.max, Math.max(channel.min, rest[channel.index]));
  return rest;
}

/** Reach targets on the far side of the body, per reaching arm (see #solveArms). */
const ACROSS_THE_CHEST = { l: /^(ribs|upperarm|elbow|forearm)_r$/, r: /^(ribs|upperarm|elbow|forearm)_l$/ };
const OTHER_HAND = { l: /^(hand|wrist)_r$/, r: /^(hand|wrist)_l$/ };

/** Owners whose holds belong to the locomotion layer itself (see `layer`). */
export const STAGE_OWNER = 'stage';
/** How fast a leg changes between planted and free (1/s). */
const LEG_MODE_RATE = 9;
/** Share of a leg's full length that foot goals may use; the pelvis sinks rather than lock a knee straight. */
const LEG_REACH_USE = 0.975;

const _q = new THREE.Quaternion();
const _yaw = new THREE.Quaternion();
const _foot = new THREE.Quaternion();
const _pitch = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _w = new THREE.Vector3();
const _knee = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);
const RIGHT = new THREE.Vector3(1, 0, 0);

const isStageOwner = (owner) => typeof owner === 'string' && owner.startsWith(STAGE_OWNER);

export class PuppetController {
  /**
   * @param root   the loaded FBX root (rest pose must not have been changed yet)
   * @param mesh   the character's SkinnedMesh (found under root when omitted)
   * @param fit, face, faceProportions   how the collision body reads this character's skin and face
   *               (see body.js); the defaults are the reference rig's
   */
  constructor(root, { mesh = null, profile = mocapProfile, fit = 'reference', face = 'decal', faceProportions = undefined } = {}) {
    let skinned = mesh;
    if (!skinned) root.traverse((node) => { if (!skinned && node.isSkinnedMesh) skinned = node; });
    this.profile = profile;
    this.rig = new Rig(root);
    this.joints = new JointModel(this.rig, profile?.shares);
    this.body = new BodyModel(this.rig, skinned, { fit, face, faceProportions });
    this.height = this.body.height;
    this.relaxed = buildRest(profile, this.height);          // the standing pose the mocap idle gives
    this.rest = Float64Array.from(this.relaxed);             // what the joints relax to right now (see setStance)
    this.paceTable = buildPace(profile);
    this.timeline = new ChannelTimeline(this.rest, (channel) => this.paceTable[channel]);
    this.values = Float64Array.from(this.rest);
    this.idle = new Float64Array(CHANNEL_COUNT);
    this.idleGain = new Float64Array(CHANNEL_COUNT).fill(1);
    // Locomotion layer: offsets the caller writes every frame (gait arm swing,
    // swinging feet, body yaw while walking). They give way, joint by joint,
    // while a directive from anyone else holds that joint.
    this.layer = new Float64Array(CHANNEL_COUNT);
    this.layerGain = new Float64Array(CHANNEL_COUNT).fill(1);
    this.now = 0;

    const pole = profile?.elbowPole || { out: 0.35, back: 0.05 };
    this.arms = Object.fromEntries(SIDES.map((side) => [side, new ArmController({ rig: this.rig, joints: this.joints, body: this.body, side, pole })]));
    this.armOrder = ['r', 'l'];
    this.reachSequence = 0;

    const { rig } = this;
    this.hips = rig.index.hips;
    this.legs = Object.fromEntries(SIDES.map((side) => {
      const chain = new TwoBoneChain(rig, `upleg_${side}`, `leg_${side}`, `foot_${side}`, this.joints.frames[rig.index[`leg_${side}`]].a1, { minBend: 0.5, maxBend: 135 });
      return [side, {
        chain, sign: rig.side[side],
        upleg: rig.index[`upleg_${side}`], leg: rig.index[`leg_${side}`], foot: rig.index[`foot_${side}`],
        bones: [rig.index[`upleg_${side}`], rig.index[`leg_${side}`], rig.index[`foot_${side}`], rig.index[`toe_${side}`], rig.index[`toeEnd_${side}`]],
        footPos: rig.restWorldPos[rig.index[`foot_${side}`]].clone(),
        footQuat: rig.restWorldQuat[rig.index[`foot_${side}`]].clone(),
        channels: ['leg.forward', 'leg.out', 'leg.twist', 'knee.bend', 'foot.bend', 'foot.turn'].map((name) => CHANNEL_INDEX[name.replace('.', `_${side}.`)]),
        target: new THREE.Vector3(), fk: [new THREE.Quaternion(), new THREE.Quaternion(), new THREE.Quaternion()],
        planted: true, slip: 0,
        // Locomotion: where the ankle should be instead of its rest plant (model space),
        // which way the foot points (radians about the vertical) and its pitch (toes up +).
        goal: { position: new THREE.Vector3(), yaw: 0, pitch: 0, weight: 0 },
        hipRest: rig.restWorldPos[rig.index[`upleg_${side}`]].clone(),
        // 1 = the leg hangs free from the hip (sitting, climbing, in the air) instead of standing on its foot.
        free: 0, freeTarget: 0,
      }];
    }));
    this.curlChannel = { l: CHANNEL_INDEX['hand_l.curl'], r: CHANNEL_INDEX['hand_r.curl'] };
    this.sink = 0;                       // how far the pelvis was lowered for the foot goals this frame (model units)
    this.update(0, 0);
  }

  // ---- scheduling -----------------------------------------------------------

  channelIndex(id) {
    const index = CHANNEL_INDEX[id];
    if (index === undefined) throw new RangeError(`Unknown puppet channel "${id}".`);
    return index;
  }

  /**
   * Schedule a channel move.
   * { channel, target, start, dur?, hold?: seconds|'beat'|'keep', back?, ease?, repeat?, alt?, owner }
   * Returns the time the (first) stroke reaches its target.
   */
  scheduleMove({ channel, target, start, dur = null, hold = 0.5, back = null, ease = 'smooth', repeat = 1, alt = false, owner = null }) {
    const index = typeof channel === 'number' ? channel : this.channelIndex(channel);
    const { timeline } = this;
    const rest = this.rest[index];
    const limit = CHANNELS[index];
    const peak = Math.min(limit.max, Math.max(limit.min, target));
    const amplitude = peak - rest;
    const strokes = Math.max(1, Math.min(12, Math.round(repeat) || 1));
    const first = dur ?? timeline.autoDuration(index, amplitude);
    let time = start;
    if (strokes === 1) {
      timeline.schedule({ time, channel: index, target: peak, dur: first, ease, owner });
      time += first;
    } else {
      const dwell = typeof hold === 'number' && repeat > 1 ? Math.min(hold, 0.25) : 0;
      const swing = dur ?? timeline.autoDuration(index, alt ? 2 * amplitude : amplitude);
      for (let k = 0; k < strokes; k += 1) {
        const stroke = k === 0 ? first : swing;
        const value = alt && k % 2 === 1 ? rest - amplitude : peak;
        timeline.schedule({ time, channel: index, target: value, dur: stroke, ease, owner });
        time += stroke + dwell;
        if (!alt && k < strokes - 1) {
          timeline.schedule({ time, channel: index, target: rest, dur: stroke, ease, owner });
          time += stroke;
        }
      }
    }
    const arrival = start + first;
    if (typeof hold === 'number') {
      const wait = strokes === 1 ? hold : Math.max(0, hold - 0);
      timeline.schedule({ time: time + (strokes === 1 ? wait : 0), channel: index, release: true, dur: back, owner });
    }
    return arrival;
  }

  /**
   * Schedule a hand reach (IK).
   * { side, target, contact?, gap?, curl?, start, dur?, hold?, back?, owner }
   * target: { landmark } | { point: {x,y,z} body coordinates }
   *       | { world: Vector3, normal?: Vector3 }   a point in model space outside the body (a window
   *         edge). Both vectors are kept by reference: move them and the hand follows.
   * curl: finger curl while the hand is there (default: an open hand).
   */
  scheduleReach({ side, target, contact = null, gap = 0, curl = null, start, dur = null, hold = 0.8, back = null, owner = null }) {
    const arm = this.arms[side];
    if (!arm) throw new RangeError(`Unknown arm "${side}".`);
    let resolved;
    if (target.landmark) {
      if (!this.body.landmarks[target.landmark] && !this.body.armLandmarks[target.landmark]) throw new RangeError(`Unknown reach target "${target.landmark}".`);
      if (this.body.armLandmarks[target.landmark]?.side === side) throw new RangeError(`A hand cannot reach its own arm ("${target.landmark}").`);
      resolved = { landmark: target.landmark };
    } else if (target.world) {
      if (!target.world.isVector3 || (target.normal && !target.normal.isVector3)) throw new TypeError('A world reach target needs THREE.Vector3 values.');
      resolved = { world: target.world, normal: target.normal || null };
    } else {
      resolved = { point: this.bodyPointToChest(target.point) };
    }
    // Travel time from the hand's current distance, at an unhurried hand speed.
    const travel = dur ?? 0.7;
    const goal = arm.startReach({ target: resolved, contact, gap, curl, start, dur: Math.max(0.15, travel), hold, back: Math.max(0.15, back ?? Math.max(0.5, travel * 0.9)), owner, order: this.reachSequence += 1 });
    return goal;
  }

  // ---- stance and locomotion ---------------------------------------------------

  /**
   * Change the pose the joints relax to (sitting, bracing, hanging). `pose`
   * maps channel ids to values; every channel it does not name goes back to
   * the standing pose. Joints that nothing holds travel there over `dur`
   * seconds (default: their natural pace); held ones return to it on release.
   */
  setStance(pose = null, time = this.now, dur = null) {
    if (pose) for (const id of Object.keys(pose)) this.channelIndex(id);
    for (const channel of CHANNELS) {
      const wanted = pose && channel.id in pose ? Math.min(channel.max, Math.max(channel.min, Number(pose[channel.id]))) : this.relaxed[channel.index];
      if (this.rest[channel.index] === wanted) continue;
      this.rest[channel.index] = wanted;
      this.timeline.setRest(channel.index, wanted, time, dur);
    }
  }

  /**
   * Put a foot somewhere other than its standing spot.
   * @param side      'l' | 'r'
   * @param position  ankle joint in model space (copied), or null to go back to the standing spot
   * @param options   { yaw: radians the foot points away from +Z, pitch: radians, toes up +, weight: 0..1 }
   */
  setFootGoal(side, position, { yaw = 0, pitch = 0, weight = 1 } = {}) {
    const goal = this.legs[side].goal;
    if (!position) { goal.weight = 0; return; }
    goal.position.copy(position); goal.yaw = yaw; goal.pitch = pitch; goal.weight = Math.min(1, Math.max(0, weight));
  }

  /**
   * Let a leg hang from the hip, posed by its channels alone (true), or stand on its foot again (false).
   * The change is eased over a few frames unless `immediately` is set (a landing: the foot is on the ground now).
   */
  setLegFree(side, free, immediately = false) {
    const leg = this.legs[side];
    leg.freeTarget = free ? 1 : 0;
    if (immediately) leg.free = leg.freeTarget;
  }

  /**
   * Body coordinates -> chest-bone space. Body coordinates: x = toward the
   * character's left, y = height above the floor, z = forward, all in body
   * heights (0..1), measured in the neutral standing pose.
   */
  bodyPointToChest(point) {
    const { rig, body } = this;
    const chest = rig.index.spine2;
    const model = new THREE.Vector3(Number(point.x) || 0, Number(point.y) || 0, Number(point.z) || 0).multiplyScalar(body.height);
    model.y += body.floorY;
    return model.sub(rig.restWorldPos[chest]).applyQuaternion(_q.copy(rig.restWorldQuat[chest]).invert());
  }

  /** Release everything a set of owners holds (moves and reaches). */
  releaseOwners(match, time = this.now, back = null) {
    const test = typeof match === 'function' ? match : (owner) => owner === match;
    this.timeline.releaseOwners(test, time, back);
    for (const side of SIDES) {
      const goal = this.arms[side].goal;
      if (goal && goal.owner !== null && test(goal.owner)) this.arms[side].releaseReach(time, back);
    }
  }

  /** Default travel time (seconds) for moving a channel from rest to `target`. */
  autoDuration(channel, target) {
    const index = typeof channel === 'number' ? channel : this.channelIndex(channel);
    return this.timeline.autoDuration(index, target - this.rest[index]);
  }

  /** Release one part ("head", "arm_l", "hand_r", ...): its channels and, for arms/hands, its reach. */
  releasePart(scope, time = this.now, back = null) {
    const prefix = `${scope}.`;
    const { timeline } = this;
    for (const channel of CHANNELS) {
      if (!channel.id.startsWith(prefix) || timeline.owner[channel.index] === null) continue;
      timeline.schedule({ time, channel: channel.index, release: true, owner: timeline.owner[channel.index], dur: back });
    }
    const side = /^(hand|arm)_([lr])$/.exec(scope)?.[2];
    if (side) this.arms[side].releaseReach(time, back);
  }

  /** Return the whole puppet to its relaxed pose. */
  releaseAll(time = this.now, back = null) {
    this.timeline.releaseAll(time, back);
    for (const side of SIDES) {
      while (this.arms[side].goal && this.arms[side].goal.phase === 'pending') this.arms[side].releaseReach(time, back);
      this.arms[side].releaseReach(time, back);
    }
  }

  get busy() {
    return this.timeline.hasPending() || SIDES.some((side) => this.arms[side].busy) || this.timeline.owner.some((owner) => owner !== null);
  }

  // ---- per-frame evaluation -------------------------------------------------

  /**
   * @param dt   frame time in seconds (used only for smoothing)
   * @param now  puppet clock in seconds; scheduled moves are in this time base
   */
  update(dt, now) {
    const { rig, joints, timeline, values, idle } = this;
    this.now = now;
    timeline.advance(now, dt);

    const { layer, layerGain } = this;
    const giveWay = 1 - Math.exp(-Math.max(0, dt) * 6);
    for (let i = 0; i < CHANNEL_COUNT; i += 1) {
      const gain = 1 - 0.7 * timeline.drive[i];
      this.idleGain[i] = gain;
      const channel = CHANNELS[i];
      // The locomotion layer steps aside for a joint somebody else is directing.
      const owner = timeline.owner[i];
      layerGain[i] += ((owner !== null && !isStageOwner(owner) ? 0 : 1) - layerGain[i]) * giveWay;
      values[i] = Math.min(channel.max, Math.max(channel.min, timeline.pos[i] + idle[i] * gain + layer[i] * layerGain[i]));
    }
    // A reaching hand opens up so the fingertip / palm can make the contact
    // (or closes to the grip its reach asked for).
    for (const side of SIDES) {
      const goal = this.arms[side].goal;
      if (goal && goal.phase !== 'pending') {
        const curl = goal.curl ?? (goal.contactType === 'palm' ? 0.12 : 0.05);
        values[this.curlChannel[side]] += (curl - values[this.curlChannel[side]]) * goal.blend;
      }
    }

    joints.compose(values);
    this.#placeHips();
    rig.updateWorld();
    this.#plantFeet(dt);
    this.#solveArms(now, dt);
    rig.apply();
  }

  #placeHips() {
    const { rig, values, height } = this;
    const C = CHANNEL_INDEX;
    const yaw = values[C['body.turn']] * DEG;
    this.yaw = yaw;
    _yaw.setFromAxisAngle(UP, yaw);
    // Hips rest position, shifted in model axes, then swung round the vertical through the origin.
    _v.copy(rig.restWorldPos[this.hips]);
    _v.x += values[C['hips.x']] * height; _v.y += values[C['hips.y']] * height; _v.z += values[C['hips.z']] * height;
    _v.applyQuaternion(_yaw);
    // Foot goals must stay within reach of the legs: the pelvis sinks as far as
    // the wider-spread leg needs (the dip between two steps of a walk).
    let sink = 0;
    for (const side of SIDES) {
      const leg = this.legs[side];
      if (!(leg.goal.weight > 0)) continue;
      _w.copy(leg.hipRest).sub(rig.restWorldPos[this.hips]).applyQuaternion(_yaw).add(_v);      // hip joint, pelvis rotation aside
      const dx = leg.goal.position.x - _w.x; const dz = leg.goal.position.z - _w.z;
      const reach = leg.chain.maxReach * LEG_REACH_USE;
      const rise = Math.sqrt(Math.max(reach * reach - dx * dx - dz * dz, 0.04 * reach * reach));
      // (A leg that hangs free does not stand on its goal, so it does not pull the pelvis down either.)
      sink = Math.max(sink, (_w.y - (leg.goal.position.y + rise)) * leg.goal.weight * (1 - leg.free));
    }
    this.sink = sink;
    _v.y -= sink;
    // Model space -> hips parent space.
    rig.hipsPos.copy(_v).sub(rig.basePos).applyQuaternion(_q.copy(rig.baseQuat).invert()).multiplyScalar(1 / rig.baseScale);
    // rig.q[hips] currently yields world = D * restWorld; add the yaw in front.
    _q.copy(rig.baseQuat).multiply(rig.q[this.hips]).premultiply(_yaw);
    rig.q[this.hips].copy(rig.baseQuat).invert().multiply(_q);
  }

  #plantFeet(dt) {
    const { rig, joints, timeline, values } = this;
    const hipsTurn = values[CHANNEL_INDEX['hips.turn']] * DEG;
    const ease = 1 - Math.exp(-Math.max(0, dt) * LEG_MODE_RATE);
    for (const side of SIDES) {
      const leg = this.legs[side];
      leg.free += (leg.freeTarget - leg.free) * ease;
      if (Math.abs(leg.freeTarget - leg.free) < 1e-4) leg.free = leg.freeTarget;
      let fkWeight = leg.free;
      for (const channel of leg.channels) fkWeight = Math.max(fkWeight, timeline.drive[channel]);
      leg.planted = fkWeight < 0.5;
      if (fkWeight >= 0.999) { leg.slip = 0; continue; }
      leg.fk[0].copy(rig.q[leg.upleg]); leg.fk[1].copy(rig.q[leg.leg]); leg.fk[2].copy(rig.q[leg.foot]);

      const goal = leg.goal;
      leg.target.copy(leg.footPos).applyQuaternion(_yaw);
      if (goal.weight > 0) leg.target.lerp(goal.position, goal.weight);
      // Knees point where the toes point, opened slightly outward.
      _knee.set(leg.sign * 0.12, 0, 1).applyAxisAngle(UP, this.yaw + hipsTurn * 0.5);
      leg.chain.solve(rig.wp[leg.upleg], leg.target, _knee);
      rig.setWorldQuat(leg.upleg, _q.copy(leg.chain.rootDelta).multiply(rig.restWorldQuat[leg.upleg]));
      joints.boneLocal(leg.leg, leg.chain.bendDegrees, 0, 0, rig.q[leg.leg]);
      rig.wq[leg.leg].copy(rig.wq[leg.upleg]).multiply(rig.q[leg.leg]);
      if (goal.weight > 0) {
        // A stepping foot points where its step put it and rolls from heel to toe.
        let turn = goal.yaw - this.yaw;
        turn -= Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;
        _foot.setFromAxisAngle(UP, this.yaw + turn * goal.weight);
        if (goal.pitch !== 0) _foot.multiply(_pitch.setFromAxisAngle(RIGHT, -goal.pitch * goal.weight));
        rig.setWorldQuat(leg.foot, _q.copy(_foot).multiply(leg.footQuat));
      } else {
        rig.setWorldQuat(leg.foot, _q.copy(_yaw).multiply(leg.footQuat));        // sole stays flat on the floor
      }
      if (fkWeight > 0) {
        rig.q[leg.upleg].slerp(leg.fk[0], fkWeight); rig.q[leg.leg].slerp(leg.fk[1], fkWeight); rig.q[leg.foot].slerp(leg.fk[2], fkWeight);
      }
      for (const i of leg.bones) {
        const parent = rig.parent[i];
        rig.wq[i].copy(rig.wq[parent]).multiply(rig.q[i]);
        rig.wp[i].copy(rig.restPos[i]).applyQuaternion(rig.wq[parent]).add(rig.wp[parent]);
      }
      leg.slip = fkWeight > 0 ? 0 : rig.wp[leg.foot].distanceTo(leg.target);
    }
  }

  #solveArms(now, dt) {
    const { body, joints, arms } = this;
    for (const side of SIDES) arms[side].capture(joints.dof[arms[side].fore * 3 + 1]);

    // 1. Home poses (channels + collision correction). The right arm yields to
    //    nothing, the left arm also avoids the right arm's home pose.
    body.updateCapsules();
    arms.r.solveHome(this.#obstaclesWithout('l'));
    body.updateCapsules();
    arms.l.solveHome(body.capsules);

    // 2. Reaches. Who goes first decides who is the obstacle for whom:
    //    - a hand reaching for the other arm goes after that arm (it follows it);
    //    - otherwise the arm that started reaching first goes first.
    const armTarget = (side) => {
      const landmark = arms[side].goal?.target?.landmark;
      return landmark && body.armLandmarks[landmark] ? landmark : null;
    };
    const active = (side) => { const goal = arms[side].goal; return Boolean(goal && (goal.phase !== 'pending' || goal.previous || now >= goal.start)); };
    if (!active('l') && !active('r')) {
      for (const side of SIDES) arms[side].finish(dt);
      body.updateCapsules();
      return;
    }
    // Arm fold: both hands sent across the chest (to the far ribs, upper arm or
    // elbow). Taken literally the arms would chase each other, and on this
    // character the sleeves are too thick to tuck a hand under the other arm.
    // So the right arm lies across the chest with its hand on the left ribs,
    // and the left arm folds over it with its hand resting on the right forearm.
    const aims = (side, pattern) => pattern[side].test(arms[side].goal?.target?.landmark || '');
    const fold = aims('l', ACROSS_THE_CHEST) && aims('r', ACROSS_THE_CHEST);
    // Hands sent to each other (clap, clasp): taken literally each hand would
    // chase the other one's resting place. They meet palm to palm in front of
    // the chest instead.
    const clasp = aims('l', OTHER_HAND) && aims('r', OTHER_HAND);
    let order;
    if (fold || clasp) order = ['r', 'l'];
    else if (armTarget('l') && !armTarget('r')) order = ['r', 'l'];
    else if (armTarget('r') && !armTarget('l')) order = ['l', 'r'];
    else {
      const rank = (side) => (arms[side].goal ? arms[side].goal.order : 0);
      order = rank('l') < rank('r') ? ['l', 'r'] : ['r', 'l'];
    }
    const override = (side) => (clasp ? `clasp_${side}` : !fold ? null : side === 'r' ? 'ribs_l' : 'fold_r');
    const [first, second] = order;
    body.updateCapsules();
    arms[first].solveGoal(now, dt, this.#obstaclesWithout(second), override(first));
    body.updateCapsules();
    arms[second].solveGoal(now, dt, body.capsules, override(second));
    for (const side of SIDES) arms[side].finish(dt);
    body.updateCapsules();
  }

  #obstaclesWithout(side) {
    const group = `arm_${side}`;
    if (!this.obstacleCache) this.obstacleCache = {};
    if (!this.obstacleCache[side]) this.obstacleCache[side] = this.body.capsules.filter((capsule) => capsule.group !== group);
    return this.obstacleCache[side];
  }

  // ---- introspection --------------------------------------------------------

  /** Value of a channel after idle and limits (what the bones are showing). */
  value(id) { return this.values[this.channelIndex(id)]; }

  /** How strongly a channel is being driven by a directive (0..1). */
  drive(id) { return this.timeline.drive[this.channelIndex(id)]; }

  getStatus() {
    return {
      now: this.now,
      arms: Object.fromEntries(SIDES.map((side) => [side, { ...this.arms[side].status }])),
      feet: Object.fromEntries(SIDES.map((side) => [side, { planted: this.legs[side].planted, slip: this.legs[side].slip, free: this.legs[side].free, goal: this.legs[side].goal.weight }])),
      heldChannels: CHANNELS.filter((channel) => this.timeline.owner[channel.index] !== null).map((channel) => channel.id),
    };
  }
}
