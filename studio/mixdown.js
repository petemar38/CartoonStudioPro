// Export mixdown: every sounding clip placed on one stereo timeline, with the
// same bus gains the playback uses (studio/audio-lane.js). Pure arithmetic on
// decoded samples, so the mix is identical in the browser and in tests, and
// a speech clip lands at exactly the sample its start time says: the same
// number the bake used for the mouth, so lip-sync cannot drift.
import { busGain, defaultMixer } from './audio-lane.js';
import { encodeWav } from './wav.js';

/**
 * @param options {
 *   clips        from clipsOf(track, audio lane)
 *   duration     seconds of output
 *   sampleRate   default 44100
 *   mixer        { master, buses } as AudioPlayback uses
 *   decode       async (url) -> { sampleRate, channels: Float32Array[] }   one or two channels
 * }
 * @returns { left, right, sampleRate, missing: string[] }  `missing` lists urls that could not be decoded
 */
export async function mixdown({ clips, duration, sampleRate = 44100, mixer = defaultMixer(), decode }) {
  const total = Math.max(1, Math.round(duration * sampleRate));
  const left = new Float32Array(total);
  const right = new Float32Array(total);
  const missing = [];
  const cache = new Map();
  for (const clip of clips) {
    if (!cache.has(clip.url)) cache.set(clip.url, Promise.resolve().then(() => decode(clip.url)).catch(() => null));
    const audio = await cache.get(clip.url);
    if (!audio) { if (!missing.includes(clip.url)) missing.push(clip.url); continue; }
    const gain = (clip.gain ?? 1) * busGain(mixer, clip.lane);
    if (!gain) continue;
    const l = audio.channels[0]; const r = audio.channels[1] || l;
    const step = audio.sampleRate / sampleRate;                 // source samples per output sample
    const from = Math.round(clip.start * sampleRate);
    const length = Math.min(Math.floor(l.length / step), clip.duration > 0 ? Math.round(clip.duration * sampleRate) : Infinity);
    for (let i = 0; i < length; i += 1) {
      const at = from + i;
      if (at < 0) continue;
      if (at >= total) break;
      const position = i * step; const k = Math.floor(position); const f = position - k;
      const k2 = Math.min(l.length - 1, k + 1);
      left[at] += (l[k] + (l[k2] - l[k]) * f) * gain;
      right[at] += (r[k] + (r[k2] - r[k]) * f) * gain;
    }
  }
  return { left, right, sampleRate, missing };
}

/** The mixdown as WAV bytes. */
export async function mixdownWav(options) {
  const { left, right, sampleRate, missing } = await mixdown(options);
  return { wav: encodeWav(left, right, sampleRate), missing };
}
