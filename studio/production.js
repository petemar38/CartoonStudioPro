// Production: the script and everything derived from it, in one place.
//
//   script  ->  speech clips (cached)  ->  bake (pose track)  ->  actor playback
//
// The page and the debug actions talk to this; it holds no DOM. A track is
// "stale" when the script has changed since it was baked.
import { Script } from './script.js';
import { SpeechCache, resolveSpeech } from './speech-resolver.js';
import { bakeScript, DEFAULT_BAKE } from './bake.js';
import { BakeBody } from './bake-body.js';
import * as SetOps from './set.js';
import { normalizeStageActs } from '../core/stage-protocol.js';
import { StageBody } from './stage-body.js';
import { importV3Set } from './v3-import.js';
import * as PropOps from './props.js';
import { serializeProject, parseProject, projectFilename } from './project.js';

/** Sample script for the debug menu: a greeting, a shrug on a word, and a thought. */
export const SAMPLE_SCRIPT = Object.freeze([
  { say: 'Hello! I am Cornelius.', face: 'happy', motions: [
    { part: 'arm_r', out: 80, forward: 10, twist: -80, at: 0, dur: 0.45, hold: 'beat' },
    { part: 'elbow_r', bend: 95, at: 0, dur: 0.45, hold: 'beat' },
    { part: 'arm_r', twist: -100, at: 0.5, dur: 0.2, hold: 'beat' },
    { part: 'arm_r', twist: -60, at: 0.72, dur: 0.2, hold: 'beat' },
  ] },
  { say: "Honestly? I don't know about that.", face: 'skeptical', motions: [
    { part: 'shoulders', raise: 25, on: 'know' }, { part: 'elbows', bend: 70, on: 'know' }, { part: 'head', tilt: 12, on: 'know' },
  ] },
  { say: 'Let me think.', face: 'focused', motions: [{ part: 'hand_r', reach: 'chin', on: 'think', hold: 1.4 }, { part: 'head', nod: -10, turn: 20, on: 'think', hold: 'beat' }] },
  { say: 'Right on the nose.', face: 'happy', motions: [{ part: 'hand_r', reach: 'nose', on: 'nose', hold: 1.0 }] },
]);

export class Production {
  /**
   * @param options {
   *   actor        studio/actor.js (its character is baked; its body shows the result)
   *   tts          { synthesize(text, { signal }) } the page's speech adapter
   *   offlineMode  () -> boolean         the page is using simulated speech timing
   *   voice, speed () -> value           current voice name and speech speed
   *   chunking     SentenceChunker options
   *   fallback     (text) -> clip        simulated timing when the server fails
   *   baseUrl      what character files are relative to
   *   stageState   () -> { character, voice, speed, motionAmount }   what a project remembers about the stage
   *   applyStage   async (stage) -> void                              put a loaded project's stage on the page
   *   script, speech   optional existing Script / SpeechCache
   * }
   */
  constructor({ actor, tts, offlineMode = () => true, voice = () => '', speed = () => 1, chunking, fallback, baseUrl = '', stageState = () => ({}), applyStage = async () => {}, script = new Script(), speech = new SpeechCache() }) {
    Object.assign(this, { actor, tts, offlineMode, voice, speed, chunking, fallback, baseUrl, stageState, applyStage, script, speech });
    this.name = 'Untitled';
    this.audio = [];                  // music / sound-effect clips: { id, lane: 'sfx' | 'music', url, start, duration, gain, name }
    this.audioCounter = 0;
    this.set = SetOps.defaultSet();      // lights, cameras and cuts (studio/set.js)
    this.track = null;
    this.trackRevision = -1;
    this.settings = { fps: DEFAULT_BAKE.fps, seed: DEFAULT_BAKE.seed };
    this.body = null;
    this.bodyId = null;
    this.listeners = new Set();
    this.script.actNormalizer = (raw, warnings) => normalizeStageActs(raw, warnings, (id) => Boolean(PropOps.findTarget(this.set, id)));
    this.layoutRevision = 0;          // props, marks and paths: what acts walk to
    this.trackLayout = -1;
    this.script.onChange(() => this.#notify('script'));
  }

  onChange(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  #notify(what) { for (const listener of this.listeners) listener(what, this); }

  get stale() {
    if (!this.track) return false;
    if (this.trackRevision !== this.script.revision) return true;
    // Moving a prop only matters to a script that walks somewhere.
    return this.trackLayout !== this.layoutRevision && this.script.normalized().some((item) => item.beat.acts.length);
  }

  /** Where a prop, socket, mark or path is, for acts: (id) -> { position, yaw } | { path } | null. */
  findTarget(id) { return PropOps.findTarget(this.set, id); }

  // ---- the set: lights, cameras, cuts (5.1) -----------------------------------------------------

  setLight(id, patch) { const light = SetOps.setLight(this.set, id, patch); this.#notify('set'); return light; }
  addCamera(spec) { const camera = SetOps.addCamera(this.set, spec); this.#notify('set'); return camera; }
  updateCamera(id, patch) { const camera = SetOps.updateCamera(this.set, id, patch); this.#notify('set'); return camera; }
  removeCamera(id) { const done = SetOps.removeCamera(this.set, id); if (done) this.#notify('set'); return done; }
  addCut(time, camera) { const cut = SetOps.addCut(this.set, time, camera); this.#notify('set'); return cut; }
  removeCut(time) { const done = SetOps.removeCut(this.set, time); if (done) this.#notify('set'); return done; }
  addProp(type, options) { const prop = PropOps.addProp(this.set, type, options); this.layoutRevision += 1; this.#notify('set'); return prop; }
  updateProp(id, patch) { const prop = PropOps.updateProp(this.set, id, patch); this.layoutRevision += 1; this.#notify('set'); return prop; }
  removeProp(id) { const done = PropOps.removeProp(this.set, id); if (done) { this.layoutRevision += 1; this.#notify('set'); } return done; }
  addMark(options) { const mark = PropOps.addMark(this.set, options); this.layoutRevision += 1; this.#notify('set'); return mark; }
  updateMark(id, patch) { const mark = PropOps.updateMark(this.set, id, patch); this.layoutRevision += 1; this.#notify('set'); return mark; }
  removeMark(id) { const done = PropOps.removeMark(this.set, id); if (done) { this.layoutRevision += 1; this.#notify('set'); } return done; }
  /** Everything an act can aim at: socket and mark ids with world positions (studio/props.js). */
  targets() { return PropOps.listTargets(this.set); }
  setBackdrop(backdrop) { SetOps.setBackdrop(this.set, backdrop); this.#notify('set'); return this.set.backdrop; }
  /** Replace the set with the one in a v3 project file. @returns the report { imported, skipped }, or throws with the reason. */
  importV3(json) {
    const result = importV3Set(json);
    if (!result.ok) throw new Error(result.error);
    this.set = result.set;
    this.layoutRevision += 1;
    this.#notify('set');
    return result.report;
  }
  addPath(options) { const path = PropOps.addPath(this.set, options); this.layoutRevision += 1; this.#notify('set'); return path; }
  updatePath(id, patch) { const path = PropOps.updatePath(this.set, id, patch); this.layoutRevision += 1; this.#notify('set'); return path; }
  removePath(id) { const done = PropOps.removePath(this.set, id); if (done) { this.layoutRevision += 1; this.#notify('set'); } return done; }
  clearProps() { if (this.set.props.length || this.set.marks.length || this.set.paths.length) { this.set.props = []; this.set.marks = []; this.set.paths = []; this.layoutRevision += 1; this.#notify('set'); } }
  clearCuts() { if (this.set.cuts.length) { this.set.cuts = []; this.#notify('set'); } }
  /** The camera the cuts put on screen at `time`, or null. */
  cameraAt(time) { return SetOps.cameraAt(this.set, time); }

  // ---- the audio lane (4.2) -----------------------------------------------------------------------

  /** Add a music or sound-effect clip. @returns its id */
  addAudio({ lane = 'sfx', url, start = 0, duration = 0, gain = 1, name = '' }) {
    if (!url || !['sfx', 'music'].includes(lane)) throw new Error('An audio clip needs a url and the lane "sfx" or "music".');
    this.audioCounter += 1;
    let id = `a${this.audioCounter}`;
    while (this.audio.some((clip) => clip.id === id)) { this.audioCounter += 1; id = `a${this.audioCounter}`; }
    this.audio.push({ id, lane, url, start: Math.max(0, Number(start) || 0), duration: Math.max(0, Number(duration) || 0), gain: Number.isFinite(gain) ? gain : 1, name });
    this.#notify('audio');
    return id;
  }

  updateAudio(id, patch) {
    const clip = this.audio.find((item) => item.id === id);
    if (!clip) return false;
    Object.assign(clip, patch);
    if ('start' in patch) clip.start = Math.max(0, Number(clip.start) || 0);
    this.#notify('audio');
    return true;
  }

  removeAudio(id) {
    const before = this.audio.length;
    this.audio = this.audio.filter((clip) => clip.id !== id);
    if (this.audio.length !== before) this.#notify('audio');
    return this.audio.length !== before;
  }

  /** The cache key parts: simulated timing and server timing never share clips. */
  speechOptions() {
    return { voice: this.offlineMode() ? 'offline' : this.voice(), speed: Number(this.speed()) || 1 };
  }

  beats() { return this.script.normalized().map((item) => item.beat); }

  /** Synthesise what the script still needs. @returns the report of resolveSpeech */
  async resolve({ signal } = {}) {
    const report = await resolveSpeech(this.beats(), { cache: this.speech, ...this.speechOptions(), chunking: this.chunking, tts: this.tts, fallback: this.fallback, signal });
    this.#notify('speech');
    return report;
  }

  async #ensureBody() {
    const character = this.actor.character;
    if (!character) throw new Error('No character is on the stage yet.');
    if (this.body && this.bodyId === character.id) return this.body;
    this.body = await BakeBody.load(character, { baseUrl: this.baseUrl });
    this.bodyId = character.id;
    return this.body;
  }

  /** Resolve what is missing, then bake. @returns { track, stats, speech } */
  async bake({ fps = this.settings.fps, seed = this.settings.seed, signal } = {}) {
    const report = await this.resolve({ signal });
    const body = await this.#ensureBody();
    const options = this.speechOptions();
    const revision = this.script.revision;
    const layout = this.layoutRevision;
    const result = await bakeScript({
      items: this.script.normalized(), speech: this.speech, ...options, fps, seed,
      motionAmount: this.actor.state.motionAmount, chunking: this.chunking, fallback: this.fallback, makeMotion: body.makeMotion(),
      stage: ({ puppet, sleep }) => { const walker = new StageBody(puppet, { findTarget: (id) => this.findTarget(id), sleep }); walker.place(0, 0, 0); return walker; },
    });
    this.track = result.track;
    this.trackRevision = revision;
    this.trackLayout = layout;
    this.#notify('bake');
    return { ...result, speech: report };
  }

  /** Put the baked track on the actor. */
  show({ time = 0 } = {}) {
    if (!this.track) throw new Error('Nothing is baked yet.');
    this.actor.loadTrack(this.track, { time });
    this.#notify('show');
  }

  /** Back to the live puppet. */
  hide() { this.actor.clearTrack(); this.#notify('show'); }

  get showing() { return Boolean(this.actor.playback); }

  // ---- projects (3.8) ------------------------------------------------------------------------------

  /** The project as a plain object. Bakes are not part of it. */
  exportProject(name = this.name) {
    return serializeProject({ name, script: this.script, speech: this.speech, audio: this.audio, set: this.set, stage: { ...this.stageState(), fps: this.settings.fps, seed: this.settings.seed } });
  }

  /** Replace the script, speech cache, settings and stage with a project's. The track is dropped: bake again. */
  async importProject(json) {
    const parsed = parseProject(json);
    if (!parsed.ok) throw new Error(parsed.error);
    const { project } = parsed;
    this.hide();
    this.track = null;
    this.trackRevision = -1;
    this.name = project.name;
    this.speech.entries = project.speech.entries;
    this.audio = project.audio.map((clip) => ({ ...clip }));
    this.audioCounter = this.audio.length;
    this.set = project.set;
    this.layoutRevision += 1;
    if (Number(project.stage.fps) > 0) this.settings.fps = Number(project.stage.fps);
    if (Number.isFinite(Number(project.stage.seed))) this.settings.seed = Number(project.stage.seed);
    await this.applyStage(project.stage);
    this.script.replaceAll(project.script);
    this.#notify('project');
    return project;
  }

  async saveProject(store, name = this.name) {
    this.name = name || this.name;
    const filename = projectFilename(this.name);
    const result = await store.save(filename, this.exportProject(this.name));
    return { ...result, filename };
  }

  async openProject(store, filename) {
    return this.importProject(await store.load(filename));
  }
}
