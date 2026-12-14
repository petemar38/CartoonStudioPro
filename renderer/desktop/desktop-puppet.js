// Poses the rig for a frame of the desktop actor (core/desktop-actor.js).
//
// The actor says where things are on the stage, in pixels; this turns that
// into what the puppet understands: a stance (the pose the joints relax to),
// per-frame offsets on the joint channels (body turn, the walk's arm swing and
// counter-rotation, swinging feet), ankle goals for the leg IK and
// world-space hand targets for the arm IK. Whatever the model directs through
// the puppet protocol still plays on top: a wave while he sits, a shrug while
// he walks.
//
// Synchronous and allocation-free per frame; runs inside the render loop.
import * as THREE from 'three';
import { CHANNEL_INDEX } from '../../core/puppet-spec.js';
import { MOVES, STANCES } from '../../core/desktop-spec.js';
import { STAGE_OWNER } from '../puppet/puppet.js';
import mocapProfile from '../puppet/mocap-profile.js';

const SIDES = ['l', 'r'];
const C = CHANNEL_INDEX;
/** Share of the geometric dip between two steps that is taken as a smooth bob (rolling off the toes covers the rest). */
const DIP_SHARE = 0.72;
const ARM_CHANNELS = Object.fromEntries(SIDES.map((side) => [side, ['arm.forward', 'arm.out', 'arm.twist', 'elbow.bend', 'wrist.bend', 'wrist.side', 'wrist.twist'].map((id) => C[id.replace('.', `_${side}.`)])]));
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));
const handOwner = (side) => `${STAGE_OWNER}:hand:${side}`;

export class DesktopPuppet {
  /**
   * @param puppet   PuppetController
   * @param options  { heightPx, profile (mocap profile; its `gait` section gives the swing amplitudes) }
   */
  constructor(puppet, { heightPx = 230, profile = mocapProfile } = {}) {
    this.puppet = puppet;
    this.gait = profile.gait;
    this.active = false;
    this.stance = null;
    this.setHeight(heightPx);
    this.hand = Object.fromEntries(SIDES.map((side) => [side, { point: new THREE.Vector3(), normal: new THREE.Vector3(0, 1, 0), held: false, rest: null, curl: null }]));
    this.lastNow = null;
    this.foot = new THREE.Vector3();
    const { rig } = puppet;
    this.shoulder = Object.fromEntries(SIDES.map((side) => [side, rig.restWorldPos[rig.index[`arm_${side}`]].clone()]));
  }

  /** His height on the stage, in pixels. */
  setHeight(heightPx) {
    this.heightPx = heightPx;
    this.unitsPerPx = this.puppet.body.height / heightPx;
  }

  /**
   * Pose the rig for this frame. Call before puppet.update().
   * @param frame  the actor's frame
   * @param now    puppet clock, seconds
   */
  apply(frame, now) {
    const { puppet } = this;
    const { layer, body } = puppet;
    const k = this.unitsPerPx;
    const dt = this.lastNow === null ? 0 : clamp(now - this.lastNow, 0, 0.1);
    this.lastNow = now;
    this.active = true;

    if (frame.stance !== this.stance) {
      this.stance = frame.stance;
      puppet.setStance(STANCES[frame.stance], now, frame.stanceTime);
    }

    // ---- per-frame channel offsets ---------------------------------------------------
    layer.fill(0);
    layer[C['body.turn']] = frame.yaw;
    // The head stays turned toward the viewer when the body turns away.
    layer[C['head.turn']] = clamp(-frame.yaw * (MOVES.travelHeadTurn / MOVES.travelYaw), -32, 32);
    const { gait } = this;
    const effort = frame.effort; const balance = frame.balance;
    if (frame.lead > 0) {
      // The dip between two steps: lowest when both feet are down and furthest apart, highest as the
      // body passes over the standing leg. Sized from the leg's length and how far the feet are put
      // out, so the legs just reach; the puppet lowers the pelvis further by itself if they still do not.
      const reach = puppet.legs.l.chain.maxReach * 0.975;
      const spread = Math.min(frame.lead * k, 0.95 * reach);
      const dip = (reach - Math.sqrt(reach * reach - spread * spread)) * DIP_SHARE;
      const middle = (1 - gait.duty + 0.5) / 2;                       // of the time both feet are on the ground
      layer[C['hips.y']] -= (dip / body.height) * 0.5 * (1 + Math.cos(4 * Math.PI * (frame.phase - middle)));
    }
    if (effort > 0) {
      // The walk: arms swing against the legs, shoulders against the pelvis, a little lean into it.
      // With his hands on something the shoulders stay nearly square to it.
      const holding = (frame.hands.l.active && !frame.hands.l.soft) || (frame.hands.r.active && !frame.hands.r.soft);
      layer[C['torso.bend']] += frame.backward ? 0 : gait.torsoBend * 0.55 * effort;
      layer[C['torso.turn']] += balance * gait.torsoTurn * (holding ? 0.2 : 0.6) * effort;
      layer[C['hips.turn']] += -balance * gait.pelvisTurn * effort;
      for (const side of SIDES) {
        const forward = (side === 'l' ? -balance : balance);           // an arm is forward while the opposite foot is
        layer[C[`arm_${side}.forward`]] += (forward * gait.armSwing + 0.35 * (gait.armForward - puppet.relaxed[C[`arm_${side}.forward`]])) * effort;
        layer[C[`elbow_${side}.bend`]] += Math.max(0, forward) * gait.elbowSwing * effort;
        layer[C[`shoulder_${side}.forward`]] += forward * 4 * effort;
      }
    }
    if (frame.posture === 'sit') {
      // Swinging feet: the two shins in turn, toes following.
      for (const [side, phase] of [['l', 0], ['r', Math.PI]]) {
        const swing = Math.sin(frame.swing + phase);
        layer[C[`knee_${side}.bend`]] += -MOVES.swingKnee * swing;
        layer[C[`foot_${side}.bend`]] += MOVES.swingFoot * Math.sin(frame.swing + phase + 0.6);
      }
    } else if (frame.posture === 'hang') {
      // Climbing: the legs work against the wall in turn.
      for (const [side, phase] of [['l', 0], ['r', Math.PI]]) {
        const lift = Math.sin(frame.rung + phase);
        layer[C[`leg_${side}.forward`]] += 16 * lift;
        layer[C[`knee_${side}.bend`]] += 20 * lift;
      }
    }

    // ---- where he looks ----------------------------------------------------------------
    this.#look(frame.look, now);

    // ---- feet --------------------------------------------------------------------------
    for (const side of SIDES) {
      const foot = frame.feet[side];
      const leg = puppet.legs[side];
      puppet.setLegFree(side, foot.free, frame.landed);
      this.foot.set(foot.x * k, leg.footPos.y + foot.rise * k, foot.z * k);
      puppet.setFootGoal(side, this.foot, { yaw: foot.yaw, pitch: foot.pitch, weight: 1 });
    }

    // ---- hands -------------------------------------------------------------------------
    const sin = Math.sin(frame.yaw * (Math.PI / 180));
    for (const side of SIDES) {
      const want = frame.hands[side];
      const state = this.hand[side];
      const arm = puppet.arms[side];
      const owner = handOwner(side);
      const mine = Boolean(arm.goal && arm.goal.owner === owner && arm.goal.phase !== 'return' && arm.goal.phase !== 'done');
      if (!want.active) {
        if (mine || state.held) { puppet.releaseOwners(owner, now, 0.4); state.held = false; }
        state.world = false;
        continue;
      }
      if (want.rest) {
        // Resting on his own body: an ordinary landmark reach. A hand that only rests gives way to anything
        // else that wants the arm (the model has him wave while he sits) and comes back when that is over.
        const taken = want.soft && this.#armTaken(side);
        if (mine && state.rest === want.rest) { if (taken) { puppet.releaseOwners(owner, now, 0.3); state.held = false; } continue; }
        if (taken) { state.held = false; continue; }
        state.world = false;
        puppet.scheduleReach({ side, target: { landmark: `${want.rest}_${side}` }, start: now, dur: want.travel, hold: 'keep', back: 0.5, owner });
        state.held = true; state.rest = want.rest;
        continue;
      }
      // Stage -> model: x across, y up from the floor under his feet; depth is his own shoulder line
      // (a window edge is a line into the screen, so each hand takes hold of it straight ahead of its shoulder).
      if (want.world) {
        // A point in his own frame in body heights (x to his left, y up from his soles, z ahead): a prop to take, a place to put it.
        // Moving the target a long way is a new reach (so it takes `travel` seconds); small drift just follows.
        const h = body.height;
        const x = want.world[0] * h; const y = body.floorY + want.world[1] * h; const z = want.world[2] * h;
        const far = !state.world || Math.hypot(x - state.point.x, y - state.point.y, z - state.point.z) > 0.04 * h;
        state.point.set(x, y, z); state.normal.set(0, 1, 0);
        if (mine && !state.rest && state.world && !far) continue;
        puppet.scheduleReach({ side, target: { world: state.point, normal: state.normal }, contact: 'palm', curl: 0.55, start: now, dur: want.travel, hold: 'keep', back: 0.4, owner });
        state.held = true; state.rest = null; state.world = true;
        continue;
      }
      state.world = false;
      const shoulder = this.shoulder[side];
      state.point.set((want.x - frame.x) * k, body.floorY + (frame.y - want.y) * k, -sin * shoulder.x * 0.85 + (want.ny < -0.9 ? 0.02 * body.height : 0));
      state.normal.set(want.nx, -want.ny, 0);
      // (The fingers close and open over a few frames when the grip changes: a fist on the edge, a flat palm on top of it.)
      state.curl = want.grip === null || state.curl === null || !mine ? want.grip : state.curl + (want.grip - state.curl) * (1 - Math.exp(-dt * 14));
      if (mine && !state.rest) { arm.goal.curl = state.curl; continue; }
      // A hand that only rests somewhere gives way to anything else that wants the arm.
      if (want.soft && this.#armTaken(side)) { state.held = false; continue; }
      puppet.scheduleReach({ side, target: { world: state.point, normal: state.normal }, contact: 'palm', curl: state.curl, start: now, dur: want.travel, hold: 'keep', back: 0.4, owner });
      state.held = true; state.rest = null;
    }
  }

  /** Head, torso and eyes toward what he looks at (frame.look, degrees): moves scheduled on the rig's channels, retargeted as he moves. */
  #look(look, now) {
    const { puppet } = this;
    const state = this.lookState || (this.lookState = { on: false, at: -9, turn: 0, nod: 0, eyes: 0, gazeY: 0 });
    const owner = `${STAGE_OWNER}-look`;
    if (!look) {
      if (state.on) { puppet.releaseOwners(owner, now, 0.5); state.on = false; }
      return;
    }
    const moved = Math.abs(look.head - state.turn) > 2 || Math.abs(look.nod - state.nod) > 2 || Math.abs(look.eyes - state.eyes) > 0.08 || Math.abs(look.torso - (state.torso ?? 0)) > 2;
    if (state.on && !moved) return;
    if (state.on && now - state.at < 0.1) return;
    const dur = state.on ? 0.22 : 0.4;
    const move = (channel, target) => puppet.scheduleMove({ channel, target, start: now, dur, hold: 'keep', owner });
    move('head.turn', look.head); move('head.nod', look.nod); move('torso.turn', look.torso); move('eyes.x', look.eyes); move('eyes.y', look.gazeY);
    Object.assign(state, { on: true, at: now, turn: look.head, nod: look.nod, eyes: look.eyes, torso: look.torso, gazeY: look.gazeY });
  }

  /** True while something other than the stage is using this arm (a reach or a joint directive from the model). */
  #armTaken(side) {
    const { puppet } = this;
    const goal = puppet.arms[side].goal;
    if (goal && !(typeof goal.owner === 'string' && goal.owner.startsWith(STAGE_OWNER))) return true;
    const { owner, drive } = puppet.timeline;
    for (const channel of ARM_CHANNELS[side]) if (owner[channel] !== null || drive[channel] > 0.2) return true;
    return false;
  }

  /** Hand the rig back: standing stance, no offsets, feet on their standing spots, hands released. */
  release(now) {
    if (!this.active) return;
    const { puppet } = this;
    this.active = false; this.stance = null; this.lastNow = null;
    puppet.setStance(null, now, 0.4);
    puppet.layer.fill(0);
    this.#look(null, now);
    for (const side of SIDES) {
      puppet.setFootGoal(side, null); puppet.setLegFree(side, false);
      puppet.releaseOwners(handOwner(side), now, 0.4);
      this.hand[side].held = false; this.hand[side].world = false;
    }
  }
}
