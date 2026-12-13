// Footsteps. Decides where each foot is while Cornelius walks, stops, turns on
// the spot or shuffles along behind a window he is pushing.
//
// The body is moved by whoever owns this object (core/desktop-actor.js); the
// gait only follows: a planted foot stays exactly where it was put down, a
// foot whose turn it is swings to where the body will need it next. Because a
// planted foot is never moved, it cannot slide, whatever the body's speed
// profile, the frame rate or the direction (he walks backwards when pulling).
// When the body stops, the next steps land on the standing spots, so every
// walk ends with the feet together; a body that only turns makes the feet
// step round with it.
//
// Coordinates: the ground plane, in pixels. x is the stage's x; z is depth
// toward the viewer, which an orthographic front view does not show but the
// legs need (he walks at an angle to the screen). Angles are radians about the
// vertical, 0 = facing the viewer, positive toward his own left (stage right).
//
// The numbers (stride, cadence, time on the ground, lift, foot roll) are
// measured from the walking mocap clip; see scripts/analyze-mocap.js.
import { approach, clamp, lerp, smoothstep } from './desktop-geometry.js';

const FEET = [['l', 1, 0], ['r', -1, 0.5]];        // side, which way it lies from the centre line (his left = +1), when its swing begins
const HEEL_OFF = 0.6;                               // share of the time on the ground after which the heel starts to rise
const mod1 = (value) => value - Math.floor(value);
const ease = (t) => t * t * (3 - 2 * t);

function makeFoot() {
  return {
    x: 0, z: 0, rise: 0, pitch: 0, yaw: 0, planted: true,      // where the ankle is now (rise: above its flat-footed height)
    px: 0, pz: 0, pyaw: 0, heel: 0,                             // where the foot stands flat when planted; how far its heel is up
    swinging: false, stepped: false, u: 0, off: 0,
    from: { x: 0, z: 0, rise: 0, pitch: 0, yaw: 0 }, reach: 0,
  };
}

export class Gait {
  /**
   * @param params lengths in pixels, angles in radians:
   *   { stride, cycle (seconds per stride at `speed`), speed (px/s), duty (share of a stride a foot is on the ground),
   *     lift, pitch (largest foot roll), halfWidth / walkHalfWidth (ankles from the centre line, standing / walking),
   *     back (ankles in front of the centre line; negative = behind), ankleHeight, ballAhead, tolerance }
   */
  constructor(params) {
    this.params = { tolerance: 1.5, ...params };
    this.feet = { l: makeFoot(), r: makeFoot() };
    this.phase = 0;
    this.settled = true;
    this.effort = 0;            // 0 standing .. 1 walking at full pace (smoothed)
    this.balance = 0;           // -1..1: positive while the left foot is the one in front
    this.lead = 0;              // how far in front of the body a foot is put down (eased), pixels
    this.steps = 0;             // footfalls so far
    this.reset(0, 0, 0);
  }

  /** Where a foot stands when the body is at (x, z) facing `yaw`. `narrow` 0 = standing width, 1 = walking width. */
  #spot(sign, x, z, yaw, narrow, out) {
    const { halfWidth, walkHalfWidth, back } = this.params;
    const side = lerp(halfWidth, walkHalfWidth ?? halfWidth, narrow) * sign;
    const sin = Math.sin(yaw); const cos = Math.cos(yaw);
    out.x = x + cos * side + sin * back;
    out.z = z - sin * side + cos * back;
    return out;
  }

  /** Both feet on their standing spots, now. */
  reset(x, z, yaw) {
    const spot = { x: 0, z: 0 };
    for (const [side, sign] of FEET) {
      const foot = this.feet[side];
      this.#spot(sign, x, z, yaw, 0, spot);
      Object.assign(foot, { x: spot.x, z: spot.z, px: spot.x, pz: spot.z, rise: 0, pitch: 0, yaw, pyaw: yaw, heel: 0, planted: true, swinging: false, stepped: false, u: 0, off: 0 });
    }
    this.settled = true; this.effort = 0; this.balance = 0; this.lead = 0;
  }

  /** The ground he stands on moved (he is riding a window). */
  shift(dx) {
    if (!dx) return;
    for (const [side] of FEET) {
      const foot = this.feet[side];
      foot.x += dx; foot.px += dx; foot.from.x += dx;
    }
  }

  /**
   * @param dt      seconds
   * @param body    { x, z, vx, vz (px/s), yaw, remaining (px still to go along the direction of travel; Infinity if unknown), stride (scale, default 1) }
   */
  update(dt, body) {
    const p = this.params;
    const { x, z, yaw } = body;
    const vx = body.vx || 0; const vz = body.vz || 0;
    const speed = Math.hypot(vx, vz);
    const moving = speed > 0.03 * p.speed;
    const ratio = clamp(speed / p.speed, 0, 1.4);
    this.effort += (Math.min(1, ratio) - this.effort) * (1 - Math.exp(-dt * 7));
    if (this.effort < 1e-4 && !moving) this.effort = 0;
    const narrow = smoothstep(0.15, 0.7, this.effort);
    const stride = p.stride * (body.stride ?? 1) * (0.45 + 0.55 * Math.min(1, ratio));
    const swingShare = 1 - p.duty;
    const sin = Math.sin(yaw); const cos = Math.cos(yaw);
    const dirX = moving ? vx / speed : sin; const dirZ = moving ? vz / speed : cos;
    const remaining = Math.max(0, body.remaining ?? Infinity);
    const spot = this.spot || (this.spot = { x: 0, z: 0 });

    // Does any foot have somewhere to go?
    let pending = moving;
    let furthest = null; let furthestBy = 0;
    for (const [side, sign] of FEET) {
      const foot = this.feet[side];
      if (foot.swinging) { pending = true; continue; }
      this.#spot(sign, x, z, yaw, narrow, spot);
      const off = Math.hypot(foot.px - spot.x, foot.pz - spot.z);
      foot.off = off;
      if (off > p.tolerance) { pending = true; if (off > furthestBy) { furthestBy = off; furthest = side; } }
      if (foot.heel > 1e-3) pending = true;
    }
    this.lead += ((moving ? (stride * p.duty) / 2 : 0) - this.lead) * (1 - Math.exp(-dt * 7));
    if (this.lead < 1e-3 && !moving) this.lead = 0;
    if (!pending) {
      this.settled = true;
      for (const [side] of FEET) { const foot = this.feet[side]; foot.heel = 0; foot.pitch = 0; foot.rise = 0; foot.x = foot.px; foot.z = foot.pz; }
      this.#balance(x, z, sin, cos);
      return;
    }
    if (this.settled) {
      // Setting off: the foot on the side he is heading for goes first (it opens
      // the stance); when he is only shuffling, the one that is furthest out.
      this.settled = false;
      const toLeft = dirX * cos - dirZ * sin;
      const first = moving && Math.abs(toLeft) > 0.05 ? (toLeft > 0 ? 'l' : 'r') : (furthest || 'l');
      this.phase = first === 'l' ? 0 : 0.5;
      for (const [side] of FEET) this.feet[side].stepped = false;
    }
    // Steps keep their own pace when the body is slow: the first step of a walk and the
    // shuffle that closes it are quick, and no foot hangs in the air as he comes to a stop.
    const cadence = Math.max(speed / Math.max(stride, 1e-6), (1.5 - 0.65 * this.effort) / p.cycle);
    this.phase = mod1(this.phase + cadence * dt);
    const lead = moving ? (stride * p.duty) / 2 : 0;
    const roll = p.pitch * smoothstep(0.3, 0.85, this.effort);

    for (const [side, sign, start] of FEET) {
      const foot = this.feet[side];
      const local = mod1(this.phase - start);
      const inSwing = local < swingShare;
      if (!foot.swinging) {
        if (!inSwing) foot.stepped = false;
        else if (!foot.stepped && (moving || foot.off > p.tolerance)) {
          foot.swinging = true; foot.stepped = true; foot.planted = false; foot.heel = 0;
          foot.from.x = foot.x; foot.from.z = foot.z; foot.from.rise = foot.rise; foot.from.pitch = foot.pitch; foot.from.yaw = foot.yaw;
        }
      }
      if (foot.swinging) {
        const u = inSwing ? local / swingShare : 1;
        // Where the body will be when this foot comes down, and half a step beyond
        // it (the body then passes over the foot) - but never past where he is going.
        const ahead = Math.min(speed * ((1 - u) * swingShare) / cadence + lead, remaining);
        this.#spot(sign, x + dirX * ahead, z + dirZ * ahead, yaw, narrow, spot);
        if (u >= 1) {
          foot.swinging = false; foot.planted = true; foot.u = 0; foot.heel = 0;
          foot.px = spot.x; foot.pz = spot.z; foot.pyaw = yaw;
          foot.x = spot.x; foot.z = spot.z; foot.rise = 0; foot.pitch = 0; foot.yaw = yaw;
          this.steps += 1;
        } else {
          const e = ease(u);
          foot.u = u;
          foot.x = lerp(foot.from.x, spot.x, e); foot.z = lerp(foot.from.z, spot.z, e);
          const reach = Math.hypot(spot.x - foot.from.x, spot.z - foot.from.z);
          const height = p.lift * clamp(reach / (0.5 * p.stride), 0.3, 1);
          foot.rise = lerp(foot.from.rise, 0, e) + height * Math.sin(Math.PI * u);
          // Toes down as the foot leaves the ground, up a little as it reaches forward, flat as it lands.
          foot.pitch = lerp(foot.from.pitch, 0, e) + 0.45 * roll * Math.sin(Math.PI * u) * Math.sin(Math.PI * u) * (u > 0.35 ? 1 : u / 0.35);
          let turn = yaw - foot.from.yaw; turn -= Math.round(turn / (2 * Math.PI)) * 2 * Math.PI;
          foot.yaw = foot.from.yaw + turn * e;
        }
      } else {
        // On the ground: flat, then rolling up onto the ball of the foot before it lifts.
        // (Eased, so a heel that is up when he stops or sets off again never snaps.)
        const stance = (local - swingShare) / (1 - swingShare);
        foot.heel = approach(foot.heel, moving ? roll * smoothstep(HEEL_OFF, 1, stance) : 0, dt * 4);
        const angle = foot.heel;
        const forward = p.ballAhead * (1 - Math.cos(angle)) + p.ankleHeight * Math.sin(angle);
        foot.x = foot.px + Math.sin(foot.pyaw) * forward; foot.z = foot.pz + Math.cos(foot.pyaw) * forward;
        foot.rise = p.ballAhead * Math.sin(angle) - p.ankleHeight * (1 - Math.cos(angle));
        foot.pitch = -angle; foot.yaw = foot.pyaw;
      }
    }
    this.#balance(x, z, sin, cos);
  }

  #balance(x, z, sin, cos) {
    const { l, r } = this.feet;
    const span = this.params.stride * this.params.duty;
    this.balance = clamp((((l.x - r.x) * sin + (l.z - r.z) * cos)) / Math.max(span, 1e-6), -1, 1);
  }
}

/** Gait parameters in pixels from the mocap profile's `gait` section and the body's proportions. */
export function gaitParams(profileGait, metrics, heightPx, modelHeight = 1) {
  const px = (modelUnits) => (modelUnits / modelHeight) * heightPx;
  return {
    stride: px(profileGait.strideLength), cycle: profileGait.cycleSeconds, speed: px(profileGait.speed), duty: profileGait.duty,
    lift: px(profileGait.stepLift), pitch: (profileGait.footPitch * Math.PI) / 180,
    halfWidth: metrics.stanceHalfWidth * heightPx, walkHalfWidth: px(profileGait.stanceHalfWidth), back: metrics.stanceBack * heightPx,
    ankleHeight: metrics.ankleHeight * heightPx, ballAhead: metrics.ballAhead * heightPx,
    tolerance: Math.max(1, 0.006 * heightPx),
  };
}
