// Schedules the motions of a beat on the puppet, in sync with its speech.
//
// Time-anchored motions ("at": seconds) are scheduled when the beat begins.
// Word-anchored motions ("on": "know") wait until the sentence containing the
// word starts playing; then the stroke is timed so that it *arrives* as the
// word is spoken, the way co-speech gestures land on the stressed word.
// Desktop acts ("act": push that window) are handed to the stage when the beat
// begins; the stage plays them out in its own time (see settled()).
import { tokenizeWords, findAnchor } from './word-timing.js';
import { CHANNEL_INDEX, CHANNELS } from './puppet-spec.js';

const DEFAULT_REACH_DURATION = 0.7;
const STRESS_POINT = 0.3;            // how far into the word the stroke lands

export class BeatPerformer {
  /**
   * @param puppet  PuppetController-like: scheduleMove, scheduleReach, releaseOwners, releaseAll, releasePart, autoDuration
   * @param face    { setExpression(name), blink() } (optional)
   * @param stage   desktop stage (optional, may be set later): { active, enqueue(act) -> id, whenDone(ids) -> Promise, cancel() }
   * @param onWarning (message) => void
   */
  constructor({ puppet, face = null, stage = null, onWarning = null }) {
    this.puppet = puppet;
    this.face = face;
    this.stage = stage;
    this.onWarning = onWarning;
    this.beats = new Map();
    this.timed = [];                   // deferred actions: { time, run }
    this.acts = new Map();             // beat id -> ids of the acts it started
  }

  #owner(beatId, hold, index) {
    const kind = hold === 'beat' ? 'beat' : hold === 'keep' ? 'keep' : 'timed';
    return `b${beatId}:${kind}:${index}`;
  }

  #defer(time, run) {
    this.timed.push({ time, run });
    this.timed.sort((a, b) => a.time - b.time);
  }

  /**
   * Another body takes over (the character on screen was exchanged): everything that was
   * scheduled or held belonged to the previous one and is dropped. Call cancel() first if a
   * beat may still be playing.
   */
  setPuppet(puppet) {
    this.beats.clear();
    this.timed.length = 0;
    this.acts.clear();
    this.puppet = puppet;
  }

  /** Run deferred actions that are due. Call once per frame. */
  update(now) {
    while (this.timed.length && this.timed[0].time <= now) this.timed.shift().run(now);
  }

  /** A beat starts now (its speech, if any, is about to play). */
  begin(beat, beatId, now) {
    const words = tokenizeWords(beat.say || '');
    const state = { beat, words, pending: [], start: now };
    this.beats.set(beatId, state);
    if (beat.reset) this.puppet.releaseAll(now);
    if (beat.face && this.face) this.face.setExpression(beat.face);
    if (beat.acts?.length) {
      if (this.stage?.active) this.acts.set(beatId, beat.acts.map((act) => this.stage.enqueue(act)));
      else this.onWarning?.(`"${beat.acts.map((act) => act.do).join('", "')}" needs desktop mode; ignored.`);
    }
    beat.motions.forEach((motion, index) => {
      if (motion.at && motion.at.word !== undefined) {
        const wordIndex = findAnchor(words, motion.at.word, motion.at.n || 1);
        if (wordIndex < 0) {
          this.onWarning?.(`"${motion.at.word}" is not in the spoken text; that motion starts with the sentence instead.`);
          this.#schedule(beatId, motion, index, now, false);
        } else {
          state.pending.push({ motion, index, wordIndex });
        }
      } else {
        this.#schedule(beatId, motion, index, now + (motion.at?.t || 0), false);
      }
    });
    return state;
  }

  /**
   * A chunk of the beat's speech started playing.
   * @param span    { start, end } character range of the chunk within beat.say
   * @param timings per-word { time, endTime } for the chunk's words, in order, relative to the chunk's audio
   */
  speech(beatId, span, timings, now) {
    const state = this.beats.get(beatId);
    if (!state) return;
    const first = state.words.findIndex((word) => word.start >= span.start);
    if (first < 0) return;
    const remaining = [];
    for (const item of state.pending) {
      const local = item.wordIndex - first;
      const word = state.words[item.wordIndex];
      if (word.start < span.start || word.start >= span.end) { remaining.push(item); continue; }
      const timing = timings[local];
      const time = timing ? timing.time + STRESS_POINT * Math.max(0, timing.endTime - timing.time) : 0;
      this.#schedule(beatId, item.motion, item.index, now + time + (item.motion.at.offset || 0), true, now);
    }
    state.pending = remaining;
  }

  /** The beat's speech finished: let go of everything held "for the beat". */
  end(beatId, now) {
    const state = this.beats.get(beatId);
    if (!state) return;
    this.beats.delete(beatId);
    const prefix = `b${beatId}:beat:`;
    this.puppet.releaseOwners((owner) => typeof owner === 'string' && owner.startsWith(prefix), now);
  }

  /**
   * Resolves when the desktop acts a beat started have played out (at once if it started none).
   * A beat is over when its sentence has been spoken and its act is done.
   */
  settled(beatId) {
    const ids = this.acts.get(beatId);
    this.acts.delete(beatId);
    return ids?.length && this.stage ? this.stage.whenDone(ids) : Promise.resolve();
  }

  /** Stop everything: drop pending motions, relax the puppet, bring what he is doing on the desktop to a safe end. */
  cancel(now) {
    this.beats.clear();
    this.timed.length = 0;
    this.acts.clear();
    this.puppet.releaseAll(now);
    this.stage?.cancel();
  }

  /**
   * @param anchor   time the motion is anchored to
   * @param arrive   true: the stroke should *arrive* at `anchor` (word sync); false: it starts there
   * @param earliest lower bound for the start time
   */
  #schedule(beatId, motion, index, anchor, arrive, earliest = anchor) {
    const { puppet } = this;
    const owner = this.#owner(beatId, motion.hold, index);
    switch (motion.kind) {
      case 'move': {
        const channel = CHANNEL_INDEX[motion.channel];
        if (channel === undefined) return;
        let start = anchor;
        if (arrive) {
          const travel = motion.dur ?? puppet.autoDuration(channel, motion.target);
          start = Math.max(earliest, anchor - travel);
        }
        puppet.scheduleMove({ channel, target: motion.target, start, dur: motion.dur, hold: motion.hold, back: motion.back, ease: motion.ease, repeat: motion.repeat, alt: motion.alt, owner });
        break;
      }
      case 'reach': {
        const travel = motion.dur ?? DEFAULT_REACH_DURATION;
        const start = arrive ? Math.max(earliest, anchor - travel) : anchor;
        try {
          puppet.scheduleReach({ side: motion.side, target: motion.target, contact: motion.contact, gap: motion.gap, start, dur: travel, hold: motion.hold, back: motion.back, owner });
        } catch (error) {
          this.onWarning?.(error.message);
        }
        break;
      }
      case 'face':
        this.#defer(anchor, () => this.face?.setExpression(motion.expression));
        break;
      case 'blink':
        for (let k = 0; k < (motion.repeat || 1); k += 1) this.#defer(anchor + k * 0.28, () => this.face?.blink?.());
        break;
      case 'release':
        this.#defer(anchor, (time) => {
          if (motion.scope === 'all') puppet.releaseAll(time, motion.back);
          else puppet.releasePart(motion.scope, time, motion.back);
        });
        break;
      default:
        break;
    }
  }
}

/** Longest time (seconds from beat start) any time-anchored motion of a beat needs. */
export function motionSpan(beat) {
  let span = 0;
  for (const motion of beat.motions) {
    const start = motion.at?.t || 0;
    const travel = motion.dur ?? (motion.kind === 'reach' ? DEFAULT_REACH_DURATION : 0.5);
    const hold = typeof motion.hold === 'number' ? motion.hold : 0;
    const strokes = motion.repeat || 1;
    span = Math.max(span, start + travel * (motion.alt ? strokes : 2 * strokes - 1) + hold + (motion.back ?? travel));
  }
  return span;
}

export { CHANNELS };
