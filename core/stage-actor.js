// Moves Cornelius about the studio floor and decides where his feet go.
//
// The body is a point on the floor (x, z in stage units: the character is one unit tall) with a yaw. The acts of
// core/stage-protocol.js (walk, turn, stop) become small plans: turn toward the way you are going, travel along a
// path with an eased speed, turn to the final facing, let the feet settle. Footsteps are core/desktop-gait.js,
// the avatar's: the body moves, the gait follows, and a planted foot is never moved, so a foot cannot slide.
//
// Everything here is pure (no three.js, no DOM, no clock): `update(dt)` advances it, so a bake can run it on a
// virtual clock and get the same walk every time. Angles: radians inside, degrees at the edges (acts, `place`).
// Yaw 0 faces +z (the viewer), positive turns toward +x; forward is (sin yaw, cos yaw).
import { Gait } from './desktop-gait.js';
import { makePath } from './stage-path.js';
import { STAGE_PLACES, STAGE_LIMITS } from './stage-protocol.js';

const RAD = Math.PI / 180;
const TAU = Math.PI * 2;
const wrap = (angle) => angle - Math.round(angle / TAU) * TAU;
const approach = (value, target, step) => (Math.abs(target - value) <= step ? target : value + Math.sign(target - value) * step);
const toward = (from, to) => Math.atan2(to[0] - from[0], to[1] - from[1]);

export const STAGE_MOVES = Object.freeze({
  yawRate: 4.2,               // rad/s the body turns at (about 240 degrees a second)
  acceleration: 1.6,          // of the walking speed, per second
  deceleration: 1.9,
  turnFirst: 0.5,             // radians: a walk starts by turning on the spot when the way is further round than this
  cornerRadius: 0.35,         // rounding of the corners of a path, units
  arrive: 0.004,              // units: this close to the end of the path the walk is over
  yawTolerance: 0.06,         // radians
  eyeHeight: 0.86,            // eyes above his soles (body heights)
  headShare: 0.65,            // of the turn to a thing he looks at, the head takes this much (to headMax degrees); then the torso, then the eyes
  headMax: 55, torsoMax: 22, eyeTurn: 30,
  reachTime: 0.9,             // seconds for a hand to reach a prop or a place to put it
  stoopBelow: 0.45,           // targets lower than this (body heights above his soles) are reached by stooping
  carryAt: [0.1, 0.5, 0.2],   // where a carried prop is held in his own frame: sideways (towards the hand), up, forward
  sitTime: 0.9,               // seconds to lower onto a seat, or to come up from one
  seatHeight: 0.3723,         // underside of the thighs above the soles when seated (core/desktop-spec.js DEFAULT_METRICS)
});

export class StageActor {
  /**
   * @param options {
   *   gait          gait parameters in pixels at `heightPx` (core/desktop-gait.js gaitParams)
   *   heightPx      pixels per unit the gait works in (default 100: the character is 100 px tall)
   *   speed         multiplier on his walking pace
   *   seatHeight    how far above his soles the seat surface is when he sits (body heights); default STAGE_MOVES.seatHeight
   *   findTarget    (id) -> { position: [x, y, z], yaw (degrees) } | { path: [[x, z], ...] } | null   props, sockets, marks, paths
   *   onEvent       ({ type, ... }) act-start, act-end, act-skip, note
   * }
   */
  constructor({ gait, heightPx = 100, speed = 1, seatHeight = STAGE_MOVES.seatHeight, findTarget = () => null, onEvent = null }) {
    this.seatHeight = seatHeight;
    this.y = 0;                                              // root height above the floor (lowered while seated)
    this.posture = 'stand';                                  // 'stand' | 'sit'
    this.lookAt = null;                                      // what he looks at: { point: [x, y, z] } | { viewer: true } | null (straight ahead)
    this.held = null;                                        // { prop, side } while he carries something
    this.drops = [];                                         // every release: { prop, position: [x, y, z], yaw } (degrees), in order
    this.handWork = null;                                    // { side, world: [x, y, z] in his own frame } while a hand is reaching or carrying
    this.seat = null;                                        // while seated: { id, x, z, yaw, stand: [x, z] }
    this.H = heightPx;
    this.gait = new Gait(gait);
    this.pace = speed;
    this.walkSpeed = (gait.speed / heightPx) * speed;            // units per second
    this.findTarget = findTarget;
    this.onEvent = onEvent;
    this.x = 0; this.z = 0; this.yaw = 0; this.yawTarget = 0;
    this.v = 0; this.remaining = 0;
    this.queue = []; this.act = null; this.plan = []; this.step = null;
    this.legsFree = false; this.stance = 'stand'; this.stanceTime = 0.4; this.handsRest = false;
    this.sequence = 0; this.time = 0;
    this.frame = this.#blankFrame();
    this.gait.reset(0, 0, 0);
  }

  // ---- public -------------------------------------------------------------------------

  /** Stand here, facing `yawDegrees`, feet together. Drops everything that was queued. */
  place(x, z, yawDegrees = 0) {
    this.cancel();
    this.x = x; this.z = z; this.yaw = yawDegrees * RAD; this.yawTarget = this.yaw; this.v = 0; this.remaining = 0;
    this.y = 0; this.posture = 'stand'; this.seat = null; this.legsFree = false; this.stance = 'stand'; this.held = null; this.handWork = null; this.drops = []; this.lookAt = null;
    this.gait.reset(x * this.H, z * this.H, this.yaw);
  }

  /** Queue an act (core/stage-protocol.js). Returns its id. */
  enqueue(act) {
    const id = this.sequence += 1;
    if (act.do === 'stop') { this.cancel(); this.#emit('act-end', { id, do: 'stop', ok: true }); return id; }
    if (this.queue.length >= STAGE_LIMITS.queue) { this.#emit('act-skip', { id, do: act.do, reason: 'too many acts are waiting' }); return id; }
    this.queue.push({ id, ...act });
    return id;
  }

  /** Drop what is waiting and come to a stop where he is. A sit or a stand already under way is finished first. */
  cancel() {
    for (const waiting of this.queue.splice(0)) this.#emit('act-end', { id: waiting.id, do: waiting.do, ok: false, reason: 'cancelled' });
    if (!this.act) return;
    this.act.cancelled = true;
    if (this.step?.atomic) {
      let count = 0;
      while (count < this.plan.length && this.plan[count].atomic) count += 1;
      this.plan.length = count;
      return;
    }
    const act = this.act;
    this.act = null; this.step = null; this.plan = [];
    this.v = 0; this.remaining = 0; this.yawTarget = this.yaw;
    this.#emit('act-end', { id: act.id, do: act.do, ok: false, reason: 'cancelled' });
  }

  get busy() { return Boolean(this.act) || this.queue.length > 0; }
  pending(id) { return this.act?.id === id || this.queue.some((act) => act.id === id); }

  /** Where he is, in words, for the model. */
  get where() { return `${this.posture === 'sit' ? `sitting on ${this.seat?.id ?? 'a seat'}` : 'standing'} at ${this.x.toFixed(1)},${this.z.toFixed(1)} facing ${Math.round(((this.yaw / RAD) % 360 + 360) % 360)}°`; }

  /**
   * Advance by `dt` seconds. Returns the frame (one object, reused):
   *   { x, z, yaw (rad), busy, feet: { l, r: { x, z, rise, pitch, yaw } } in px, relative to the body, in its own turned frame,
   *     balance, effort, phase, lead, speed }
   */
  update(dt) {
    this.time += dt;
    if (!this.act && this.queue.length) this.#begin(this.queue.shift());
    if (this.act && this.time - this.act.started > STAGE_LIMITS.seconds) { this.#note(`"${this.act.do}" took too long; giving up on it.`); this.#finish(false, 'timed out'); }
    for (let guard = 0; this.act && guard < 8; guard += 1) {
      if (!this.step) {
        this.step = this.plan.shift() || null;
        if (!this.step) { this.#finish(true); break; }
        this.step.begin?.();
      }
      if (!this.step.update(dt)) break;
      this.step = null;
    }
    this.yaw = approach(this.yaw, this.yawTarget, STAGE_MOVES.yawRate * dt);
    const H = this.H;
    const sin = Math.sin(this.yaw); const cos = Math.cos(this.yaw);
    if (!this.legsFree) this.gait.update(dt, { x: this.x * H, z: this.z * H, vx: this.v * sin * H, vz: this.v * cos * H, yaw: this.yaw, remaining: this.remaining * H });
    return this.#fillFrame();
  }

  // ---- plans ------------------------------------------------------------------------------

  #begin(act) {
    this.act = act; act.started = this.time;
    const plan = this.#plan(act);
    if (!plan) { this.act = null; return; }
    this.plan = plan; this.step = null;
    this.#emit('act-start', { id: act.id, do: act.do });
  }

  #finish(ok, reason) {
    const act = this.act;
    if (ok && act?.cancelled) { ok = false; reason = 'cancelled'; }
    this.act = null; this.step = null; this.plan = [];
    if (!ok) { this.v = 0; this.remaining = 0; this.yawTarget = this.yaw; }
    if (act) this.#emit('act-end', { id: act.id, do: act.do, ok, reason });
  }

  #skip(act, reason) { this.#emit('act-skip', { id: act.id, do: act.do, reason }); this.#emit('act-end', { id: act.id, do: act.do, ok: false, reason }); return null; }

  /** What an act's "to" means on the floor: { point, yaw?, path? } or null. yaw is in radians. */
  #where(to) {
    if (to.point) return { point: to.point.slice() };
    if (to.place) return { point: STAGE_PLACES[to.place].slice() };
    if (to.viewer) return { viewer: true };
    if (to.yaw !== undefined) return { yaw: to.yaw * RAD };
    if (to.id) {
      const target = this.findTarget(to.id);
      if (!target) return null;
      if (target.path) return { path: target.path, point: target.path.at(-1).slice() };
      return { point: [target.position[0], target.position[2]], yaw: target.yaw === undefined ? undefined : target.yaw * RAD, named: true };
    }
    return null;
  }

  #plan(act) {
    if (act.do === 'stand') return this.posture === 'sit' ? this.#standUp() : [];
    if (act.do === 'sit') return this.#sit(act);
    if (act.do === 'look') return this.#look(act);
    if (act.do === 'grab') return this.#grab(act);
    if (act.do === 'release') return this.#release(act);
    // Walking or turning from a seat: get up first.
    const getUp = this.posture === 'sit' ? this.#standUp() : [];
    const plan = this.#planMove(act);
    return plan ? [...getUp, ...plan] : null;
  }

  /** The seat socket an act means: "chair1.seat", or a bare prop id ("chair1") meaning its seat. */
  #seatOf(id) {
    const direct = this.findTarget(id);
    const target = direct?.kind === 'seat' ? direct : this.findTarget(`${id}.seat`);
    if (!target || target.kind !== 'seat') return null;
    const stand = this.findTarget(`${target.prop}.entry`);
    const yaw = (target.yaw ?? 0) * RAD;
    return { id: target.id, x: target.position[0], y: target.position[1], z: target.position[2], yaw, stand: stand ? [stand.position[0], stand.position[2]] : [target.position[0] + Math.sin(yaw) * 0.5, target.position[2] + Math.cos(yaw) * 0.5] };
  }

  #sit(act) {
    if (!act.to?.id) return this.#skip(act, 'sit needs a seat (a prop id such as chair1)');
    const seat = this.#seatOf(act.to.id);
    if (!seat) return this.#skip(act, `"${act.to.id}" has no seat on the stage`);
    const plan = this.posture === 'sit' && this.seat?.id === seat.id ? null : [];
    if (plan === null) return [];                                   // already there
    if (this.posture === 'sit') plan.push(...this.#standUp());
    // Walk to the point in front of the seat, turn to face the way the seat faces (away from it), then back onto it.
    const path = makePath([[this.x, this.z], seat.stand], { radius: STAGE_MOVES.cornerRadius });
    if (path.length >= 0.01) plan.push(this.#turn(path.startHeading, STAGE_MOVES.turnFirst), this.#travel(path, Math.max(0.2, act.speed ?? 1)));
    plan.push(this.#turn(seat.yaw), this.#settle(), this.#lower(seat));
    return plan;
  }

  #lower(seat) {
    let t = 0; let from = null;
    const drop = seat.y - this.seatHeight;
    return {
      atomic: true,
      begin: () => {
        t = 0; from = { x: this.x, z: this.z, y: this.y };
        this.posture = 'sit'; this.legsFree = true; this.seat = seat;
        this.stance = 'sit'; this.stanceTime = STAGE_MOVES.sitTime * 0.9; this.handsRest = true;
        this.v = 0; this.remaining = 0;
      },
      update: (dt) => {
        t += dt;
        const u = Math.min(1, t / STAGE_MOVES.sitTime); const e = u * u * u * (u * (u * 6 - 15) + 10);
        this.x = from.x + (seat.x - from.x) * e; this.z = from.z + (seat.z - from.z) * e; this.y = from.y + (drop - from.y) * e;
        this.yawTarget = this.yaw + wrap(seat.yaw - this.yaw);
        return u >= 1;
      },
    };
  }

  #standUp() {
    let t = 0; let from = null;
    return [{
      atomic: true,
      begin: () => { t = 0; from = { x: this.x, z: this.z, y: this.y }; },
      update: (dt) => {
        const seat = this.seat;
        t += dt;
        const u = Math.min(1, t / STAGE_MOVES.sitTime); const e = u * u * u * (u * (u * 6 - 15) + 10);
        const to = seat ? seat.stand : [this.x, this.z];
        this.x = from.x + (to[0] - from.x) * e; this.z = from.z + (to[1] - from.z) * e; this.y = from.y * (1 - e);
        if (u > 0.4 && this.legsFree) {
          // Feet under him as he comes up: they take his weight from here.
          this.legsFree = false; this.posture = 'stand'; this.stance = 'stand'; this.stanceTime = 0.5; this.handsRest = false;
          this.gait.reset(this.x * this.H, this.z * this.H, this.yaw);
        }
        if (u < 1) return false;
        this.x = to[0]; this.z = to[1]; this.y = 0; this.seat = null;
        return true;
      },
    }, this.#settle()];
  }

  /**
   * Which way he turns his head, torso and eyes to see `lookAt` from where he stands, in degrees (turn: left is positive,
   * up: positive), or null while he looks straight ahead.
   */
  #lookAngles() {
    if (!this.lookAt) return null;
    let turn; let up;
    if (this.lookAt.viewer) {
      // The viewer is on the +z side, wherever he stands.
      turn = -this.yaw / RAD; up = 0;
      turn = ((turn + 180) % 360 + 360) % 360 - 180;
    } else {
      const [lx, ly, lz] = this.#bodyPoint(this.lookAt.point);
      turn = Math.atan2(lx, lz) / RAD;
      up = Math.atan2(ly - STAGE_MOVES.eyeHeight, Math.max(0.05, Math.hypot(lx, lz))) / RAD;
    }
    const sign = Math.sign(turn) || 1; const size = Math.min(150, Math.abs(turn));
    const head = Math.min(STAGE_MOVES.headMax, size * STAGE_MOVES.headShare);
    const torso = Math.min(STAGE_MOVES.torsoMax, Math.max(0, size - head) * 0.5);
    const eyes = Math.max(0, Math.min(1, (size - head - torso) / STAGE_MOVES.eyeTurn));
    return { turn: sign * size, head: sign * head, torso: sign * torso, eyes: sign * eyes, nod: -Math.max(-35, Math.min(40, up)), gazeY: Math.max(-1, Math.min(1, up / 30)) };
  }

  /** A world point as he sees it: { x: sideways (left positive), y: up from his soles, z: ahead }. */
  #bodyPoint(position) {
    const dx = position[0] - this.x; const dz = position[2] - this.z;
    const c = Math.cos(this.yaw); const s = Math.sin(this.yaw);
    return [dx * c - dz * s, position[1] - this.y, dx * s + dz * c];
  }

  /** Walk to where he can reach `point` ([x, y, z] world): the prop's entry socket if it has one, else a stride short of it. */
  #approach(prop, point, speed) {
    const entry = prop ? this.findTarget(`${prop}.entry`) : null;
    const stand = entry && entry.kind === 'entry' ? [entry.position[0], entry.position[2]] : null;
    const steps = [];
    const here = [this.x, this.z];
    const to = stand ?? (() => {
      const dx = here[0] - point[0]; const dz = here[1] - point[2]; const d = Math.hypot(dx, dz) || 1;
      return d > 0.4 ? [point[0] + (dx / d) * 0.4, point[2] + (dz / d) * 0.4] : here;
    })();
    const path = makePath([here, to], { radius: STAGE_MOVES.cornerRadius });
    if (path.length >= 0.01) steps.push(this.#turn(path.startHeading, STAGE_MOVES.turnFirst), this.#travel(path, Math.max(0.2, speed ?? 1)));
    steps.push({ begin: () => { this.v = 0; this.remaining = 0; }, update: () => { this.yawTarget = this.yaw + wrap(toward([this.x, this.z], [point[0], point[2]]) - this.yaw); return true; } }, this.#settle());
    return steps;
  }

  /** Move a hand where `aim()` says and wait for it to get there. `aim` runs when the step starts: () => { side, point: [x, y, z] world }. */
  #reach(aim, then) {
    let t = 0;
    return {
      begin: () => {
        t = 0; const { side, point } = aim();
        // His arms are short: below this height he stoops to reach (the stoop stance), and straightens up with the thing in his hand.
        if (point[1] - this.y < STAGE_MOVES.stoopBelow && this.posture === 'stand') { this.stance = 'stoop'; this.stanceTime = 0.45; }
        this.handWork = { side, world: this.#bodyPoint(point), travel: STAGE_MOVES.reachTime * 0.9 };
      },
      update: (dt) => {
        t += dt;
        if (t < STAGE_MOVES.reachTime) return false;
        then();
        if (this.posture === 'stand' && this.stance === 'stoop') { this.stance = 'stand'; this.stanceTime = 0.45; }
        return true;
      },
    };
  }

  #grab(act) {
    if (!act.to?.id) return this.#skip(act, 'grab needs a prop (an id such as ball1)');
    if (this.held) return this.#skip(act, `already holding ${this.held.prop}`);
    const direct = this.findTarget(act.to.id);
    const grip = direct?.kind === 'hand' ? direct : this.findTarget(`${act.to.id}.grip`);
    if (!grip || grip.kind !== 'hand') return this.#skip(act, `"${act.to.id}" has nothing to pick up`);
    const plan = this.posture === 'sit' ? this.#standUp() : [];
    plan.push(...this.#approach(grip.prop, grip.position, act.speed));
    let side = 'r';
    plan.push(this.#reach(() => {
      side = this.#bodyPoint(grip.position)[0] >= 0 ? 'l' : 'r';           // the nearer shoulder takes it
      return { side, point: grip.position };
    }, () => {
      this.held = { prop: grip.prop, side };
      this.#emit('grab', { prop: grip.prop, side });
      const [across, up, ahead] = STAGE_MOVES.carryAt;
      this.handWork = { side, world: [side === 'l' ? across : -across, up, ahead], travel: 0.5 };
    }), this.#wait(0.5));
    return plan;
  }

  #release(act) {
    if (!this.held) return this.#skip(act, 'he is not holding anything');
    const { prop, side } = this.held;
    let at = null;                                                          // where it goes down: [x, y, z] world, or null = just ahead of his feet
    let near = null;
    if (act.to?.id) {
      const target = this.findTarget(act.to.id);
      if (!target) return this.#skip(act, `"${act.to.id}" is not on the stage`);
      const surface = target.kind === 'surface' ? target : this.findTarget(`${act.to.id}.top`);
      const to = surface?.kind === 'surface' ? surface : target;
      at = [to.position[0], to.kind === 'surface' ? to.position[1] : 0, to.position[2]];
      near = to.prop;
    } else if (act.to?.point || act.to?.place) { const [x, z] = act.to.point ?? STAGE_PLACES[act.to.place]; at = [x, 0, z]; }
    const plan = this.posture === 'sit' ? this.#standUp() : [];
    if (at) plan.push(...this.#approach(near, at, act.speed));
    let place = null;
    plan.push(this.#reach(() => {
      place = at ?? [this.x + Math.sin(this.yaw) * 0.3, this.y, this.z + Math.cos(this.yaw) * 0.3];
      return { side, point: [place[0], place[1] + 0.08, place[2]] };
    }, () => {
      this.drops.push({ prop, position: place.map((n) => Math.round(n * 1e4) / 1e4), yaw: Math.round(((this.yaw / RAD) % 360 + 360) % 360) });
      this.held = null;
      this.#emit('release', { prop, side, position: place });
      this.handWork = null;
    }), this.#wait(0.4));
    return plan;
  }

  /** Where a thing is to look at: its centre if it is a prop, else its socket or mark (a little above the floor). */
  #lookPoint(id) {
    const center = this.findTarget(`${id}.center`);
    if (center) return center.position.slice();
    const target = this.findTarget(id);
    if (!target) return null;
    const p = target.position;
    return [p[0], target.kind === 'mark' || target.kind === 'entry' || target.kind === 'path' ? 0.2 : p[1], p[2]];
  }

  #look(act) {
    const to = act.to;
    if (!to) return this.#skip(act, 'look needs something to look at');
    if (to.ahead) this.lookAt = null;
    else if (to.viewer) this.lookAt = { viewer: true };
    else if (to.point) this.lookAt = { point: [to.point[0], STAGE_MOVES.eyeHeight, to.point[1]] };
    else if (to.place) this.lookAt = { point: [STAGE_PLACES[to.place][0], STAGE_MOVES.eyeHeight, STAGE_PLACES[to.place][1]] };
    else if (to.id) {
      const point = this.#lookPoint(to.id);
      if (!point) return this.#skip(act, `"${to.id}" is not on the stage`);
      this.lookAt = { point };
    } else return this.#skip(act, 'look needs something to look at');
    return [this.#wait(0.45)];
  }

  #wait(seconds) { let t = 0; return { begin: () => { t = 0; }, update: (dt) => { t += dt; return t >= seconds; } }; }

  #planMove(act) {
    if (act.do === 'turn') {
      const where = this.#where(act.to);
      if (!where) return this.#skip(act, `"${act.to.id ?? '?'}" is not on the stage`);
      let yaw;
      if (where.viewer) yaw = 0;
      else if (where.yaw !== undefined && !where.named) yaw = where.yaw;
      else yaw = toward([this.x, this.z], where.point);
      return [this.#turn(yaw), this.#settle()];
    }
    if (act.do !== 'walk') return this.#skip(act, `unknown act "${act.do}"`);
    const where = this.#where(act.to);
    if (!where || !where.point) return this.#skip(act, `"${act.to?.id ?? '?'}" is not on the stage`);
    const points = where.path ? [[this.x, this.z], ...where.path] : [[this.x, this.z], where.point];
    const path = makePath(points, { radius: STAGE_MOVES.cornerRadius });
    if (path.length < 0.01) {
      // Already there: only the facing is left to do.
    }
    // Final facing: said (degrees / keep / viewer / name), else the target's own, else the viewer.
    let end;
    const face = act.face;
    if (face === 'keep') end = null;
    else if (face === 'viewer') end = 0;
    else if (typeof face === 'number') end = face * RAD;
    else if (face?.toward) { const spot = this.#where(face.toward); end = spot?.point ? { toward: spot.point } : null; }
    else if (where.path) end = null;
    else if (where.yaw !== undefined) end = where.yaw;
    else end = 0;
    const speed = Math.max(0.2, act.speed ?? 1);
    const plan = [];
    if (path.length >= 0.01) {
      plan.push(this.#turn(path.startHeading, STAGE_MOVES.turnFirst), this.#travel(path, speed));
    }
    if (end !== null) plan.push(this.#turnTo(() => (typeof end === 'object' ? toward([this.x, this.z], end.toward) : end)));
    plan.push(this.#settle());
    return plan;
  }

  /** Turn on the spot to `yaw`; with `minimum`, only when the way round is further than that. */
  #turn(yaw, minimum = 0) { return this.#turnTo(() => yaw, minimum); }

  #turnTo(getYaw, minimum = 0) {
    let target = 0;
    return {
      begin: () => { target = getYaw(); this.v = 0; this.remaining = 0; if (Math.abs(wrap(target - this.yaw)) <= minimum) { this.yawTarget = this.yaw; target = this.yaw; } else this.yawTarget = this.yaw + wrap(target - this.yaw); },
      update: () => Math.abs(this.yaw - this.yawTarget) < STAGE_MOVES.yawTolerance,
    };
  }

  #travel(path, speed) {
    let s = 0;
    const top = this.walkSpeed * speed;
    return {
      begin: () => { s = 0; },
      update: (dt) => {
        const left = path.length - s;
        const stopping = Math.sqrt(2 * STAGE_MOVES.deceleration * top * Math.max(0, left));
        const want = Math.min(top, stopping);
        this.v = approach(this.v, want, STAGE_MOVES.acceleration * top * dt * (want > this.v ? 1 : STAGE_MOVES.deceleration / STAGE_MOVES.acceleration));
        if (this.v < 0.05 * top && left > 0.02) this.v = Math.max(this.v, 0.05 * top);       // never stalls short of the end
        s = Math.min(path.length, s + this.v * dt);
        const at = path.at(s);
        this.x = at.x; this.z = at.z;
        this.yawTarget = this.yaw + wrap(at.heading - this.yaw);
        this.remaining = path.length - s;
        if (path.length - s <= STAGE_MOVES.arrive) {
          const end = path.at(path.length);
          this.x = end.x; this.z = end.z; this.v = 0; this.remaining = 0;
          return true;
        }
        return false;
      },
    };
  }

  /** Wait for the feet to come to rest. */
  #settle() { return { begin: () => { this.v = 0; this.remaining = 0; }, update: () => this.gait.settled && Math.abs(this.yaw - this.yawTarget) < STAGE_MOVES.yawTolerance }; }

  // ---- frame -------------------------------------------------------------------------------

  #emit(type, detail = {}) { this.onEvent?.({ type, ...detail }); }
  #note(message) { this.#emit('note', { message }); }

  #blankFrame() {
    const hand = () => ({ active: false, rest: null, x: 0, y: 0, nx: 0, ny: -1, grip: null, soft: false, travel: 0.4 });
    this.hands = { l: hand(), r: hand() };
    const foot = () => ({ free: false, x: 0, z: 0, rise: 0, pitch: 0, yaw: 0 });
    return { x: 0, y: 0, z: 0, yaw: 0, busy: false, speed: 0, posture: 'stand', stance: 'stand', stanceTime: 0.4, feet: { l: foot(), r: foot() }, hands: this.hands, balance: 0, effort: 0, phase: 0, lead: 0, held: null, look: null };
  }

  #fillFrame() {
    const f = this.frame; const H = this.H;
    f.x = this.x; f.y = this.y; f.z = this.z; f.yaw = this.yaw; f.busy = this.busy; f.speed = this.v;
    f.posture = this.posture; f.stance = this.stance; f.stanceTime = this.stanceTime;
    for (const side of ['l', 'r']) {
      const hand = this.hands[side];
      const work = this.handWork?.side === side ? this.handWork : null;
      hand.world = work ? work.world : null;
      hand.active = Boolean(work) || this.handsRest;
      hand.rest = work || !this.handsRest ? null : 'thigh';
      hand.soft = !work; hand.travel = work ? work.travel : 0.7;
    }
    f.held = this.held;
    f.look = this.#lookAngles();
    // The gait works in world axes; the model is turned by the body's yaw, so its feet are given in the turned frame.
    const sin = Math.sin(this.yaw); const cos = Math.cos(this.yaw);
    for (const side of ['l', 'r']) {
      const foot = this.gait.feet[side]; const out = f.feet[side];
      const dx = foot.x - this.x * H; const dz = foot.z - this.z * H;
      out.x = dx * cos - dz * sin; out.z = dx * sin + dz * cos;
      out.rise = foot.rise; out.pitch = foot.pitch; out.yaw = foot.yaw - this.yaw; out.free = this.legsFree;
    }
    f.balance = this.gait.balance; f.effort = this.gait.effort; f.phase = this.gait.phase; f.lead = this.gait.lead;
    return f;
  }
}
