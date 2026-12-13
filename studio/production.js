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
    this.track = null;
    this.trackRevision = -1;
    this.settings = { fps: DEFAULT_BAKE.fps, seed: DEFAULT_BAKE.seed };
    this.body = null;
    this.bodyId = null;
    this.listeners = new Set();
    this.script.onChange(() => this.#notify('script'));
  }

  onChange(listener) { this.listeners.add(listener); return () => this.listeners.delete(listener); }

  #notify(what) { for (const listener of this.listeners) listener(what, this); }

  get stale() { return Boolean(this.track) && this.trackRevision !== this.script.revision; }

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
    const result = await bakeScript({
      items: this.script.normalized(), speech: this.speech, ...options, fps, seed,
      motionAmount: this.actor.state.motionAmount, chunking: this.chunking, fallback: this.fallback, makeMotion: body.makeMotion(),
    });
    this.track = result.track;
    this.trackRevision = revision;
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
    return serializeProject({ name, script: this.script, speech: this.speech, audio: this.audio, stage: { ...this.stageState(), fps: this.settings.fps, seed: this.settings.seed } });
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
