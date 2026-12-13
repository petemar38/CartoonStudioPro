// Body motion for the avatar.
//
// ProceduralMotion keeps its original role (idle life: breathing, weight
// shift, gaze, blinks, small talking gestures) but now expresses all of it as
// offsets on the puppet's joint channels and lets the PuppetController do the
// posing. Whatever the LLM drives through the puppet protocol is layered on
// top; idle motion on a joint fades while a directive holds that joint.
//
// Idle rhythm and amplitudes come from the "Breathing Idle" mocap clip
// (renderer/puppet/mocap-profile.js), scaled down to a calm level and by the
// user's "Body motion" slider.
import * as THREE from 'three';
import { clamp, VISEME_WEIGHT_TABLE } from './visemes.js';
import { PuppetController } from './puppet/puppet.js';
import { CHANNEL_INDEX, CHANNEL_COUNT } from '../core/puppet-spec.js';
import mocapProfile from './puppet/mocap-profile.js';

/** Fraction of the mocap idle amplitude used at "Body motion" = 100 %. */
const BREATH_SCALE = 0.6;
const SWAY_SCALE = 0.4;
const C = CHANNEL_INDEX;
const TWO_PI = Math.PI * 2;

/**
 * A small seeded random source (mulberry32): same seed, same sequence, on every
 * machine. The bake uses it so idle blinks, gaze and gestures are reproducible.
 */
export function seededRandom(seed = 1) {
  let state = (Number(seed) >>> 0) || 1;
  return () => {
    state = (state + 0x6D2B79F5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function finiteOr(value, fallback) {
  const number = Number(value);
  return Number.isFinite(number) ? number : fallback;
}

/** Expand "arm.out" style profile keys to channel indices (both sides when sided). */
function channelsFor(key) {
  if (key in C) return [C[key]];
  const [part, dof] = key.split('.');
  return ['l', 'r'].map((side) => C[`${part}_${side}.${dof}`]).filter((index) => index !== undefined);
}

export class ProceduralMotion {
  /**
   * @param root     the loaded FBX root, still in its rest pose
   * @param options  { mesh, profile, random } passed on to PuppetController;
   *                 random is a () => [0,1) source for idle timing (default Math.random)
   */
  constructor(root, options = {}) {
    this.puppet = new PuppetController(root, options);
    this.profile = options.profile || mocapProfile;
    this.random = typeof options.random === 'function' ? options.random : Math.random;
    this.bones = new Map();
    root.traverse((node) => { if (node.isBone) this.bones.set(node.name, node); });
    this.offsetQuaternion = new THREE.Quaternion();
    this.offsetEuler = new THREE.Euler();
    this.idle = new Float64Array(CHANNEL_COUNT);

    const height = this.puppet.height;
    const expand = (table, scale) => Object.entries(table || {}).flatMap(([key, amplitude]) => channelsFor(key).map((index) => ({
      index, amplitude: amplitude * scale * (/^hips\.[xyz]$/.test(key) ? 1 / height : 1),
    })));
    this.breath = { hz: this.profile?.breathing?.hz || 0.4, channels: expand(this.profile?.breathing?.channels, BREATH_SCALE) };
    this.sway = { hz: this.profile?.sway?.hz || 0.2, channels: expand(this.profile?.sway?.channels, SWAY_SCALE) };
    this.breathPhase = 0;
    this.swayPhase = this.random() * TWO_PI;

    this.nextBlink = this.between(1.2, 3.2);
    this.blinkElapsed = -1;
    this.nextGaze = 0;
    this.gazeTarget = { x: 0, y: 0 };
    this.gaze = { x: 0, y: 0 };
    this.nextGesture = 2;
    this.gesture = 0;
    this.gestureTarget = 0;
    this.speakingLevel = 0;
    this.energy = 1;
    this.thinking = 0;
    this.clock = 0;
  }

  between(min, max) {
    return min + this.random() * (max - min);
  }

  /** Legacy hook: rotate a bone by Euler radians in its parent's frame. */
  apply(name, x = 0, y = 0, z = 0) {
    const bone = this.bones.get(name);
    if (!bone) return;
    this.offsetEuler.set(x, y, z);
    this.offsetQuaternion.setFromEuler(this.offsetEuler);
    bone.quaternion.premultiply(this.offsetQuaternion);
  }

  /** Blink now (used by puppet directives). */
  blink() {
    if (this.blinkElapsed < 0) this.blinkElapsed = 0;
  }

  /**
   * @param dt     seconds since the last frame (clamped by the caller)
   * @param time   accumulated animation time (drives idle phases)
   * @param input  { speaking, viseme, expression, motionAmount, clock?, thinking?, energy? }
   *               clock: wall-clock seconds for scheduled puppet moves (defaults to `time`)
   */
  update(dt, time, input, neural = null) {
    const amount = clamp(input.motionAmount ?? 0.8, 0, 1.5);
    const speech = VISEME_WEIGHT_TABLE[input.viseme]?.mouthOpen || 0;
    const speaking = input.speaking ? 1 : 0;
    const expression = input.expression || 'neutral';
    const energyTarget = clamp(finiteOr(input.energy, 1), 0.2, 1);
    this.energy += (energyTarget - this.energy) * (1 - Math.exp(-dt * 0.8));
    this.thinking += ((input.thinking ? 1 : 0) - this.thinking) * (1 - Math.exp(-dt * 3));
    this.speakingLevel += (speaking - this.speakingLevel) * (1 - Math.exp(-dt * 5));
    const drowsy = 1 - this.energy;
    const { puppet, idle } = this;

    // ---- blink -----------------------------------------------------------------
    this.nextBlink -= dt;
    if (this.blinkElapsed < 0 && this.nextBlink <= 0) this.blinkElapsed = 0;
    let blink = 0;
    if (this.blinkElapsed >= 0) {
      this.blinkElapsed += dt;
      const progress = this.blinkElapsed / (0.16 + 0.2 * drowsy);
      blink = Math.sin(Math.min(1, progress) * Math.PI);
      if (progress >= 1) {
        this.blinkElapsed = -1;
        this.nextBlink = this.between(2.1, 5.4);
        blink = 0;
      }
    }

    // ---- gaze ------------------------------------------------------------------
    this.nextGaze -= dt;
    if (this.nextGaze <= 0) {
      this.gazeTarget.x = this.between(-0.65, 0.65);
      this.gazeTarget.y = this.between(-0.3, 0.35);
      this.nextGaze = this.between(1.8, 4.6);
    }
    const gazeDamping = 1 - Math.exp(-dt * 3.8);
    // While the model is reasoning Cornelius looks up and away, like someone thinking.
    const targetX = this.gazeTarget.x * (1 - this.thinking) + 0.45 * this.thinking;
    const targetY = this.gazeTarget.y * (1 - this.thinking) - 0.55 * this.thinking;
    this.gaze.x += (targetX - this.gaze.x) * gazeDamping;
    this.gaze.y += (targetY - this.gaze.y) * gazeDamping;

    // ---- small conversational gesture -----------------------------------------
    this.nextGesture -= dt;
    if (this.nextGesture <= 0) {
      this.gestureTarget = this.between(-1, 1) * (speaking ? 1 : 0.3);
      this.nextGesture = this.between(speaking ? 1.4 : 4, speaking ? 3.4 : 8);
    }
    this.gesture += (this.gestureTarget - this.gesture) * (1 - Math.exp(-dt * 2.2));

    let gazeX = this.gaze.x;
    let gazeY = this.gaze.y;
    if (neural) {
      gazeX = clamp(finiteOr(neural.gazeX, gazeX), -1, 1);
      gazeY = clamp(finiteOr(neural.gazeY, gazeY), -1, 1);
      blink = clamp(finiteOr(neural.blink, blink));
    }

    // ---- idle offsets on the joint channels ------------------------------------
    idle.fill(0);
    this.breathPhase += dt * TWO_PI * this.breath.hz * (1 - 0.3 * drowsy);
    this.swayPhase += dt * TWO_PI * this.sway.hz;
    const breath = Math.sin(this.breathPhase);
    const breathGain = amount * (1 + 0.5 * drowsy);
    for (const { index, amplitude } of this.breath.channels) idle[index] += amplitude * breath * breathGain;
    // Weight shift, slowly varying in size so it never reads as a loop.
    const sway = Math.sin(this.swayPhase) * (0.65 + 0.35 * Math.sin(this.swayPhase * 0.37 + 1.3));
    for (const { index, amplitude } of this.sway.channels) idle[index] += amplitude * sway * amount;

    const nod = Math.sin(time * 6.2) * speech * speaking;
    const gesture = this.gesture * this.speakingLevel + this.gesture * 0.3 * (1 - this.speakingLevel);
    idle[C['head.turn']] += (gazeX * 15 + Math.sin(time * 0.7) * 0.7) * amount;
    idle[C['head.nod']] += (gazeY * 7.4 + nod * 1.4) * amount + 16 * drowsy;
    idle[C['head.tilt']] += -gesture * 1.0 * amount + 4 * this.thinking;
    idle[C['torso.lean']] += gesture * 1.0 * amount;
    idle[C['torso.bend']] += 6 * drowsy;
    for (const [side, sign] of [['l', 1], ['r', -1]]) {
      idle[C[`arm_${side}.forward`]] += (sign * gesture * 3 + speech * 1.2 * this.speakingLevel) * amount;
      idle[C[`arm_${side}.out`]] += gesture * 2.5 * amount;
      idle[C[`elbow_${side}.bend`]] += (3.5 * this.speakingLevel + sign * gesture * 4.5) * amount;
      idle[C[`wrist_${side}.bend`]] += sign * gesture * 3 * amount;
      idle[C[`wrist_${side}.twist`]] += Math.sin(time * 2.1) * 1.5 * amount;
      idle[C[`shoulder_${side}.forward`]] += 4 * drowsy;
    }
    // Expression posture (same cues as before, expressed on channels).
    if (expression === 'curious') idle[C['head.tilt']] += -7 * amount;
    else if (expression === 'skeptical') idle[C['head.tilt']] += 4.3 * amount;
    else if (expression === 'surprised') { idle[C['torso.bend']] += -2.6 * amount; idle[C['head.nod']] += -2.6 * amount; }
    else if (expression === 'focused') idle[C['head.nod']] += 5.2 * amount;
    // A neural adapter's posture, in degrees on the same channels (renderer/neural-controller.js).
    if (neural?.channels && typeof neural.channels === 'object') {
      for (const [id, value] of Object.entries(neural.channels)) {
        const index = C[id];
        if (index !== undefined) idle[index] += clamp(Number(value) || 0, -15, 15) * amount;
      }
    }

    // ---- pose --------------------------------------------------------------------
    this.clock = Number.isFinite(input.clock) ? input.clock : time;
    puppet.idle.set(idle);
    puppet.update(dt, this.clock);

    if (neural?.boneOffsets && typeof neural.boneOffsets === 'object') {
      for (const [name, offset] of Object.entries(neural.boneOffsets)) {
        this.apply(
          name,
          clamp(Number(offset?.x) || 0, -0.6, 0.6),
          clamp(Number(offset?.y) || 0, -0.6, 0.6),
          clamp(Number(offset?.z) || 0, -0.6, 0.6),
        );
      }
    }

    // Eyes the LLM is steering override the idle gaze; eyelids likewise.
    const lookDrive = Math.max(puppet.timeline.drive[C['eyes.x']], puppet.timeline.drive[C['eyes.y']]);
    if (lookDrive > 0) {
      gazeX += (puppet.timeline.pos[C['eyes.x']] - gazeX) * lookDrive;
      gazeY += (-puppet.timeline.pos[C['eyes.y']] - gazeY) * lookDrive;     // channel: up is positive; face: down is positive
    }
    blink = Math.max(blink, puppet.timeline.pos[C['eyes.closed']], 0.55 * drowsy);

    return { blink, gazeX, gazeY };
  }
}
