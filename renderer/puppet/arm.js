// One arm of the puppet: hand-to-target reaching (IK) and self-collision
// avoidance. The arm normally keeps the pose the joint channels gave it (FK).
// A reach goal takes over shoulder, elbow and wrist while it is active, and the
// collision pass corrects either kind of pose whenever it would intersect the
// body or the other arm.
//
// A reach is solved afresh every frame, but from last frame's elbow direction
// and hand displacement, and every relaxation of those two (the elbow drifting
// to its natural direction, the hand going back to its target) is only taken
// if the resulting pose is clear. A pose that rests against the body therefore
// reproduces itself exactly, at any frame rate: no sinking in and being pushed
// out again, no hunting. tests/ik-collision.test.js holds it to that.
import * as THREE from 'three';
import { TwoBoneChain, naturalElbowPole } from './ik.js';
import { capsulePenetration, sphereCapsuleClearance } from './collision.js';
import { twistAngle } from './joints.js';

const DEG = Math.PI / 180;
export const SKIN_MARGIN = 0.004;
/** A touch counts as made when the contact point is within this distance (model units). */
export const TOUCH_TOLERANCE = 0.005;
/**
 * Arm-against-arm contacts use this fraction of both capsule radii: the
 * character's sleeves are almost as thick as his chest is deep, so two arms can
 * only fold over one another if the sleeves are allowed to squash together.
 */
export const ARM_ON_ARM_SOFTNESS = 0.6;
const SWIVEL_RATE = 420 * DEG;          // fastest the elbow direction may swing (rad/s)
/**
 * Collision corrections are carried from frame to frame (temporal coherence):
 * every frame starts from last frame's correction and then tries to give some
 * of it back (this fraction of it is kept). A give-back that would intersect
 * something is not taken, so a pose that rests against the body stands
 * perfectly still instead of sinking in and being pushed out again.
 */
const CORRECTION_MEMORY = 0.85;
/** Fractions of a held correction that are tried, largest give-back first; a step that works is repeated. */
const GIVE_BACK = [CORRECTION_MEMORY, 0.93, 0.98];
const GIVE_BACK_ROUNDS = 3;
/** Fractions of one frame's elbow swing toward its natural direction that are tried, largest first. */
const ELBOW_STEPS = [1, 0.5, 0.25, 0.125, 0];
/** A held hand this far off its target (body heights) looks for a better way in; it must gain this much to switch. */
const RETRY_MISS = 0.01;
const RETRY_GAIN = 0.8;
/** Penetration (model units, skin margin included) below which a pose counts as clear. */
const CLEAR = 1e-5;
/** Final safety net: arm joints never turn faster than this, whatever the solver decided (rad/s). */
const MAX_JOINT_RATE = 900 * DEG;
const JOINT_SMOOTHING = 0.035;          // seconds; time constant of the output filter
const MAX_SWING_STEP = 0.2;             // elbow displacement per collision pass, in upper-arm lengths
const WRIST_LIMIT = 80 * DEG;
const FOREARM_ROLL_SHARE = 0.7;

const minJerk = (s) => { const t = Math.min(1, Math.max(0, s)); return t * t * t * (10 + t * (-15 + 6 * t)); };
const smoothstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

const _cross = new THREE.Vector3();
function signedAngle(from, to, axis) {
  return Math.atan2(axis.dot(_cross.crossVectors(from, to)), from.dot(to));
}

const _bx = new THREE.Vector3(); const _by = new THREE.Vector3(); const _bz = new THREE.Vector3();
const _bm = new THREE.Matrix4();
/** Rotation whose columns are (primary, secondary made orthogonal, primary x secondary). */
function basisQuaternion(out, primary, secondary) {
  _bx.copy(primary).normalize();
  _by.copy(secondary).addScaledVector(_bx, -secondary.dot(_bx)).normalize();
  _bz.crossVectors(_bx, _by);
  return out.setFromRotationMatrix(_bm.makeBasis(_bx, _by, _bz));
}

export class ArmController {
  constructor({ rig, joints, body, side, pole }) {
    this.rig = rig; this.joints = joints; this.body = body; this.side = side;
    this.sign = rig.side[side];
    this.pole = pole;
    this.chest = rig.index.spine2;
    this.arm = rig.index[`arm_${side}`];
    this.fore = rig.index[`forearm_${side}`];
    this.hand = rig.index[`hand_${side}`];
    this.tip = rig.index[`fingerEnd_${side}`];
    this.chainBones = [this.arm, this.fore, this.hand, rig.index[`finger1_${side}`], rig.index[`finger2_${side}`], rig.index[`finger3_${side}`], this.tip];
    this.chain = new TwoBoneChain(rig, `arm_${side}`, `forearm_${side}`, `hand_${side}`, joints.frames[this.fore].a1, { maxBend: 145 });
    this.group = `arm_${side}`;
    this.capsules = { upper: body.capsuleById[`upperarm_${side}`], fore: body.capsuleById[`forearm_${side}`], hand: body.capsuleById[`hand_${side}`] };
    this.handInfo = body.hands[side];
    // Takes the canonical (fingers, palm normal) basis back to hand-local axes.
    this.handBasisInverse = basisQuaternion(new THREE.Quaternion(), this.handInfo.localDirection, this.handInfo.localPalmNormal).invert();
    this.neutralHandLocal = joints.boneLocal(this.hand, 0, 0, 0, new THREE.Quaternion());

    this.goal = null;
    this.swivel = new THREE.Vector3();          // elbow direction used last frame (model space)
    this.goalTwist = 0;                         // forearm roll chosen by the reach (degrees)
    this.status = { active: false, phase: 'idle', target: null, reached: true, inRange: true, error: 0, penetration: 0, residual: 0, corrected: false, homeCorrected: false };

    // Per-frame FK snapshot (what the joint channels asked for) and the "home"
    // pose: that FK pose after collision correction. Reaches start from and
    // return to the home pose, so engaging/disengaging IK never pops.
    this.fk = { arm: new THREE.Quaternion(), fore: new THREE.Quaternion(), hand: new THREE.Quaternion(), twist: 0 };
    this.home = {
      swivel: new THREE.Vector3(), corrected: false, penetration: 0,
      arm: new THREE.Quaternion(), fore: new THREE.Quaternion(), hand: new THREE.Quaternion(),
      capsules: Object.fromEntries(['upperarm', 'forearm', 'hand'].map((part) => [`${part}_${side}`, { a: new THREE.Vector3(), b: new THREE.Vector3() }])),
    };
    this.landmarkOverride = null;
    // Collision corrections remembered from the previous frame, in chest space.
    this.homeMemory = { wrist: new THREE.Vector3(), elbow: new THREE.Vector3(), active: false };
    this.goalMemory = { wrist: new THREE.Vector3(), active: false };
    // Output filter state (bone-local rotations actually shown last frame).
    this.shown = { arm: new THREE.Quaternion(), fore: new THREE.Quaternion(), hand: new THREE.Quaternion(), valid: false };
    this.reach = { rigid: true, target: new THREE.Vector3(), end: new THREE.Vector3(), wrist: new THREE.Vector3() };
    this.lockedHand = new THREE.Quaternion();
    this.handLocked = false;
    this.appliedTwist = 0;

    // Scratch (one set per arm so the two arms never alias each other).
    this.s = {
      target: new THREE.Vector3(), normal: new THREE.Vector3(), effector: new THREE.Vector3(), homeEffector: new THREE.Vector3(),
      toLocal: new THREE.Vector3(), homeLocal: new THREE.Vector3(), point: new THREE.Vector3(), wrist: new THREE.Vector3(), end: new THREE.Vector3(),
      swivel: new THREE.Vector3(), line: new THREE.Vector3(), natural: new THREE.Vector3(), a: new THREE.Vector3(), b: new THREE.Vector3(),
      c: new THREE.Vector3(), d: new THREE.Vector3(), pushE: new THREE.Vector3(), pushW: new THREE.Vector3(), pushS: new THREE.Vector3(), n: new THREE.Vector3(),
      q: new THREE.Quaternion(), wanted: new THREE.Quaternion(), relaxed: new THREE.Quaternion(), relative: new THREE.Quaternion(),
      fkStyle: new THREE.Quaternion(), handLocal: new THREE.Quaternion(), hit: {},
      fkWrist: new THREE.Vector3(), fkElbow: new THREE.Vector3(), desired: new THREE.Vector3(),
      keepSwivel: new THREE.Vector3(), startSwivel: new THREE.Vector3(), keepArm: new THREE.Quaternion(), keepFore: new THREE.Quaternion(), keepHand: new THREE.Quaternion(),
      e: new THREE.Vector3(), f: new THREE.Vector3(), g: new THREE.Vector3(),
    };
  }

  /** Model-space transforms of this arm's bones after their rotations changed. */
  refresh() {
    const { rig } = this;
    for (const i of this.chainBones) {
      const parent = rig.parent[i];
      rig.wq[i].copy(rig.wq[parent]).multiply(rig.q[i]);
      rig.wp[i].copy(rig.restPos[i]).applyQuaternion(rig.wq[parent]).add(rig.wp[parent]);
    }
  }

  /** Remember the FK pose for this frame. Call once after the body's FK, before solving. */
  capture(twistDegrees) {
    const { rig, fk } = this;
    fk.arm.copy(rig.q[this.arm]); fk.fore.copy(rig.q[this.fore]); fk.hand.copy(rig.q[this.hand]);
    fk.twist = twistDegrees;
  }

  #restoreFk() {
    const { rig, fk } = this;
    rig.q[this.arm].copy(fk.arm); rig.q[this.fore].copy(fk.fore); rig.q[this.hand].copy(fk.hand);
    this.refresh();
  }

  /**
   * Begin reaching.
   * spec: { target: { landmark } | { point: Vector3 in chest-bone space } | { world: Vector3 in model space, normal? },
   *         contact: 'tip'|'palm'|null, gap, curl?, start, dur, hold: seconds|'beat'|'keep', back, owner }
   */
  startReach(spec) {
    const previous = this.goal && this.goal.phase !== 'pending' ? this.goal : (this.goal?.previous || null);
    this.goal = {
      gap: 0, contact: null, hold: 0.5, ...spec,
      phase: 'pending', planned: false, blend: 0, startBlend: 0, carriedBlend: 0, continued: false,
      from: new THREE.Vector3(), control: new THREE.Vector3(), last: new THREE.Vector3(),
      holdUntil: Infinity, returnStart: 0, contactType: 'tip', part: null, region: null, cover: null,
      previous,                                            // keeps steering the hand until this goal starts
    };
    return this.goal;
  }

  /** Send the hand back to wherever the joint channels want it. */
  releaseReach(now, back = null) {
    const goal = this.goal;
    if (!goal) return;
    if (goal.phase === 'pending') {
      this.goal = goal.previous || null;
      if (this.goal) this.releaseReach(now, back);
      return;
    }
    if (goal.phase === 'return') return;
    goal.phase = 'return'; goal.returnStart = now; goal.planned = false; goal.startBlend = goal.blend;
    if (back != null) goal.back = back;
  }

  get busy() { return Boolean(this.goal); }

  #effectorLocal(goal, out) {
    const { rig } = this;
    if (goal.contactType === 'palm') return out.copy(this.handInfo.localPalmPoint);
    // Fingertip in the hand's frame for the current finger curl.
    return out.copy(rig.wp[this.tip]).sub(rig.wp[this.hand]).applyQuaternion(this.s.q.copy(rig.wq[this.hand]).invert());
  }

  /**
   * Model-space point the effector should touch; returns true if `normal` is
   * valid. If something else (typically the other arm) already covers the
   * spot, the contact moves out onto that surface instead of fighting it.
   */
  #resolveTarget(goal, point, normal, obstacles) {
    const { rig, body, s } = this;
    if (goal.target.world) {
      // Something outside the body (the edge of a window): a model-space point
      // that its owner keeps up to date, with the surface normal if a palm is to lie on it.
      point.copy(goal.target.world);
      goal.part = null; goal.region = null;
      if (!goal.target.normal) { goal.contactType = goal.contact || 'tip'; return false; }
      normal.copy(goal.target.normal).normalize();
      goal.contactType = goal.contact || 'palm';
      point.addScaledVector(normal, (goal.contactType === 'tip' ? this.handInfo.tipRadius : 0) + goal.gap);
      return true;
    }
    if (!goal.target.landmark) {
      rig.localToWorld(this.chest, goal.target.point, point);
      goal.contactType = goal.contact || 'tip';
      goal.part = null; goal.region = null;
      return false;
    }
    // "head_top" means the crown on this hand's own side (see body.js).
    const wanted = goal.target.landmark === 'head_top' ? `head_top_${this.side}` : goal.target.landmark;
    const landmark = body.resolveLandmark(this.landmarkOverride || wanted, rig.wp[this.arm], point, normal);
    goal.contactType = goal.contact || landmark.contact;
    goal.part = landmark.part;
    // The hand may rest against the whole body region its target belongs to
    // (e.g. a palm on the ribs also touches the neighbouring belly capsule).
    goal.region = body.capsuleById[landmark.part]?.group || null;
    const lift = goal.contactType === 'tip' ? this.handInfo.tipRadius : 0;
    const probe = goal.contactType === 'tip' ? this.handInfo.tipRadius : this.handInfo.thickness * 0.5;
    s.fkWrist.copy(point); s.fkElbow.copy(normal);              // (scratch) the uncovered contact
    for (let pass = 0; pass < 3; pass += 1) {
      let deepest = 0; let cover = null;
      s.c.copy(point).addScaledVector(normal, probe);            // centre of the hand volume at the contact
      for (const obstacle of obstacles) {
        if (obstacle.group === this.group || obstacle.group === goal.region) continue;
        const radius = obstacle.radius * (obstacle.group.startsWith('arm_') ? ARM_ON_ARM_SOFTNESS : 1);
        const clearance = sphereCapsuleClearance(s.c, probe, obstacle.a, obstacle.b, radius, s.n);
        if (clearance < deepest) { deepest = clearance; cover = obstacle; s.d.copy(s.n); }
      }
      if (!cover) break;
      point.addScaledVector(s.d, -deepest);
      normal.lerp(s.d, 0.75).normalize();
      goal.part = cover.id;
      goal.region = cover.group;
    }
    // The cover can change from frame to frame (the other arm is moving); ease
    // the shift and the normal so the hand does not snap between surfaces.
    const chestInverse = s.q.copy(rig.wq[this.chest]).invert();
    const shift = s.c.subVectors(point, s.fkWrist).applyQuaternion(chestInverse);
    const localNormal = s.d.copy(normal).applyQuaternion(chestInverse);
    if (!goal.cover) goal.cover = { shift: shift.clone(), normal: localNormal.clone() };
    else {
      const k = this.frameDt > 0 ? 1 - Math.exp(-this.frameDt / 0.12) : 0;
      goal.cover.shift.lerp(shift, k);
      goal.cover.normal.lerp(localNormal, k).normalize();
    }
    point.copy(goal.cover.shift).applyQuaternion(rig.wq[this.chest]).add(s.fkWrist);
    normal.copy(goal.cover.normal).applyQuaternion(rig.wq[this.chest]);
    point.addScaledVector(normal, lift + goal.gap);
    return true;
  }

  /** Quadratic Bezier control point (chest space) for a hand path that clears the body. */
  #planPath(fromLocal, toLocal, obstacles, exemptRegion, out) {
    const { rig, s } = this;
    const a = rig.localToWorld(this.chest, fromLocal, new THREE.Vector3());
    const b = rig.localToWorld(this.chest, toLocal, new THREE.Vector3());
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(rig.wq[this.chest]);
    // A gentle forward arc by default, like an unobstructed human reach.
    const control = a.clone().add(b).multiplyScalar(0.5).addScaledVector(forward, 0.12 * a.distanceTo(b));
    const radius = this.capsules.hand.radius + SKIN_MARGIN * 2;
    const sample = new THREE.Vector3(); const push = new THREE.Vector3();
    for (let attempt = 0; attempt < 8; attempt += 1) {
      let worst = 0;
      for (let k = 1; k <= 9; k += 1) {
        const t = k / 10; const u = 1 - t;
        sample.copy(a).multiplyScalar(u * u).addScaledVector(control, 2 * u * t).addScaledVector(b, t * t);
        for (const obstacle of obstacles) {
          if (obstacle.group === this.group) continue;
          if (obstacle.group === exemptRegion && t > 0.6) continue;
          const clearance = sphereCapsuleClearance(sample, radius, obstacle.a, obstacle.b, obstacle.radius, s.n);
          if (clearance < worst) { worst = clearance; push.copy(s.n); }
        }
      }
      if (worst >= 0) break;
      if (push.dot(forward) < 0.2) push.addScaledVector(forward, 0.6).normalize();     // prefer passing in front of the body
      control.addScaledVector(push, (-worst + 0.01) * 2);
    }
    return rig.worldToLocal(this.chest, control, out);
  }

  /**
   * Home pose for this frame: what the channels asked for, pushed clear of
   * the obstacles. Call after capture().
   * @param obstacles capsules ({ a, b, radius, id, group }) in model space
   */
  solveHome(obstacles) {
    const { rig, status, home, s } = this;
    this.#restoreFk();
    this.handLocked = false;
    this.appliedTwist = this.fk.twist;
    const fkWrist = s.fkWrist.copy(rig.wp[this.hand]);
    const fkElbow = s.fkElbow.copy(rig.wp[this.fore]);
    const memory = this.homeMemory;
    if (memory.active) {
      // Start from (most of) last frame's correction so the arm stays on the
      // same side of an obstacle instead of re-deciding every frame. Unlike a
      // reach, this settles on the same pose whatever happened before, so the
      // arm always comes back to exactly the same rest.
      const chest = rig.wq[this.chest];
      s.c.copy(memory.wrist).multiplyScalar(CORRECTION_MEMORY).applyQuaternion(chest).add(fkWrist);
      s.d.copy(memory.elbow).multiplyScalar(CORRECTION_MEMORY).applyQuaternion(chest).add(fkElbow).sub(rig.wp[this.arm]);
      this.chain.solve(rig.wp[this.arm], s.c, s.d);
      this.#writeArm(this.appliedTwist);
      this.refresh();
    }
    this.#resolveCollisions(obstacles, null);
    const inverse = s.q.copy(rig.wq[this.chest]).invert();
    memory.wrist.subVectors(rig.wp[this.hand], fkWrist).applyQuaternion(inverse);
    memory.elbow.subVectors(rig.wp[this.fore], fkElbow).applyQuaternion(inverse);
    memory.active = memory.wrist.lengthSq() + memory.elbow.lengthSq() > 1e-10;
    if (!memory.active && !status.corrected) this.#restoreFk();        // nothing to correct: keep the channels' pose exactly
    home.corrected = status.corrected; home.penetration = status.penetration;
    home.swivel.subVectors(rig.wp[this.fore], rig.wp[this.arm]);      // raw elbow vector; projected per target line later
    home.arm.copy(rig.q[this.arm]); home.fore.copy(rig.q[this.fore]); home.hand.copy(rig.q[this.hand]);
    for (const key of ['upper', 'fore', 'hand']) {
      const capsule = this.capsules[key];
      rig.localToWorld(capsule.bone, capsule.localA, home.capsules[capsule.id].a);
      rig.localToWorld(capsule.bone, capsule.localB, home.capsules[capsule.id].b);
    }
    status.active = false; status.phase = this.goal ? 'pending' : 'idle'; status.target = null;
    status.error = 0; status.reached = true; status.inRange = true; status.homeCorrected = home.corrected;
  }

  /**
   * Run this arm's reach goal, if any, starting from the home pose.
   * @param obstacles  capsules to avoid
   * @param landmark   optional landmark id to use instead of the goal's own
   *                   (used to turn "each hand on the other upper arm" into a
   *                   proper arm fold, see PuppetController)
   */
  solveGoal(now, dt, obstacles, landmark = null) {
    const { rig, s, status, home } = this;
    rig.q[this.arm].copy(home.arm); rig.q[this.fore].copy(home.fore); rig.q[this.hand].copy(home.hand);
    this.refresh();
    this.handLocked = false;
    this.appliedTwist = this.fk.twist;
    this.landmarkOverride = landmark;
    this.frameDt = dt;

    let goal = this.goal;
    if (goal && goal.phase === 'pending') {
      const previous = goal.previous && goal.previous.phase !== 'done' ? goal.previous : null;
      if (now >= goal.start) {
        goal.phase = 'approach';
        if (previous) {                              // retargeted: continue from where the hand is now
          goal.continued = true; goal.last.copy(previous.last); goal.carriedBlend = previous.blend;
          previous.phase = 'done';
        }
        goal.previous = null;
      } else {
        goal = previous;                             // an earlier reach is still in charge
      }
    }

    let hasTarget = false;
    if (!goal) this.goalMemory.active = false;
    if (goal) {
      const hasNormal = this.#resolveTarget(goal, s.target, s.normal, obstacles);
      this.#effectorLocal(goal, s.effector);
      rig.localToWorld(this.hand, s.effector, s.homeEffector);
      rig.worldToLocal(this.chest, s.target, s.toLocal);
      rig.worldToLocal(this.chest, s.homeEffector, s.homeLocal);

      let t = 1; let from = s.toLocal; let to = s.toLocal;
      if (goal.phase === 'approach') {
        if (!goal.planned) {
          if (goal.continued) goal.from.copy(goal.last);
          else { goal.from.copy(s.homeLocal); this.swivel.copy(this.home.swivel); this.goalTwist = this.fk.twist; }
          this.#planPath(goal.from, s.toLocal, obstacles, goal.region, goal.control);
          goal.planned = true;
        }
        const progress = (now - goal.start) / Math.max(1e-3, goal.dur);
        t = minJerk(progress);
        goal.blend = goal.carriedBlend + (1 - goal.carriedBlend) * t;
        from = goal.from;
        if (progress >= 1) {
          goal.phase = 'hold';
          goal.holdUntil = typeof goal.hold === 'number' ? now + goal.hold : Infinity;
        }
      } else if (goal.phase === 'hold') {
        goal.blend = 1;
        if (now >= goal.holdUntil) this.releaseReach(now);
      }
      if (goal.phase === 'return') {
        if (!goal.planned) {
          goal.from.copy(goal.last);
          this.#planPath(goal.from, s.homeLocal, obstacles, goal.region, goal.control);
          goal.planned = true;
        }
        const progress = (now - goal.returnStart) / Math.max(1e-3, goal.back);
        t = minJerk(progress);
        goal.blend = goal.startBlend * (1 - t);
        from = goal.from; to = s.homeLocal;
        if (progress >= 1) {
          goal.phase = 'done';
          if (this.goal === goal) this.goal = null;
          goal = null;                                // the home pose already in the rig is the result
        }
      }

      if (goal) {
        const u = 1 - t;
        s.point.copy(from).multiplyScalar(u * u).addScaledVector(goal.control, 2 * u * t).addScaledVector(to, t * t);
        goal.last.copy(s.point);
        rig.localToWorld(this.chest, s.point, s.point);
        const memory = this.goalMemory;
        const normal = hasNormal ? s.normal : null;
        const held = goal.blend >= 1;
        status.penetration = 0; status.residual = 0; status.corrected = false;
        // 1. The pose the reach asks for: the elbow where it was last frame,
        //    swung toward its natural direction by as much of one frame's step
        //    as stays clear of the body, and the hand displaced as it was last
        //    frame (fading out as the reach hands the arm back to the channels).
        //    A pose resting against the body fails every step and is therefore
        //    reproduced exactly: it stands perfectly still.
        s.keepSwivel.copy(this.swivel); s.startSwivel.copy(this.swivel);
        const twistBefore = this.goalTwist;
        let worst = 0;
        for (const scale of ELBOW_STEPS) {
          this.swivel.copy(s.keepSwivel); this.goalTwist = twistBefore;
          const stepped = this.#solveReach(goal, s.point, normal, dt, scale);
          s.desired.copy(rig.wp[this.hand]);
          if (memory.active) {
            s.c.copy(memory.wrist).multiplyScalar(Math.min(1, goal.blend * 3)).applyQuaternion(rig.wq[this.chest]).add(s.desired);
            this.#moveWrist(s.c, held ? this.swivel : null);
          }
          worst = this.#contacts(obstacles, goal);
          if (worst <= CLEAR || !stepped) break;       // clear, or there was no elbow step to take back
        }
        // 2. Push out of whatever still intersects.
        if (worst > CLEAR) this.#resolveCollisions(obstacles, goal);
        // 3. Move the hand back toward the spot the reach asked for, as far as
        //    stays clear, swinging the elbow out of the way if that is all it takes.
        for (let round = 0; round < GIVE_BACK_ROUNDS; round += 1) {
          let gave = false;
          for (const keep of GIVE_BACK) {
            s.e.subVectors(rig.wp[this.hand], s.desired);
            if (s.e.lengthSq() < 1e-10) break;
            this.#keepPose();
            s.keepSwivel.copy(this.swivel);
            this.#moveWrist(s.c.copy(s.desired).addScaledVector(s.e, keep));
            let clear = this.#contacts(obstacles, goal) <= CLEAR;
            if (!clear) { this.#resolveCollisions(obstacles, goal, false); clear = status.residual <= CLEAR; }
            if (clear) {
              // The elbow moved with the wrist: remember it exactly as it is shown.
              this.swivel.subVectors(rig.wp[this.fore], rig.wp[this.arm]);
              gave = true;
              break;
            }
            this.swivel.copy(s.keepSwivel);
            this.#restorePose();
            this.reach.wrist.copy(rig.wp[this.hand]);
          }
          if (!gave) break;
        }
        // 4. A hand that is still well off its target may just be stuck behind
        //    something it was pushed around on the way. See where a fresh
        //    attempt from the target itself ends up, and take that if it is
        //    clearly closer. (Each switch shrinks the miss, so this cannot go
        //    back and forth.)
        const miss = rig.wp[this.hand].distanceTo(s.desired);
        if (miss > RETRY_MISS * this.body.height) {
          this.#keepPose();
          s.keepSwivel.copy(this.swivel);
          const twistNow = this.goalTwist; const rigid = this.reach.rigid; const locked = this.handLocked; const applied = this.appliedTwist;
          const penetrationNow = status.penetration; const residualNow = status.residual; const correctedNow = status.corrected;
          s.f.copy(this.reach.wrist);
          this.swivel.copy(s.startSwivel); this.goalTwist = twistBefore;
          this.#solveReach(goal, s.point, normal, dt, 0);
          s.g.copy(rig.wp[this.hand]);
          this.#resolveCollisions(obstacles, goal);
          if (status.residual <= CLEAR && rig.wp[this.hand].distanceTo(s.g) < miss * RETRY_GAIN) {
            s.desired.copy(s.g);
          } else {
            this.swivel.copy(s.keepSwivel); this.goalTwist = twistNow; this.appliedTwist = applied;
            this.reach.rigid = rigid; this.reach.wrist.copy(s.f); this.handLocked = locked;
            status.penetration = penetrationNow; status.residual = residualNow; status.corrected = correctedNow;
            this.#restorePose();
          }
        }
        status.corrected = rig.wp[this.hand].distanceToSquared(s.desired) > 1e-10 || status.corrected;
        memory.wrist.subVectors(rig.wp[this.hand], s.desired).applyQuaternion(s.q.copy(rig.wq[this.chest]).invert());
        memory.active = memory.wrist.lengthSq() > 1e-10;
        hasTarget = true;
      }
    }

    status.active = Boolean(goal);
    status.phase = goal ? goal.phase : (this.goal ? 'pending' : 'idle');
    status.target = goal ? (goal.target.landmark || (goal.target.world ? 'world' : 'point')) : null;
    if (hasTarget) {
      rig.localToWorld(this.hand, this.#effectorLocal(goal, s.effector), s.a);
      status.error = s.a.distanceTo(s.point);
      status.reached = status.error <= TOUCH_TOLERANCE;
      status.inRange = this.chain.reached;
    } else {
      status.error = 0; status.reached = true; status.inRange = true;
    }
  }

  /**
   * Elbow direction for an end-point target. this.swivel is where the elbow
   * pointed last frame; it is swung about the shoulder-target line toward the
   * natural (mocap-fitted) direction by `scale` times one frame's step, and
   * the result is eased in from the home pose's elbow while the reach blends
   * in. Returns true if a step was taken.
   */
  #swivelFor(endPoint, blend, dt, scale, out) {
    const { rig, s } = this;
    s.line.subVectors(endPoint, rig.wp[this.arm]).normalize();
    const natural = naturalElbowPole(rig.wq[this.chest], this.sign, this.pole, s.natural);
    natural.addScaledVector(s.line, -natural.dot(s.line));
    // The pole says nothing when the arm points along it; lean on continuity there.
    const confidence = smoothstep(0.2, 0.55, natural.length());
    const home = s.a.copy(this.home.swivel).addScaledVector(s.line, -this.home.swivel.dot(s.line));
    const previous = s.b.copy(this.swivel).addScaledVector(s.line, -this.swivel.dot(s.line));
    if (previous.lengthSq() < 1e-10) { this.swivel.copy(this.home.swivel); previous.copy(home); }
    if (previous.lengthSq() < 1e-10) { this.swivel.copy(natural); previous.copy(natural); }
    if (previous.lengthSq() < 1e-10) { out.set(0, -1, 0); return false; }
    previous.normalize();
    let step = 0;
    if (scale > 0 && natural.lengthSq() > 1e-10) {
      const wanted = signedAngle(previous, natural.normalize(), s.line) * confidence;
      step = Math.min(SWIVEL_RATE * dt, Math.max(-SWIVEL_RATE * dt, wanted)) * scale;
      if (Math.abs(step) < 1e-5) step = 0;
    }
    // The remembered vector keeps its component along the line, so that a
    // displaced wrist (see #moveWrist) finds the elbow exactly where it was.
    if (step !== 0) { this.swivel.applyAxisAngle(s.line, step); previous.applyAxisAngle(s.line, step); }
    if (blend >= 1 || home.lengthSq() < 1e-10) out.copy(previous);
    else { home.normalize(); out.copy(home).applyAxisAngle(s.line, signedAngle(home, previous, s.line) * blend); }
    return step !== 0;
  }

  /**
   * Put the wrist at a model-space point with the elbow toward `pole` (default:
   * where it points now), keeping the hand's orientation if a palm contact fixed it.
   */
  #moveWrist(point, pole = null) {
    const { rig, s } = this;
    if (pole) s.d.copy(pole); else s.d.subVectors(rig.wp[this.fore], rig.wp[this.arm]);
    this.chain.solve(rig.wp[this.arm], point, s.d);
    this.#writeArm(this.appliedTwist);
    this.refresh();
    if (this.handLocked) { rig.setWorldQuat(this.hand, this.lockedHand); this.refresh(); }
    // From here on the collision pass swings the elbow about this wrist
    // position, not about the undisplaced one the reach asked for.
    this.reach.rigid = false; this.reach.wrist.copy(rig.wp[this.hand]);
  }

  #keepPose() {
    const { rig, s } = this;
    s.keepArm.copy(rig.q[this.arm]); s.keepFore.copy(rig.q[this.fore]); s.keepHand.copy(rig.q[this.hand]);
  }

  #restorePose() {
    const { rig, s } = this;
    rig.q[this.arm].copy(s.keepArm); rig.q[this.fore].copy(s.keepFore); rig.q[this.hand].copy(s.keepHand);
    this.refresh();
  }

  #writeArm(twistDegrees) {
    const { rig, chain, joints, s } = this;
    rig.setWorldQuat(this.arm, s.q.copy(chain.rootDelta).multiply(rig.restWorldQuat[this.arm]));
    joints.boneLocal(this.fore, chain.bendDegrees, twistDegrees, 0, rig.q[this.fore]);
    this.appliedTwist = twistDegrees;
  }

  /**
   * Last step of the frame: ease the arm's joints toward the solved pose and
   * cap their speed. Solved poses are continuous in normal use; this keeps the
   * picture smooth in the rare frame where the solver changes its mind.
   */
  finish(dt) {
    const { rig, shown } = this;
    if (!shown.valid || !(dt > 0)) {
      shown.arm.copy(rig.q[this.arm]); shown.fore.copy(rig.q[this.fore]); shown.hand.copy(rig.q[this.hand]);
      shown.valid = true;
      return;
    }
    const blend = 1 - Math.exp(-dt / JOINT_SMOOTHING);
    const limit = MAX_JOINT_RATE * dt;
    for (const [key, index] of [['arm', this.arm], ['fore', this.fore], ['hand', this.hand]]) {
      const angle = shown[key].angleTo(rig.q[index]);
      if (angle > 1e-6) shown[key].slerp(rig.q[index], Math.min(1, Math.min(angle * blend, limit) / angle));
      rig.q[index].copy(shown[key]);
    }
    this.refresh();
  }

  /** Elbow -> effector at zero elbow bend, in rest-pose model axes (hand rigid with the forearm). */
  #rigidEndVector(twistDegrees, handLocal, effectorLocal, out) {
    const { rig, joints, s } = this;
    s.q.copy(rig.restWorldQuat[this.arm]).multiply(joints.boneLocal(this.fore, 0, twistDegrees, 0, s.relative)).multiply(handLocal);
    return out.copy(effectorLocal).applyQuaternion(s.q).add(this.chain.f0);
  }

  /** Solve the reach for an effector target; `elbowStep` is the fraction of one frame's natural elbow swing to take. Returns true if the elbow was stepped. */
  #solveReach(goal, effectorTarget, normal, dt, elbowStep) {
    const { rig, chain, s, home } = this;
    // Always start from the home pose, so that the same inputs give the same
    // pose however many candidates were tried before this one.
    rig.q[this.arm].copy(home.arm); rig.q[this.fore].copy(home.fore); rig.q[this.hand].copy(home.hand);
    this.refresh();
    this.handLocked = false;
    this.appliedTwist = this.fk.twist;
    const blend = goal.blend;
    const shoulder = rig.wp[this.arm];
    const palm = goal.contactType === 'palm' && normal;

    if (!palm) {
      // Hand stays rigid with the forearm (wrist eases to neutral), so the
      // fingertip is simply the end of a two-bone chain: solved exactly.
      this.goalTwist += (0 - this.goalTwist) * Math.min(1, dt * 6);
      const twist = this.fk.twist * (1 - blend) + this.goalTwist * blend;
      s.handLocal.copy(this.fk.hand).slerp(this.neutralHandLocal, blend);
      this.#rigidEndVector(twist, s.handLocal, s.effector, s.end);
      const stepped = this.#swivelFor(effectorTarget, blend, dt, elbowStep, s.swivel);
      chain.solve(shoulder, effectorTarget, s.swivel, s.end);
      this.#writeArm(twist);
      rig.q[this.hand].copy(s.handLocal);
      this.refresh();
      this.reach.rigid = true; this.reach.target.copy(effectorTarget); this.reach.end.copy(s.end);
      return stepped;
    }

    // Palm contact: the hand's orientation is dictated by the surface, which
    // moves the wrist relative to the contact point. Iterate wrist <-> hand.
    let twist = this.fk.twist * (1 - blend) + this.goalTwist * blend;
    s.wrist.copy(effectorTarget).sub(s.a.copy(s.effector).applyQuaternion(rig.wq[this.hand]));
    const stepped = this.#swivelFor(s.wrist, blend, dt, elbowStep, s.swivel);
    // (A surface outside the body can ask the wrist for more than it has; the plain
    // fixed-point iteration then hunts, so those targets take smaller steps, and more of them.)
    const outside = Boolean(goal.target.world);
    const iterations = outside ? 16 : 6;
    for (let iteration = 0; iteration < iterations; iteration += 1) {
      chain.solve(shoulder, s.wrist, s.swivel);
      this.#writeArm(twist);
      this.refresh();
      // Palm normal against the surface normal; fingers along the forearm's
      // direction within the tangent plane.
      const forearm = s.c.subVectors(rig.wp[this.hand], rig.wp[this.fore]).normalize();
      const fingers = s.d.copy(forearm).addScaledVector(normal, -forearm.dot(normal));
      if (fingers.lengthSq() < 0.02) {
        fingers.set(0, 1, 0).applyQuaternion(rig.wq[this.chest]);
        fingers.addScaledVector(normal, -fingers.dot(normal));
      }
      basisQuaternion(s.wanted, fingers, s.n.copy(normal).negate()).multiply(this.handBasisInverse);
      // Give most of the roll to the forearm so the wrist is not asked to twist.
      s.relaxed.copy(rig.wq[this.fore]).multiply(this.neutralHandLocal);
      s.relative.copy(s.wanted).multiply(s.q.copy(s.relaxed).invert());
      const residualRoll = (-this.sign * twistAngle(s.relative, forearm)) / DEG;
      this.goalTwist = Math.max(-95, Math.min(95, FOREARM_ROLL_SHARE * (this.appliedTwist + residualRoll)));
      const nextTwist = this.fk.twist * (1 - blend) + this.goalTwist * blend;
      if (Math.abs(nextTwist - twist) > 0.01) {
        twist = nextTwist;
        this.#writeArm(twist);
        this.refresh();
        s.relaxed.copy(rig.wq[this.fore]).multiply(this.neutralHandLocal);
      }
      const angle = s.relaxed.angleTo(s.wanted);
      if (angle > WRIST_LIMIT) s.wanted.copy(s.q.copy(s.relaxed).slerp(s.wanted, WRIST_LIMIT / angle));
      s.fkStyle.copy(rig.wq[this.fore]).multiply(this.fk.hand);
      this.lockedHand.copy(s.fkStyle).slerp(s.wanted, blend);
      rig.setWorldQuat(this.hand, this.lockedHand);
      this.handLocked = true;
      this.refresh();
      rig.localToWorld(this.hand, s.effector, s.a);
      s.b.subVectors(effectorTarget, s.a);
      if (s.b.lengthSq() < 1e-12) break;
      if (outside) s.wrist.addScaledVector(s.b, 0.55); else s.wrist.add(s.b);
    }
    if (outside) {
      // A surface outside the body (the edge of a window) is where it is. Where the
      // wrist could not give the palm the orientation it asked for, the iteration
      // above stops short of the spot; the hand then keeps the orientation it got and
      // the arm brings the palm the rest of the way (exact, since the hand no longer turns).
      for (let pass = 0; pass < 3; pass += 1) {
        rig.localToWorld(this.hand, s.effector, s.a);
        s.b.subVectors(effectorTarget, s.a);
        if (s.b.lengthSq() < 1e-14) break;
        s.wrist.copy(rig.wp[this.hand]).add(s.b);
        chain.solve(shoulder, s.wrist, s.swivel);
        this.#writeArm(twist);
        this.refresh();
        rig.setWorldQuat(this.hand, this.lockedHand);
        this.refresh();
      }
    }
    this.reach.rigid = false; this.reach.wrist.copy(rig.wp[this.hand]);
    return stepped;
  }

  /**
   * Push this arm out of everything it intersects (FK poses and reach poses).
   *
   * During a reach the elbow is swung around the shoulder-to-contact line
   * first, which clears the forearm without taking the hand off its target;
   * only if that is not enough (and `displace` allows it) are wrist and elbow
   * displaced outright. status.residual is what is left afterwards.
   */
  #resolveCollisions(obstacles, goal, displace = true) {
    const { rig, chain, s, status } = this;
    const shoulder = rig.wp[this.arm];
    const swingOnly = goal ? 6 : 0;                 // iterations that keep the contact point fixed
    const iterations = swingOnly + (displace ? 6 : 0);
    let corrected = false;
    status.penetration = 0;

    for (let iteration = 0; iteration < iterations; iteration += 1) {
      const worst = this.#contacts(obstacles, goal);
      const elbow = rig.wp[this.fore]; const wrist = rig.wp[this.hand];
      if (iteration === 0) status.penetration = worst;
      status.residual = worst;
      if (worst <= CLEAR) break;
      corrected = true;
      if (iteration < swingOnly) {
        // Swing the elbow a limited amount per pass so the solve cannot leap
        // to a different arm configuration between two frames.
        const push = s.pushS.length();
        const step = Math.min(push, MAX_SWING_STEP * this.chain.l1);
        s.d.copy(elbow).addScaledVector(s.pushS, push > 0 ? step / push : 0).sub(shoulder);
        if (this.reach.rigid) chain.solve(shoulder, this.reach.target, s.d, this.reach.end);
        else chain.solve(shoulder, this.reach.wrist, s.d);
      } else {
        s.c.copy(wrist).add(s.pushW);
        s.d.copy(elbow).add(s.pushE).sub(shoulder);
        chain.solve(shoulder, s.c, s.d);
      }
      this.#writeArm(this.appliedTwist);
      this.refresh();
      if (this.handLocked) { rig.setWorldQuat(this.hand, this.lockedHand); this.refresh(); }
      if (iteration === iterations - 1) status.residual = this.#contacts(obstacles, goal);
    }
    status.corrected = corrected;
    // Carry the corrected elbow direction into the next frame of a reach.
    if (corrected && goal) this.swivel.subVectors(rig.wp[this.fore], shoulder);
  }

  /**
   * Deepest penetration of this arm's current pose into the obstacles (0 when
   * clear). Leaves the pushes that would separate it in s.pushE (elbow),
   * s.pushW (wrist) and s.pushS (elbow swing).
   */
  #contacts(obstacles, goal) {
    const { rig, s } = this;
    const { upper, fore, hand } = this.capsules;
    const contactRegion = goal?.region || null;
    s.pushE.set(0, 0, 0); s.pushW.set(0, 0, 0); s.pushS.set(0, 0, 0);
    let worst = 0;
    const elbow = rig.wp[this.fore]; const wrist = rig.wp[this.hand];
    const boneLengthSq = elbow.distanceToSquared(wrist);

    for (const obstacle of obstacles) {
      if (obstacle.group === this.group) continue;
      const isContact = contactRegion !== null && obstacle.group === contactRegion;
      const soft = obstacle.group.startsWith('arm_') ? ARM_ON_ARM_SOFTNESS : 1;
      const obstacleRadius = obstacle.radius * soft;

      // Forearm.
      rig.localToWorld(fore.bone, fore.localA, s.a); rig.localToWorld(fore.bone, fore.localB, s.b);
      let depth = capsulePenetration(s.a, s.b, fore.radius * soft, obstacle.a, obstacle.b, obstacleRadius, SKIN_MARGIN, s.n, s.hit);
      if (depth > 0) {
        s.c.copy(s.a).addScaledVector(s.d.subVectors(s.b, s.a), s.hit.s);
        const u = Math.min(1, Math.max(0, s.c.sub(elbow).dot(s.d.subVectors(wrist, elbow)) / boneLengthSq));
        // The part being touched may meet the wrist end of the forearm. The
        // allowance fades in along the forearm; a hard cut-off would make the
        // penetration jump as the contact slides past it.
        if (isContact) depth *= 1 - smoothstep(0.5, 0.7, u);
        if (depth > 0) {
          s.pushE.addScaledVector(s.n, depth * (1 - u)); s.pushW.addScaledVector(s.n, depth * u);
          // Swinging the elbow moves a point near the wrist only a little: lever it up.
          s.pushS.addScaledVector(s.n, depth * Math.min(4, 1 / Math.max(0.25, 1 - u)));
          worst = Math.max(worst, depth);
        }
      }

      // Hand (free to touch the part it is reaching for).
      if (!isContact) {
        rig.localToWorld(hand.bone, hand.localA, s.a); rig.localToWorld(hand.bone, hand.localB, s.b);
        depth = capsulePenetration(s.a, s.b, hand.radius * soft, obstacle.a, obstacle.b, obstacleRadius, SKIN_MARGIN, s.n, s.hit);
        if (depth > 0) { s.pushW.addScaledVector(s.n, depth); s.pushS.addScaledVector(s.n, depth * 2); worst = Math.max(worst, depth); }
      }

      // Upper arm. It grows out of the torso, so only its elbow end is tested
      // there; against everything else the whole capsule counts.
      if (obstacle.group === 'torso') {
        if (obstacle.id !== 'neck') {
          const clearance = sphereCapsuleClearance(elbow, upper.radius * 0.55 + SKIN_MARGIN, obstacle.a, obstacle.b, obstacle.radius, s.n);
          if (clearance < 0) { s.pushE.addScaledVector(s.n, -clearance); s.pushS.addScaledVector(s.n, -clearance); worst = Math.max(worst, -clearance); }
        }
      } else if (!isContact) {
        rig.localToWorld(upper.bone, upper.localA, s.a); rig.localToWorld(upper.bone, upper.localB, s.b);
        depth = capsulePenetration(s.a, s.b, upper.radius * soft, obstacle.a, obstacle.b, obstacleRadius, SKIN_MARGIN, s.n, s.hit);
        if (depth > 0) { s.pushE.addScaledVector(s.n, depth); s.pushS.addScaledVector(s.n, depth * 1.5); worst = Math.max(worst, depth); }
      }
    }
    return worst;
  }
}
