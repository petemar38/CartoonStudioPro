import { normalizeMouthCues, visemeAtTime } from './visemes.js';

export class SpeechPlayer {
  constructor(callbacks = {}) {
    this.callbacks = callbacks;
    this.active = false;
    this.session = 0;
  }

  async play({ audioUrl = null, cues, duration, text = '', useSystemVoice = false, rate = 1 }) {
    this.stop(false);
    const session = ++this.session;
    this.cues = normalizeMouthCues(cues, Number(duration) || cues?.at(-1)?.end || 0);
    this.duration = Math.max(0.1, Number(duration) || this.cues.at(-1)?.end || 0.1);
    this.startedAt = performance.now() / 1000;
    this.active = true;
    this.audio = null;
    this.utterance = null;

    if (audioUrl) {
      const audio = new Audio(audioUrl);
      audio.preload = 'auto';
      this.audio = audio;
      try {
        await audio.play();
        // Count the clip's duration from when sound actually starts; loading
        // the file must not eat into the end of the clip.
        if (session === this.session) this.startedAt = performance.now() / 1000;
      } catch (error) {
        // Lip-sync can still use the monotonic clock if the machine has no
        // audio output or the server does not expose the WAV cross-origin.
        this.audio = null;
        this.callbacks.onNotice?.(`Audio unavailable; visual sync continues (${error.message}).`);
      }
    } else if (useSystemVoice && 'speechSynthesis' in window) {
      const utterance = new SpeechSynthesisUtterance(text);
      utterance.rate = Math.min(2.5, Math.max(0.5, Number(rate) || 1));
      utterance.pitch = 1.05;
      this.utterance = utterance;
      speechSynthesis.speak(utterance);
    }

    if (session !== this.session) {
      this.audio?.pause();
      return;
    }
    this.callbacks.onStart?.({ text, duration: this.duration });
  }

  update() {
    if (!this.active) return;
    const elapsed = performance.now() / 1000 - this.startedAt;
    const audioTime = this.audio?.currentTime;
    const useAudioClock = Number.isFinite(audioTime) && (audioTime > 0 || elapsed < 0.5);
    const time = useAudioClock ? audioTime : elapsed;
    this.callbacks.onViseme?.(visemeAtTime(this.cues, time), time);
    if (this.audio?.ended || elapsed >= this.duration + 0.12) {
      this.stop(true);
    }
  }

  getDebugState() {
    return {
      active: this.active,
      duration: this.duration || 0,
      elapsed: this.active ? performance.now() / 1000 - this.startedAt : 0,
      audioTime: this.audio?.currentTime ?? null,
      cues: this.cues?.length || 0,
    };
  }

  stop(completed = false) {
    const wasActive = this.active;
    ++this.session;
    this.active = false;
    if (this.audio) {
      this.audio.pause();
      this.audio.src = '';
      this.audio = null;
    }
    // Only cut the system voice off when playback was interrupted; after a
    // normal end it may still be finishing the sentence (it runs on its own clock).
    if (this.utterance && !completed && 'speechSynthesis' in window) speechSynthesis.cancel();
    this.utterance = null;
    if (wasActive) this.callbacks.onStop?.({ completed });
  }
}
