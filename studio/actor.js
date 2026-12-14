// The character on the studio stage: its model, its puppet (with idle life)
// and its face, stepped once per frame. Adapted from the avatar's
// renderer/avatar.js without the window, the desktop mode and the mood
// network: the stage view draws, the actor only poses.
//
// Loading is staged exactly as in the avatar (renderer/characters/
// character-loader.js): download, parse, conform and fit run in tasks of
// their own, and the exchange of one character for the next happens between
// two frames, so a frame never sees half a character.
import { createFace } from '../renderer/face.js';
import { ProceduralMotion } from '../renderer/motion.js';
import { loadCharacter, disposeCharacter, nextFrame } from '../renderer/characters/character-loader.js';
import { BONE_NAMES } from '../renderer/puppet/rig.js';
import { characterById, resolveCharacter, bodyOptions } from '../core/characters.js';
import { ensureSmoothNormals } from './normals.js';
import { StageBody } from './stage-body.js';

/** The app's root folder: what the files named in core/characters.js are relative to. */
/** A jump in time shows the settled face: long enough for the mouth cross-fade to finish. */
const SETTLE = 0.06;

const APP_ROOT = new URL('../', import.meta.url).href;

export class Actor {
  /**
   * @param stageView  StageView (studio/stage-view.js): where the model is shown
   * @param config     { character?, motionAmount? }
   */
  constructor(stageView, config = {}) {
    this.stageView = stageView;
    this.state = {
      speaking: false,
      viseme: 'X',
      expression: 'neutral',
      motionAmount: config.motionAmount ?? 0.8,
      clock: 0,          // seconds; the time base of scheduled puppet moves
      thinking: false,   // the language model is reasoning: he looks up and away
      energy: 1,         // 1 = attentive, lower = drowsy
    };
    this.time = 0;
    this.ready = false;
    this.character = null;
    this.characterInfo = null;
    this.wantedCharacter = resolveCharacter(config.character).id;
    this.characterRequest = 0;
    this.characterListeners = new Set();
    this.stageListeners = new Set();
    this.glasses = false;
    this.root = { x: 0, y: 0, z: 0, yaw: 0 };       // where he stands on the floor (a live walk, or the baked track's root)
    this.findTarget = () => null;             // (id) -> where a prop, socket, mark or path is; the page sets it from the set
    this.stageBody = null;                    // walks him about the floor (studio/stage-body.js), live
    this.playback = null;     // { track, time, playing, rate } while a baked pose track drives the body
    this.playbackListeners = new Set();
  }

  async init() {
    await this.setCharacter(this.wantedCharacter);
    this.ready = true;
    return this;
  }

  /**
   * Put a member of the cast on the stage. Returns
   * { ok: true, id, changed, info } | { ok: false, superseded: true }.
   */
  async setCharacter(id, { onStage = () => {} } = {}) {
    const character = characterById(id);
    if (!character) throw new RangeError(`Unknown character "${id}".`);
    const request = this.characterRequest += 1;
    const current = () => request === this.characterRequest;
    if (this.character?.id === character.id) return { ok: true, id: character.id, changed: false, info: this.characterInfo };

    const loaded = await loadCharacter(character, { baseUrl: APP_ROOT, isCurrent: current, onStage });
    if (!loaded) return { ok: false, superseded: true };
    await nextFrame();
    let motion = null; let face = null;
    const started = performance.now();
    try {
      if (!current()) throw new Error('superseded');
      onStage('fit', { id: character.id });
      const head = loaded.root.getObjectByName(BONE_NAMES.head);
      if (!head) throw new Error(`The ${character.label} rig is missing ${BONE_NAMES.head}.`);
      motion = new ProceduralMotion(loaded.root, bodyOptions(character));
      face = createFace(character.face, head);
      // Lit from directions on the stage: a mesh supplied without normals gets smooth ones (studio/normals.js).
      ensureSmoothNormals(loaded.root);
    } catch (error) {
      face?.dispose();
      disposeCharacter(loaded.root);
      if (!current()) return { ok: false, superseded: true };
      throw error;
    }
    loaded.timings.fit = performance.now() - started;

    // ---- the exchange: synchronous from here on ----
    const previous = { model: this.model, face: this.face };
    this.model = loaded.root;
    this.motion = motion;
    this.puppet = motion.puppet;
    this.face = face;
    this.stageBody = new StageBody(this.puppet, { findTarget: (id) => this.findTarget(id), onEvent: (event) => { for (const listener of this.stageListeners) listener(event); } });
    this.stageBody.place(this.root.x, this.root.z, (this.root.yaw * 180) / Math.PI);
    this.face.glasses = this.glasses;
    this.stageView.setModel(this.model);
    this.character = character;
    this.characterInfo = { id: character.id, report: loaded.report, timings: loaded.timings };
    previous.face?.dispose();
    if (previous.model) disposeCharacter(previous.model);
    for (const listener of this.characterListeners) listener(character, this.characterInfo);
    onStage('ready', { id: character.id, timings: loaded.timings });
    return { ok: true, id: character.id, changed: true, info: this.characterInfo };
  }

  /** Events of the walking body: act-start, act-end, act-skip, note. */
  onStageEvent(listener) { this.stageListeners.add(listener); return () => this.stageListeners.delete(listener); }

  onCharacterChange(listener) {
    this.characterListeners.add(listener);
    return () => this.characterListeners.delete(listener);
  }

  /**
   * Pose the body and the face for this frame. Synchronous; no I/O.
   * @param dt     seconds since the last frame
   * @param clock  seconds on the clock scheduled puppet moves use (the director's clock)
   */
  update(dt, clock) {
    if (!this.motion) return;
    if (this.playback) { this.#playbackFrame(dt); return; }
    this.time += dt;
    this.state.clock = clock;
    if (this.stageBody) { const root = this.stageBody.update(dt, this.time); this.root.x = root.x; this.root.y = root.y; this.root.z = root.z; this.root.yaw = root.yaw; }
    const faceMotion = this.motion.update(dt, this.time, this.state, null);
    this.face.setExpression(this.state.expression);
    this.face.setViseme(this.state.speaking ? this.state.viseme : 'X');
    this.face.update(dt, faceMotion);
  }

  // ---- pose track playback (3.5) ----------------------------------------------------------------

  /**
   * Drive the body and face from a baked PoseTrack instead of the live puppet.
   * The track must have been baked on the same rig (same bone keys).
   */
  loadTrack(track, { time = 0 } = {}) {
    const keys = this.puppet?.rig.keys;
    if (!keys || keys.length !== track.boneKeys.length || keys.some((key, i) => key !== track.boneKeys[i])) throw new Error('This pose track was baked on a different rig.');
    this.playback = { track, time: Math.min(Math.max(0, time), track.duration), playing: false, rate: 1 };
    this.#pose(SETTLE);
    this.#notify('load');
  }

  /** Back to the live puppet. */
  clearTrack() {
    if (!this.playback) return;
    this.playback = null;
    this.#notify('clear');
  }

  seek(time) {
    if (!this.playback) return;
    this.playback.time = Math.min(Math.max(0, time), this.playback.track.duration);
    this.#pose(SETTLE);
    this.#notify('seek');
  }

  play({ from = null } = {}) {
    const state = this.playback;
    if (!state) return false;
    if (from !== null) state.time = from;
    else if (state.time >= state.track.duration) state.time = 0;
    state.playing = true;
    this.#notify('play');
    return true;
  }

  pause() {
    if (this.playback?.playing) { this.playback.playing = false; this.#notify('pause'); }
  }

  onPlayback(listener) {
    this.playbackListeners.add(listener);
    return () => this.playbackListeners.delete(listener);
  }

  /** reason: 'load' | 'clear' | 'seek' | 'play' | 'pause' | 'tick' | 'end' */
  #notify(reason = 'tick') {
    const state = this.playback;
    for (const listener of this.playbackListeners) listener(state ? { time: state.time, duration: state.track.duration, playing: state.playing, track: state.track, reason } : { reason }, reason);
  }

  #playbackFrame(dt) {
    const state = this.playback;
    if (state.playing) {
      state.time += dt * state.rate;
      const ended = state.time >= state.track.duration;
      if (ended) { state.time = state.track.duration; state.playing = false; }
      this.#notify(ended ? 'end' : 'tick');
    }
    this.#pose(dt);
  }

  #pose(dt = 0) {
    const { track, time } = this.playback;
    const rig = this.puppet.rig;
    const face = track.sample(time, { q: rig.q, hips: rig.hipsPos, root: this.root });
    rig.updateWorld();
    rig.apply();
    this.state.expression = face.expression;
    this.state.speaking = face.speaking;
    this.state.viseme = face.viseme;
    this.face.setExpression(face.expression);
    this.face.setViseme(face.speaking ? face.viseme : 'X');
    this.face.update(dt, face);
  }

  setViseme(viseme) { this.state.viseme = viseme; }
  setSpeaking(value) {
    this.state.speaking = Boolean(value);
    if (!value) this.state.viseme = 'X';
  }
  setExpression(expression) { this.state.expression = expression; }
  setThinking(value) { this.state.thinking = Boolean(value); }
  setEnergy(value) { this.state.energy = Math.min(1, Math.max(0.2, Number(value) || 1)); }
  setMotionAmount(value) { this.state.motionAmount = Number(value); }
  setGlasses(value) {
    this.glasses = Boolean(value);
    if (this.face) this.face.glasses = this.glasses;
  }
  blink() { this.motion?.blink(); }

  getDebugState() {
    return {
      ready: this.ready,
      character: this.character?.id || null,
      viseme: this.state.viseme,
      speaking: this.state.speaking,
      expression: this.state.expression,
      thinking: this.state.thinking,
      puppet: this.puppet?.getStatus() || null,
    };
  }
}
