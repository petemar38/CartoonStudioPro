// Speech resolve: before a bake, every sentence the script speaks is
// synthesised once and kept (duration, mouth cues, word timings, audio url).
// The cache key is text + voice + speed, so re-resolving an unchanged script
// makes no request, and editing one word only re-synthesises that sentence.
//
// The bake then runs with `cache.synthesizer(...)`, which only looks things
// up: a baked performance never waits for a speech server.
//
// Sentences are split exactly the way the director splits them
// (core/sentence-chunker.js), so every chunk the director asks for is in the cache.
import { chunkText } from '../core/sentence-chunker.js';

export const SPEECH_CACHE_VERSION = 1;

export function speechKey(text, { voice = '', speed = 1 } = {}) {
  return `${voice}|${Number(speed) || 1}|${text}`;
}

export class SpeechCache {
  constructor(entries = {}) {
    this.entries = new Map(Object.entries(entries));
  }

  static fromJSON(json) {
    if (!json || json.version !== SPEECH_CACHE_VERSION || typeof json.entries !== 'object') return new SpeechCache();
    return new SpeechCache(json.entries);
  }

  get size() { return this.entries.size; }

  get(text, options) { return this.entries.get(speechKey(text, options)) || null; }

  set(text, options, clip) {
    this.entries.set(speechKey(text, options), {
      text,
      voice: options.voice || '',
      speed: Number(options.speed) || 1,
      audioUrl: clip.audioUrl || null,
      duration: Number(clip.duration),
      mouthCues: clip.mouthCues || clip.cues || [],
      words: clip.words || null,
      silent: Boolean(clip.silent),
    });
  }

  clear() { this.entries.clear(); }

  toJSON() { return { version: SPEECH_CACHE_VERSION, entries: Object.fromEntries(this.entries) }; }

  /**
   * A tts adapter for PerformanceDirector that never touches the network:
   * resolved sentences come from the cache, anything else rejects so the
   * director falls back to its own stand-in (and reports a tts-error).
   */
  synthesizer(options) {
    return {
      synthesize: async (text) => {
        const entry = this.get(text, options);
        if (!entry) throw new Error(`Speech not resolved: ${JSON.stringify(text.slice(0, 60))}`);
        return { audioUrl: entry.audioUrl, duration: entry.duration, mouthCues: entry.mouthCues, words: entry.words || undefined };
      },
    };
  }
}

/** The sentences a script will ask the director to speak, in order, without duplicates. */
export function scriptSentences(beats, chunking) {
  const seen = new Set();
  const out = [];
  for (const beat of beats) {
    if (!beat?.say) continue;
    for (const chunk of chunkText(beat.say, chunking)) {
      if (seen.has(chunk.text)) continue;
      seen.add(chunk.text);
      out.push(chunk.text);
    }
  }
  return out;
}

/**
 * Make sure every sentence of the script has a clip in the cache.
 * @param beats   normalised beats (Script#normalized().map(x => x.beat))
 * @param options {
 *   cache, voice, speed, chunking,
 *   tts       { synthesize(text, { signal }) -> clip }  the live adapter
 *   fallback  (text) -> clip      used when synthesis fails; the clip is cached as silent and retried next time
 *   signal, onProgress({ done, total, text, from })
 * }
 * @returns { ok, total, cached, fresh, failed, bytes: 0, errors: string[] }
 */
export async function resolveSpeech(beats, { cache, voice = '', speed = 1, chunking, tts, fallback = null, signal, onProgress = null }) {
  const sentences = scriptSentences(beats, chunking);
  const report = { ok: true, total: sentences.length, cached: 0, fresh: 0, failed: 0, errors: [] };
  const key = { voice, speed };
  let done = 0;
  for (const text of sentences) {
    if (signal?.aborted) { report.ok = false; report.errors.push('cancelled'); break; }
    const hit = cache.get(text, key);
    if (hit && !hit.silent) {
      report.cached += 1;
      onProgress?.({ done: done += 1, total: sentences.length, text, from: 'cache' });
      continue;
    }
    try {
      const clip = await tts.synthesize(text, { signal });
      if (!clip || !Number.isFinite(Number(clip.duration))) throw new Error('missing duration');
      cache.set(text, key, clip);
      report.fresh += 1;
      onProgress?.({ done: done += 1, total: sentences.length, text, from: 'tts' });
    } catch (error) {
      report.errors.push(`${text.slice(0, 40)}: ${error?.message || error}`);
      if (fallback) {
        cache.set(text, key, { ...fallback(text), audioUrl: null, silent: true });
        report.failed += 1;
      } else {
        report.ok = false;
        report.failed += 1;
      }
      onProgress?.({ done: done += 1, total: sentences.length, text, from: 'fallback' });
    }
  }
  return report;
}
