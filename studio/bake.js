// Bake: run a script through the real director, performer and puppet on a
// virtual clock at a fixed frame rate, and record every frame into a PoseTrack.
//
// Nothing here waits for a speech server or the wall clock: speech clips come
// from the cache (studio/speech-resolver.js), the clock only moves when a clip
// plays or the director sleeps, and the idle motion uses a seeded random
// source. The same script, speech, seed and rate always bake the same frames.
//
// The caller supplies the body: `makeMotion({ random })` returns a fresh
// ProceduralMotion on its own copy of the model, in its rest pose. (The
// studio page bakes on a clone of the character, never on the one on screen.)
import { PerformanceDirector } from '../core/director.js';
import { BeatPerformer } from '../core/performer.js';
import { VirtualTransport } from '../core/virtual-transport.js';
import { normalizeMouthCues, visemeAtTime } from '../renderer/visemes.js';
import { seededRandom } from '../renderer/motion.js';
import { PoseTrack, VISEMES } from './pose-track.js';

export const DEFAULT_BAKE = Object.freeze({ fps: 30, seed: 1, tail: 0.8, motionAmount: 0.8 });

/**
 * @param options {
 *   items          Script#normalized(): [{ id, beat, warnings }]
 *   speech         SpeechCache with every sentence resolved
 *   voice, speed   cache key parts
 *   makeMotion     ({ random }) => ProceduralMotion | Promise<ProceduralMotion>
 *   fps, seed, tail (seconds of idle after the last beat), motionAmount
 *   chunking       SentenceChunker options (must match those used to resolve)
 *   fallback       (text) -> clip, for a sentence that was never resolved (counted in `unresolved`)
 *   stage          ({ puppet, sleep }) => StageBody | null: the walking body for acts (studio/stage-body.js); without it acts are ignored with a warning
 * }
 * @returns { track: PoseTrack, stats: { frames, seconds, ms, bytes, unresolved, warnings } }
 */
export async function bakeScript({ items, speech, voice = '', speed = 1, makeMotion, fps = DEFAULT_BAKE.fps, seed = DEFAULT_BAKE.seed, tail = DEFAULT_BAKE.tail, motionAmount = DEFAULT_BAKE.motionAmount, chunking, fallback = null, stage = null }) {
  const started = performance.now();
  const motion = await makeMotion({ random: seededRandom(seed) });
  const { puppet } = motion;
  const rig = puppet.rig;
  const hipsBone = rig.bones[rig.index.hips];

  const state = { speaking: false, viseme: 'X', expression: 'neutral', motionAmount, clock: 0, thinking: false, energy: 1 };
  const track = new PoseTrack({ fps, boneKeys: rig.keys, capacity: Math.ceil(30 * fps) });
  track.seed = seed;
  const warnings = [];
  const unresolved = [];

  let active = null;           // { start, cues } while a clip sounds
  let animationTime = 0;

  let stageBody = null;
  const performer = new BeatPerformer({
    puppet,
    face: { setExpression: (name) => { state.expression = name; }, blink: () => motion.blink() },
    onWarning: (message) => warnings.push(message),
  });

  let dropsSeen = 0;
  const step = (time, dt) => {
    performer.update(time);
    state.clock = time;
    if (active) {
      state.speaking = true;
      state.viseme = visemeAtTime(active.cues, time - active.start);
    } else {
      state.speaking = false;
      state.viseme = 'X';
    }
    animationTime += dt;
    const root = stageBody ? stageBody.update(dt, animationTime) : null;
    const face = motion.update(dt, animationTime, state, null);
    const viseme = VISEMES.includes(state.viseme) ? state.viseme : 'X';
    track.push(rig.bones.map((bone) => bone.quaternion), hipsBone.position, {
      blink: face.blink, gazeX: face.gazeX, gazeY: face.gazeY, viseme, expression: state.expression, speaking: state.speaking,
    }, root, stageBody ? stageBody.held : null);
    if (stageBody) {
      while (dropsSeen < stageBody.drops.length) { track.drops.push({ time: (track.frames - 1) / track.fps, ...stageBody.drops[dropsSeen] }); dropsSeen += 1; }
    }
  };

  const sources = new Map();                      // director beat id -> script id
  const spans = new Map();                        // script id -> { id, start, end }
  let currentScriptId = null;

  const vt = new VirtualTransport({
    fps,
    onFrame: step,
    onPlay: (clip, time) => {
      active = { start: time, cues: normalizeMouthCues(clip.cues, clip.duration) };
      track.speech.push({ start: time, duration: clip.duration, text: clip.text || '', audioUrl: clip.audioUrl || null, beatId: currentScriptId, silent: Boolean(clip.silent) });
    },
    onPlayEnd: () => { active = null; },
  });

  stageBody = stage ? stage({ puppet, sleep: vt.sleep }) : null;
  performer.stage = stageBody;
  const synthesizer = speech.synthesizer({ voice, speed });
  const director = new PerformanceDirector({
    tts: synthesizer,
    fallback: (text) => { unresolved.push(text); return fallback ? fallback(text) : { duration: Math.max(0.6, text.length * 0.065), mouthCues: [] }; },
    player: vt.player,
    performer,
    clock: vt.clock,
    chunking,
    sleep: vt.sleep,
    onEvent: (event) => {
      if (event.type === 'beat-queued') sources.set(event.id, event.source);
      else if (event.type === 'beat-start') { currentScriptId = sources.get(event.id) ?? null; if (currentScriptId) spans.set(currentScriptId, { id: currentScriptId, start: event.time, end: event.time }); }
      else if (event.type === 'beat-end') { const span = spans.get(sources.get(event.id)); if (span) span.end = event.time; }
    },
  });

  // Frame 0: the pose at time 0.
  step(0, 1 / fps);
  for (const { id, beat } of items) director.enqueue(beat, { source: id });
  await director.finish();
  vt.advance(tail);

  // A beat that only carried motions rides along with the next one: it has no span of its own.
  let next = null;
  const ordered = [];
  for (let i = items.length - 1; i >= 0; i -= 1) {
    const span = spans.get(items[i].id);
    if (span) { next = span; ordered.unshift(span); } else ordered.unshift({ id: items[i].id, start: next ? next.start : vt.clock(), end: next ? next.start : vt.clock(), merged: true });
  }
  track.beats = ordered;
  track.warnings = [...items.flatMap((item) => item.warnings || []), ...warnings];

  const ms = performance.now() - started;
  return { track, stats: { frames: track.frames, seconds: track.duration, ms, bytes: track.bytes, unresolved, warnings: track.warnings.length } };
}
