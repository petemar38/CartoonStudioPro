// Channel timeline: turns scheduled moves into smooth joint trajectories.
//
// Every channel always has a value. A move is a minimum-jerk (quintic) blend
// from the channel's *current* position/velocity/acceleration to a target, so
// a move that interrupts another never pops. The supplied mocap clips confirm
// the profile: their strokes have a peak/mean velocity ratio of ~1.9 against
// 1.875 for minimum jerk (see renderer/puppet/mocap-profile.js).
import { CHANNELS, CHANNEL_COUNT } from './joints.js';

export const EASES = Object.freeze(['smooth', 'linear', 'snap', 'bounce']);
const MIN_DURATION = 0.06;

const BOUNCE_OVERSHOOT = 0.12;      // "bounce" overshoots by this fraction, then settles
const BOUNCE_TRAVEL = 0.7;          // share of the duration spent reaching the overshoot
/** Peak velocity of each ease relative to amplitude / duration (minimum jerk = 1.875). */
const PEAK_FACTOR = { smooth: 1.875, linear: 1, snap: 3, bounce: (1.875 * (1 + BOUNCE_OVERSHOOT)) / BOUNCE_TRAVEL };

function easeValue(ease, s) {
  if (ease === 'linear') return s;
  const k = 1 - s;                  // "snap": fast start, soft landing
  return 1 - k * k * k;
}

export class ChannelTimeline {
  /**
   * @param rest   Float64Array of neutral values (CHANNEL_COUNT)
   * @param pace   (channelIndex) => peak velocity ceiling in units/second
   */
  constructor(rest, pace) {
    this.rest = Float64Array.from(rest);
    this.pace = pace;
    this.pos = Float64Array.from(rest);
    this.vel = new Float64Array(CHANNEL_COUNT);
    this.acc = new Float64Array(CHANNEL_COUNT);
    this.drive = new Float64Array(CHANNEL_COUNT);
    this.owner = new Array(CHANNEL_COUNT).fill(null);
    this.segment = new Array(CHANNEL_COUNT).fill(null);
    this.queue = [];
    this.sequence = 0;
    this.now = 0;
  }

  /** Default travel time for a move of `amplitude` on a channel (seconds). */
  autoDuration(channel, amplitude, baseline = 0.4) {
    return Math.max(baseline, (1.875 * Math.abs(amplitude)) / this.pace(channel));
  }

  /** Shortest travel time the governor allows (explicit `dur` may be 2x the default pace). */
  minDuration(channel, amplitude, ease = 'smooth') {
    return Math.max(MIN_DURATION, ((PEAK_FACTOR[ease] || 1.875) * Math.abs(amplitude)) / (2 * this.pace(channel)));
  }

  /**
   * Queue a move. `event`: { time, channel, target, dur|null, ease, owner, release }
   * A release only fires if `owner` still owns the channel when it comes due.
   */
  schedule(event) {
    const entry = { ease: 'smooth', dur: null, release: false, owner: null, ...event, order: this.sequence += 1 };
    const channel = CHANNELS[entry.channel];
    if (!channel) throw new RangeError(`Unknown channel index ${entry.channel}`);
    if (!entry.release) entry.target = Math.min(channel.max, Math.max(channel.min, Number(entry.target)));
    let i = this.queue.length;
    while (i > 0 && (this.queue[i - 1].time > entry.time || (this.queue[i - 1].time === entry.time && this.queue[i - 1].order > entry.order))) i -= 1;
    this.queue.splice(i, 0, entry);
    return entry;
  }

  /** Release every channel held by an owner (or by any owner matching the predicate). */
  releaseOwners(match, time, back = null) {
    const test = typeof match === 'function' ? match : (owner) => owner === match;
    // Moves that came due since the last frame take their channels first;
    // otherwise they would start after this release and never be let go.
    while (this.queue.length && this.queue[0].time <= time) this.#begin(this.queue.shift());
    for (let channel = 0; channel < CHANNEL_COUNT; channel += 1) {
      if (this.owner[channel] !== null && test(this.owner[channel])) {
        this.schedule({ time, channel, release: true, owner: this.owner[channel], dur: back });
      }
    }
    // Drop that owner's moves that have not started yet.
    this.queue = this.queue.filter((entry) => entry.release || entry.time <= time || !test(entry.owner));
  }

  releaseAll(time, back = null) {
    this.releaseOwners(() => true, time, back);
  }

  hasPending() {
    return this.queue.length > 0 || this.segment.some(Boolean);
  }

  /**
   * Change the value a channel relaxes to (sitting down, bracing against a
   * window: the "rest" pose is not always the standing one). A channel nothing
   * holds travels there with the usual minimum-jerk blend, from wherever it is;
   * a held channel simply returns to the new value when it is released.
   */
  setRest(channel, value, time, dur = null) {
    const limit = CHANNELS[channel];
    if (!limit) throw new RangeError(`Unknown channel index ${channel}`);
    const rest = Math.min(limit.max, Math.max(limit.min, Number(value)));
    if (this.rest[channel] === rest) return;
    this.rest[channel] = rest;
    if (this.owner[channel] !== null) return;
    this.#evaluate(channel, time);
    const amplitude = rest - this.pos[channel];
    const duration = Math.max(dur ?? this.autoDuration(channel, amplitude), this.minDuration(channel, amplitude));
    this.#quintic(channel, time, duration, rest);
    // Nobody is directing the joint: idle motion keeps its strength and a leg keeps standing on its foot.
    this.segment[channel].passive = true;
  }

  #begin(entry) {
    const channel = entry.channel;
    if (entry.release) {
      if (this.owner[channel] !== entry.owner) return;
      this.owner[channel] = null;
    } else {
      this.owner[channel] = entry.owner;
    }
    // Bring the trajectory state up to the entry's start time first.
    this.#evaluate(channel, entry.time);
    const target = entry.release ? this.rest[channel] : entry.target;
    const ease = entry.release ? 'smooth' : (entry.ease || 'smooth');
    const amplitude = target - this.pos[channel];
    let duration = entry.dur ?? this.autoDuration(channel, amplitude, entry.release ? 0.5 : 0.4);
    duration = Math.max(duration, this.minDuration(channel, amplitude, ease));
    if (ease === 'bounce') {
      // Minimum-jerk run past the target, then a short settle back onto it.
      const limit = CHANNELS[channel];
      const overshoot = Math.min(limit.max, Math.max(limit.min, target + amplitude * BOUNCE_OVERSHOOT));
      this.#quintic(channel, entry.time, duration * BOUNCE_TRAVEL, overshoot);
      this.segment[channel].settle = { target, T: duration * (1 - BOUNCE_TRAVEL) + 0.12 };
    } else if (ease === 'smooth') {
      this.#quintic(channel, entry.time, duration, target);
    } else {
      this.segment[channel] = { t0: entry.time, T: duration, p0: this.pos[channel], target, ease };
    }
  }

  /** Minimum-jerk segment from the channel's current position/velocity/acceleration. */
  #quintic(channel, t0, T, target) {
    const p0 = this.pos[channel]; const v0 = this.vel[channel]; const a0 = this.acc[channel];
    const amplitude = target - p0;
    const T2 = T * T; const T3 = T2 * T;
    this.segment[channel] = {
      t0, T, p0, target, ease: 'smooth',
      c1: v0,
      c2: a0 / 2,
      c3: (20 * amplitude - 12 * v0 * T - 3 * a0 * T2) / (2 * T3),
      c4: (-30 * amplitude + 16 * v0 * T + 3 * a0 * T2) / (2 * T3 * T),
      c5: (12 * amplitude - 6 * v0 * T - a0 * T2) / (2 * T3 * T2),
    };
  }

  #evaluate(channel, time) {
    const segment = this.segment[channel];
    if (!segment) return;
    const t = time - segment.t0;
    if (t >= segment.T) {
      this.pos[channel] = segment.target; this.vel[channel] = 0; this.acc[channel] = 0;
      this.segment[channel] = null;
      if (segment.settle) {
        this.#quintic(channel, segment.t0 + segment.T, segment.settle.T, segment.settle.target);
        this.#evaluate(channel, time);
      }
      return;
    }
    if (t <= 0) return;
    if (segment.ease === 'smooth') {
      const { p0, c1, c2, c3, c4, c5 } = segment;
      this.pos[channel] = p0 + t * (c1 + t * (c2 + t * (c3 + t * (c4 + t * c5))));
      this.vel[channel] = c1 + t * (2 * c2 + t * (3 * c3 + t * (4 * c4 + t * 5 * c5)));
      this.acc[channel] = 2 * c2 + t * (6 * c3 + t * (12 * c4 + t * 20 * c5));
    } else {
      const s = t / segment.T; const h = 1e-3;
      const span = segment.target - segment.p0;
      this.pos[channel] = segment.p0 + span * easeValue(segment.ease, s);
      this.vel[channel] = (span * (easeValue(segment.ease, Math.min(1, s + h)) - easeValue(segment.ease, Math.max(0, s - h)))) / (2 * h * segment.T);
      this.acc[channel] = 0;
    }
  }

  /** Advance to `now` (seconds on the puppet clock). */
  advance(now, dt) {
    while (this.queue.length && this.queue[0].time <= now) this.#begin(this.queue.shift());
    const blend = 1 - Math.exp(-Math.max(0, dt) * 6);
    for (let channel = 0; channel < CHANNEL_COUNT; channel += 1) {
      this.#evaluate(channel, now);
      const segment = this.segment[channel];
      const held = this.owner[channel] !== null || (segment !== null && !segment.passive) ? 1 : 0;
      this.drive[channel] += (held - this.drive[channel]) * blend;
    }
    this.now = now;
  }
}
