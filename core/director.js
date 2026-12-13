// PerformanceDirector: plays beats in order, as they arrive.
//
// For every beat it asks the speech adapter for audio per sentence (requests
// start the moment a beat is queued, so synthesis overlaps with whatever is
// currently playing and with the LLM still decoding), then plays the chunks
// back to back while the BeatPerformer schedules the puppet's motions against
// the audio. Transport-free: speech synthesis, audio playback, the clock and
// timers are injected.
import { chunkText } from './sentence-chunker.js';
import { estimateWordTimings } from './word-timing.js';
import { motionSpan } from './performer.js';

const realSleep = (seconds, signal) => new Promise((resolve) => {
  if (signal?.aborted) { resolve(); return; }
  const timer = setTimeout(resolve, Math.max(0, seconds) * 1000);
  signal?.addEventListener('abort', () => { clearTimeout(timer); resolve(); }, { once: true });
});

export class PerformanceDirector {
  /**
   * @param options {
   *   tts        { synthesize(text, { signal }) -> Promise<{ audioUrl|null, duration, mouthCues, words? }> }
   *   fallback   (text) -> { duration, mouthCues, words? }   silent stand-in when synthesis fails
   *   player     { play(clip, { onStart }) -> Promise<{ completed }>, stop() }
   *   performer  BeatPerformer
   *   clock      () -> seconds (same time base as the puppet)
   *   chunking   SentenceChunker options
   *   ttsConcurrency  parallel synthesis requests (1 keeps a CPU-bound speech server from thrashing)
   *   onEvent    (event) -> void    progress events with timestamps
   *   sleep      (seconds, signal) -> Promise
   * }
   */
  constructor({ tts, fallback = null, player, performer, clock, chunking = undefined, ttsConcurrency = 1, onEvent = null, sleep = realSleep }) {
    this.tts = tts; this.fallback = fallback; this.player = player; this.performer = performer; this.clock = clock;
    this.chunking = chunking; this.ttsConcurrency = Math.max(1, ttsConcurrency); this.onEvent = onEvent; this.sleep = sleep;
    this.#resetState();
  }

  #resetState() {
    this.queue = [];
    this.cache = new Map();           // text -> { promise }
    this.ttsWaiting = [];
    this.ttsActive = 0;
    this.abort = new AbortController();
    this.running = null;
    this.closed = false;
    this.wake = null;
    this.sequence = 0;
    this.current = null;
    this.generation = (this.generation || 0) + 1;
  }

  #emit(type, detail = {}) {
    this.onEvent?.({ type, time: this.clock(), ...detail });
  }

  get idle() { return !this.running && this.queue.length === 0; }

  /** Ask for audio of a sentence that will be spoken soon. */
  hint(text) {
    if (text && !this.abort.signal.aborted) this.#speech(text);
  }

  /** Queue a normalised beat (see core/protocol.js). */
  enqueue(beat, meta = {}) {
    if (this.abort.signal.aborted) return;
    const last = this.queue[this.queue.length - 1];
    if (last && !last.started && !last.beat.say && !(last.beat.wait > 0) && !last.beat.acts?.length) {
      // A motion-only beat rides along with the next beat instead of standing alone.
      // (A beat that makes him do something on the desktop is a step of its own.)
      this.queue.pop();
      beat = { ...beat, motions: [...last.beat.motions, ...beat.motions], face: beat.face ?? last.beat.face, reset: beat.reset || last.beat.reset };
    }
    const id = this.sequence; this.sequence += 1;
    const item = { id, beat, meta, started: false, chunks: [] };
    if (beat.say) {
      item.chunks = chunkText(beat.say, this.chunking).map((chunk) => ({ ...chunk, speech: this.#speech(chunk.text) }));
    }
    this.queue.push(item);
    this.#emit('beat-queued', { id, say: beat.say, motions: beat.motions.length, source: meta.source });
    this.#start();
  }

  /**
   * Everything queued so far turned out not to be part of the answer (it was
   * unmarked reasoning): drop what has not started and cut off what is playing.
   */
  retract() {
    const dropped = this.queue.filter((item) => !item.started).length;
    this.queue = this.queue.filter((item) => item.started);
    const interrupted = Boolean(this.current && !this.current.retracted);
    if (interrupted) {
      this.current.retracted = true;
      try { this.player.stop(); } catch { /* nothing playing */ }
    }
    if (dropped || interrupted) this.#emit('retracted', { dropped, interrupted });
  }

  /** No more beats are coming. Resolves when everything queued has been performed. */
  async finish() {
    const generation = this.generation;
    this.closed = true;
    this.wake?.();
    this.#start();
    await this.running;
    if (this.generation === generation) this.closed = false;      // open again for the next turn
  }

  /** Stop now: abort synthesis, stop audio, relax the puppet. */
  cancel() {
    this.abort.abort();
    this.wake?.();
    try { this.player.stop(); } catch { /* nothing playing */ }
    this.performer.cancel(this.clock());
    const running = this.running;
    this.#resetState();
    this.#emit('cancelled');
    return running;
  }

  // ---- speech synthesis ------------------------------------------------------

  #speech(text) {
    let entry = this.cache.get(text);
    if (entry) return entry.promise;
    entry = {};
    entry.promise = new Promise((resolve) => { entry.resolve = resolve; });
    this.cache.set(text, entry);
    this.ttsWaiting.push({ text, entry, signal: this.abort.signal });
    this.#pumpTts();
    return entry.promise;
  }

  #pumpTts() {
    while (this.ttsActive < this.ttsConcurrency && this.ttsWaiting.length) {
      const job = this.ttsWaiting.shift();
      if (job.signal.aborted) { job.entry.resolve(null); continue; }
      this.ttsActive += 1;
      const generation = this.generation;
      const requested = this.clock();
      this.#emit('tts-start', { text: job.text });
      Promise.resolve()
        .then(() => this.tts.synthesize(job.text, { signal: job.signal }))
        .then((clip) => {
          if (!clip || !Number.isFinite(Number(clip.duration))) throw new Error('The speech server response is missing a duration.');
          return { ...clip, duration: Number(clip.duration), text: job.text };
        })
        .catch((error) => {
          if (job.signal.aborted) return null;
          this.#emit('tts-error', { text: job.text, message: error?.message || String(error) });
          const stand = this.fallback ? this.fallback(job.text) : { duration: Math.max(0.6, job.text.length * 0.065), mouthCues: [] };
          return { ...stand, audioUrl: null, text: job.text, silent: true };
        })
        .then((clip) => {
          // A request that outlived a cancel() belongs to the previous run: its
          // slot was already given back when the state was reset.
          if (generation !== this.generation) { job.entry.resolve(null); return; }
          this.ttsActive -= 1;
          if (clip) this.#emit('tts-done', { text: job.text, seconds: this.clock() - requested, duration: clip.duration, silent: Boolean(clip.silent) });
          job.entry.resolve(clip);
          this.#pumpTts();
        });
    }
  }

  // ---- playback ---------------------------------------------------------------

  #start() {
    if (this.running || this.abort.signal.aborted) return;
    const generation = this.generation;
    this.running = this.#run(this.abort.signal).finally(() => { if (this.generation === generation) this.running = null; });
  }

  async #run(signal) {
    for (;;) {
      if (signal.aborted) return;
      const next = this.queue[0];
      // A trailing motion-only beat waits to see whether speech follows it.
      const waitsForMore = next && !next.beat.say && !(next.beat.wait > 0) && !next.beat.acts?.length && this.queue.length === 1 && !this.closed;
      if (!next || waitsForMore) {
        if (this.closed) { this.#emit('drained'); return; }
        await new Promise((resolve) => { this.wake = resolve; });
        this.wake = null;
        continue;
      }
      next.started = true;
      this.current = next;
      await this.#perform(next, signal);
      this.current = null;
      if (signal.aborted) return;
      this.queue.shift();
      if (!this.queue.length && !this.closed) this.#emit('caught-up');
    }
  }

  async #perform(item, signal) {
    const { beat, id } = item;
    const { performer } = this;
    if (!beat.say) {
      performer.begin(beat, id, this.clock());
      this.#emit('beat-start', { id, say: '', face: beat.face, silent: true });
      const wait = beat.wait > 0 ? beat.wait : Math.min(8, motionSpan(beat));
      await this.sleep(wait, signal);
      if (signal.aborted) return;
      performer.end(id, this.clock());
      await this.#acts(id, signal);
      if (signal.aborted) return;
      this.#emit('beat-end', { id });
      return;
    }

    let begun = false;
    for (let k = 0; k < item.chunks.length && !item.retracted; k += 1) {
      const chunk = item.chunks[k];
      let ready = false;
      chunk.speech.then(() => { ready = true; });
      await Promise.resolve();
      if (!ready) this.#emit('waiting', { id, chunk: k, text: chunk.text });
      const clip = await chunk.speech;
      if (signal.aborted || !clip) return;
      if (item.retracted) break;
      if (!begun) {
        begun = true;
        performer.begin(beat, id, this.clock());
        this.#emit('beat-start', { id, say: beat.say, face: beat.face });
      }
      const timings = estimateWordTimings(chunk.text, clip.mouthCues, clip.duration, clip.words);
      await this.player.play({ audioUrl: clip.audioUrl || null, cues: clip.mouthCues, duration: clip.duration, text: chunk.text, silent: Boolean(clip.silent) }, {
        onStart: () => {
          const now = this.clock();
          performer.speech(id, { start: chunk.start, end: chunk.end }, timings, now);
          this.#emit('chunk-start', { id, chunk: k, text: chunk.text, duration: clip.duration, exactWords: Boolean(timings[0]?.exact) });
        },
      });
      if (signal.aborted) return;
      this.#emit('chunk-end', { id, chunk: k, interrupted: Boolean(item.retracted) });
    }
    if (beat.wait > 0 && !item.retracted) await this.sleep(beat.wait, signal);
    if (signal.aborted) return;
    if (begun) performer.end(id, this.clock());
    if (begun) await this.#acts(id, signal);
    if (signal.aborted) return;
    this.#emit('beat-end', { id });
  }

  /** What the beat set going on the desktop (a push, a climb) finishes before the next beat starts. */
  async #acts(id, signal) {
    const done = this.performer.settled?.(id);
    if (!done) return;
    let abort = null;
    await Promise.race([done, new Promise((resolve) => { abort = resolve; signal.addEventListener('abort', resolve, { once: true }); })]);
    signal.removeEventListener('abort', abort);
  }
}
