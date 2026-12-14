// The script: the one thing anyone authors in v4. An ordered list of beats in
// the puppet protocol's authoring form ({ say, face, motions, wait, reset }),
// each with a stable id. Everything else (speech clips, poses, frames) is
// derived from it and can be rebuilt, so the script is also what a project
// saves.
//
// Pure data, no DOM: used by the app, the bake and the tests.
import { normalizePerformance } from '../core/protocol.js';

export class Script {
  constructor(beats = []) {
    this.beats = [];
    this.nextId = 1;
    this.listeners = new Set();
    this.revision = 0;                 // counts edits, so derived data can tell when it is stale
    this.replaceAll(beats, { silent: true });
  }

  #stamp(raw) {
    const beat = { ...(raw && typeof raw === 'object' ? raw : {}) };
    // Keep ids unique: take the given one if it is free, otherwise hand out the next.
    const taken = (id) => this.beats.some((other) => other.id === id);
    if (typeof beat.id !== 'string' || !beat.id || taken(beat.id)) {
      do { beat.id = `b${this.nextId}`; this.nextId += 1; } while (taken(beat.id));
    }
    const match = /^b(\d+)$/.exec(beat.id);
    if (match) this.nextId = Math.max(this.nextId, Number(match[1]) + 1);
    return beat;
  }

  #changed(change) {
    this.revision += 1;
    for (const listener of this.listeners) listener(change, this);
  }

  /** listener({ type: 'replace' | 'add' | 'update' | 'remove' | 'move', id? }, script) -> unsubscribe */
  onChange(listener) {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  get length() { return this.beats.length; }

  list() { return this.beats.map((beat) => structuredClone(beat)); }

  get(id) { const beat = this.beats.find((item) => item.id === id); return beat ? structuredClone(beat) : null; }

  indexOf(id) { return this.beats.findIndex((beat) => beat.id === id); }

  replaceAll(raws, { silent = false } = {}) {
    this.beats = [];
    this.nextId = 1;
    for (const raw of Array.isArray(raws) ? raws : []) this.beats.push(this.#stamp(raw));
    if (!silent) this.#changed({ type: 'replace' });
    return this;
  }

  add(raw, index = this.beats.length) {
    const beat = this.#stamp(raw);
    this.beats.splice(Math.max(0, Math.min(index, this.beats.length)), 0, beat);
    this.#changed({ type: 'add', id: beat.id });
    return beat.id;
  }

  /** Merge a patch into one beat (a key set to undefined is removed). */
  update(id, patch) {
    const index = this.indexOf(id);
    if (index < 0) return false;
    const next = { ...this.beats[index], ...patch, id };
    for (const key of Object.keys(next)) if (next[key] === undefined) delete next[key];
    this.beats[index] = next;
    this.#changed({ type: 'update', id });
    return true;
  }

  remove(id) {
    const index = this.indexOf(id);
    if (index < 0) return false;
    this.beats.splice(index, 1);
    this.#changed({ type: 'remove', id });
    return true;
  }

  move(id, toIndex) {
    const index = this.indexOf(id);
    if (index < 0) return false;
    const [beat] = this.beats.splice(index, 1);
    this.beats.splice(Math.max(0, Math.min(toIndex, this.beats.length)), 0, beat);
    this.#changed({ type: 'move', id });
    return true;
  }

  /**
   * The beats as the director wants them: [{ id, beat, warnings }] where beat is
   * the normalised form (core/protocol.js). A beat that normalises to nothing
   * is kept as an empty pause so ids and positions never shift.
   */
  normalized() {
    return this.beats.map(({ id, ...raw }) => {
      const [beat] = normalizePerformance([raw], this.actNormalizer ? { acts: this.actNormalizer } : {});
      return { id, beat: beat || { say: '', face: null, motions: [], acts: [], wait: 0, reset: false, warnings: [] }, warnings: beat?.warnings || [] };
    });
  }

  toJSON() { return this.list(); }
}
