// Audio on the timeline: the speech clips of a baked track (and any music or
// sound-effect clips of the project) sounding in step with the playhead.
//
// The pure parts (which clips sound when, from a given time) are separate from
// the Web Audio parts so they can be tested without a browser. Seeking to the
// middle of a sentence starts that clip at the right offset.
//
// Buses: master, speech, sfx, music, each with a gain and a mute, like v3's
// mixer without its UI. The same math drives the export mixdown (studio/mixdown.js).

export const LANES = Object.freeze(['speech', 'sfx', 'music']);

/** Every clip that makes sound in a project: speech from the track, plus the audio lane. */
export function clipsOf(track, extras = []) {
  const speech = (track?.speech || []).filter((clip) => clip.audioUrl && !clip.silent).map((clip, index) => ({
    id: `speech-${index}`, lane: 'speech', url: clip.audioUrl, start: clip.start, duration: clip.duration, gain: 1, beatId: clip.beatId, text: clip.text,
  }));
  const more = extras.filter((clip) => clip && clip.url && LANES.includes(clip.lane)).map((clip) => ({
    id: clip.id, lane: clip.lane, url: clip.url, start: Number(clip.start) || 0, duration: Number(clip.duration) || 0, gain: Number.isFinite(clip.gain) ? clip.gain : 1, name: clip.name,
  }));
  return [...speech, ...more].sort((a, b) => a.start - b.start);
}

/**
 * What must be started if playback begins at `time`: clips that have not ended yet,
 * each with `when` (seconds from now until it starts, 0 if already under way) and
 * `offset` (seconds into the file to start from).
 */
export function scheduleFrom(clips, time) {
  const out = [];
  for (const clip of clips) {
    const end = clip.start + clip.duration;
    if (end <= time) continue;
    if (clip.start >= time) out.push({ clip, when: clip.start - time, offset: 0 });
    else out.push({ clip, when: 0, offset: time - clip.start });
  }
  return out;
}

/** Effective gain of a bus given the mixer settings (solo is not modelled: mute and level only). */
export function busGain(mixer, lane) {
  const bus = mixer.buses?.[lane] || { volume: 1, muted: false };
  const master = mixer.master || { volume: 1, muted: false };
  if (master.muted || bus.muted) return 0;
  return Math.max(0, bus.volume) * Math.max(0, master.volume);
}

export function defaultMixer() {
  return { master: { volume: 1, muted: false }, buses: { speech: { volume: 1, muted: false }, sfx: { volume: 0.8, muted: false }, music: { volume: 0.35, muted: false } } };
}

/**
 * Plays clips against a Web Audio context.
 * @param options {
 *   createContext  () => AudioContext        called on first use (a user gesture), so browsers allow sound
 *   decode         (context, url) => Promise<AudioBuffer>   default: fetch + decodeAudioData
 *   mixer          { master, buses }          see defaultMixer()
 * }
 */
export class AudioPlayback {
  constructor({ createContext = () => new AudioContext(), createDecoder = null, decode = defaultDecode, mixer = defaultMixer() } = {}) {
    this.createContext = createContext;
    this.createDecoder = createDecoder;
    this.decode = decode;
    this.mixer = mixer;
    this.context = null;
    this.buffers = new Map();           // url -> Promise<AudioBuffer | null>
    this.sources = [];
    this.startedAt = null;              // { contextTime, mediaTime } of the last start()
  }

  #ensure() {
    if (!this.context) {
      this.context = this.createContext();
      this.master = this.context.createGain();
      this.master.connect(this.context.destination);
      this.buses = {};
      for (const lane of LANES) { const gain = this.context.createGain(); gain.connect(this.master); this.buses[lane] = gain; }
      this.applyMixer();
    }
    return this.context;
  }

  applyMixer() {
    if (!this.context) return;
    for (const lane of LANES) this.buses[lane].gain.value = Math.max(0, this.mixer.buses?.[lane]?.muted ? 0 : this.mixer.buses?.[lane]?.volume ?? 1);
    this.master.gain.value = this.mixer.master?.muted ? 0 : (this.mixer.master?.volume ?? 1);
  }

  /** Decode ahead of time so starting a clip never waits. @returns number of clips that could not be loaded */
  async preload(clips) {
    const results = await Promise.all(clips.map((clip) => this.#buffer(clip.url)));
    return results.filter((buffer) => !buffer).length;
  }

  #buffer(url) {
    if (!this.buffers.has(url)) {
      this.buffers.set(url, Promise.resolve().then(() => {
        this.decoder ||= this.createDecoder ? this.createDecoder() : this.#ensure();
        return this.decode(this.decoder, url);
      }).catch(() => null));
    }
    return this.buffers.get(url);
  }

  /** Begin sounding what plays from `time` on. Clips whose audio is not decoded yet join in when it is. */
  async start(clips, time) {
    this.stop();
    const context = this.#ensure();
    if (context.state === 'suspended') await context.resume?.();
    const token = this.token = (this.token || 0) + 1;
    const base = context.currentTime;
    this.startedAt = { contextTime: base, mediaTime: time };
    for (const { clip, when, offset } of scheduleFrom(clips, time)) {
      const buffer = await this.#buffer(clip.url);
      if (token !== this.token || !buffer) continue;                   // stopped or restarted meanwhile, or no audio
      // Decoding may have taken a while: recompute how far into the clip we really are.
      const elapsed = context.currentTime - base;
      let delay = when - elapsed; let skip = offset;
      if (delay < 0) { skip += -delay; delay = 0; }
      if (skip >= buffer.duration - 0.005) continue;
      const source = context.createBufferSource();
      source.buffer = buffer;
      const gain = context.createGain();
      gain.gain.value = clip.gain ?? 1;
      source.connect(gain); gain.connect(this.buses[clip.lane]);
      source.start(context.currentTime + delay, skip, Math.max(0.001, Math.min(buffer.duration, clip.duration || buffer.duration) - skip));
      source.onended = () => { this.sources = this.sources.filter((entry) => entry !== source); };
      this.sources.push(source);
    }
  }

  stop() {
    this.token = (this.token || 0) + 1;
    for (const source of this.sources) { try { source.stop(); } catch { /* already ended */ } }
    this.sources = [];
    this.startedAt = null;
  }

  /** The media time the audio is at now (for drift checks), or null when stopped. */
  position() {
    return this.startedAt && this.context ? this.startedAt.mediaTime + (this.context.currentTime - this.startedAt.contextTime) : null;
  }
}

async function defaultDecode(context, url) {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return context.decodeAudioData(await response.arrayBuffer());
}

/**
 * Keeps an AudioPlayback in step with the actor's playback events.
 * play -> start at the playhead; pause / end / clear -> stop; seek while playing -> restart there;
 * tick -> if the audio clock and the playhead drift apart by more than `maxDrift`, restart at the playhead.
 */
export class AudioSync {
  constructor({ actor, playback, getClips, maxDrift = 0.08 }) {
    Object.assign(this, { actor, playback, getClips, maxDrift });
    this.enabled = true;
    this.off = actor.onPlayback((state, reason) => this.handle(state, reason));
  }

  handle(state, reason) {
    if (!this.enabled) return;
    if (!state || !('time' in state)) { this.playback.stop(); return; }
    if (reason === 'play' || (reason === 'seek' && state.playing)) this.playback.start(this.getClips(), state.time);
    else if (reason === 'pause' || reason === 'end' || reason === 'load' || reason === 'clear') this.playback.stop();
    else if (reason === 'tick' && state.playing) {
      const audio = this.playback.position();
      if (audio !== null && Math.abs(audio - state.time) > this.maxDrift) this.playback.start(this.getClips(), state.time);
    }
  }

  setEnabled(on) { this.enabled = Boolean(on); if (!on) this.playback.stop(); }
  dispose() { this.off(); this.playback.stop(); }
}
