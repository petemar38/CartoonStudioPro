// Incremental scanner for puppet payloads that arrive as JSON text one token
// at a time (tool-call arguments, or JSON written straight into the reply).
//
// It does not wait for the whole document: every beat is handed over the
// moment its closing bracket arrives, and the text of a "say" string is
// streamed out while it is still being written, so speech synthesis for the
// first sentence can start before the model has finished the payload.
//
// Understands the shapes a model may choose:
//   { "say": ..., "motions": [...] }                      one beat
//   { "beats": [ {...}, {...} ] }                         beat list
//   [ {...}, {...} ]                                      beat list
//   { "name": "perform", "arguments": { ... } }           tool-call wrapper
//   [perform(say="...", motions=[...]), perform(...)]     pythonic calls
//   several of the above one after another (JSON lines)
import { parseLenient } from './lenient-json.js';

const SAY_KEYS = new Set(['say', 'text', 'speak', 'speech', 'says', 'utterance', 'line']);
const LIST_KEYS = new Set(['beats', 'performance', 'sequence', 'steps']);
const WRAPPER_KEYS = new Set(['arguments', 'parameters', 'args', 'input']);
const CLOSE = { '{': '}', '[': ']', '(': ')' };
const ESCAPES = { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f' };

export class JsonBeatStream {
  /**
   * @param handlers {
   *   onBeat(raw, info)      a complete beat (or wrapper) object, already parsed
   *   onSayText(text, info)  decoded characters of a "say" string as they arrive
   *   onSayEnd(info)         the "say" string closed
   *   onRootEnd()            a top-level value finished
   *   onError(message)       a value could not be parsed
   * }  info = { root, beat } counters identifying the beat within this stream
   */
  constructor(handlers = {}) {
    this.handlers = handlers;
    this.text = '';
    this.pos = 0;
    this.stack = [];              // open containers
    this.string = null;           // { quote, start, isSay, pendingEscape }
    this.valueStart = -1;         // start of the current bare token at this level
    this.lastKey = null;          // most recent key in the current container
    this.pendingString = null;    // last closed string at this level (candidate key)
    this.rootCount = 0;
    this.beatCount = 0;
    this.rootEmitted = 0;         // beats emitted from the current root
    this.rootStart = -1;
    this.idle = true;             // between top-level values
  }

  get depth() { return this.stack.length; }

  /** True while a top-level value is open. */
  get open() { return !this.idle; }

  write(chunk) {
    if (!chunk) return;
    this.text += chunk;
    const { text } = this;
    while (this.pos < text.length) {
      const consumed = this.string ? this.#inString() : this.#outside();
      if (!consumed) break;                       // need more input (partial escape)
    }
  }

  /** No more input: salvage whatever an unfinished value contains. */
  end() {
    if (this.idle) return;
    const source = this.text.slice(this.rootStart);
    let value;
    try { value = parseLenient(source, { partial: true }); } catch (error) { this.handlers.onError?.(`Unreadable payload: ${error.message}`); }
    this.#reset();
    if (value === undefined) return;
    const beats = this.#beatsOf(value);
    for (const beat of beats.slice(this.rootEmitted)) this.#emitBeat(beat, true);
    this.rootEmitted = 0;
    this.rootCount += 1;
    this.handlers.onRootEnd?.();
  }

  #reset() {
    this.stack.length = 0; this.string = null; this.valueStart = -1; this.lastKey = null; this.pendingString = null; this.idle = true;
  }

  #beatsOf(value) {
    let v = value;
    for (let depth = 0; depth < 3 && v && typeof v === 'object' && !Array.isArray(v); depth += 1) {
      const key = Object.keys(v).find((name) => WRAPPER_KEYS.has(name));
      if (key && v[key] && typeof v[key] === 'object') v = v[key]; else break;
    }
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      const key = Object.keys(v).find((name) => LIST_KEYS.has(name));
      if (key && Array.isArray(v[key])) return v[key];
      return [value];
    }
    return Array.isArray(v) ? v : [];
  }

  #emitBeat(raw, partial = false) {
    const info = { root: this.rootCount, beat: this.beatCount, partial };
    this.beatCount += 1; this.rootEmitted += 1;
    this.handlers.onBeat?.(raw, info);
  }

  #inString() {
    const { text, string } = this;
    while (this.pos < text.length) {
      const c = text[this.pos];
      if (c === '\\') {
        const next = text[this.pos + 1];
        if (next === undefined) return false;
        if (next === 'u') {
          if (this.pos + 6 > text.length) return false;
          if (string.isSay) this.#say(String.fromCharCode(parseInt(text.slice(this.pos + 2, this.pos + 6), 16) || 0xfffd));
          this.pos += 6;
        } else {
          if (string.isSay) this.#say(ESCAPES[next] ?? next);
          this.pos += 2;
        }
        continue;
      }
      if (c === string.quote) {
        this.pos += 1;
        const top = this.stack[this.stack.length - 1];
        if (string.isSay) { this.#flushSay(); this.handlers.onSayEnd?.({ root: this.rootCount, beat: this.beatCount }); }
        this.pendingString = text.slice(string.start + 1, this.pos - 1);
        if (top) top.hadValue = true;
        this.string = null;
        return true;
      }
      if (string.isSay) this.#say(c);
      this.pos += 1;
    }
    if (string.isSay) this.#flushSay();
    return true;
  }

  #say(text) { this.sayBuffer = (this.sayBuffer || '') + text; }

  #flushSay() {
    if (!this.sayBuffer) return;
    const text = this.sayBuffer; this.sayBuffer = '';
    this.handlers.onSayText?.(text, { root: this.rootCount, beat: this.beatCount });
  }

  #outside() {
    const { text } = this;
    const c = text[this.pos];
    const top = this.stack[this.stack.length - 1];

    if (c === '"' || c === "'") {
      if (this.idle) { this.pos += 1; return true; }               // stray quote between values
      const isSay = Boolean(top && top.streamsSay && top.type !== '[' && this.lastKey !== null && SAY_KEYS.has(this.lastKey) && top.expectValue);
      this.string = { quote: c, start: this.pos, isSay };
      if (top) top.expectValue = false;
      this.pos += 1;
      return true;
    }

    if (c === '{' || c === '[' || c === '(') {
      if (this.idle) {
        this.idle = false; this.rootEmitted = 0;
        this.rootStart = c === '(' && this.valueStart >= 0 ? this.valueStart : this.pos;
      }
      const start = c === '(' && this.valueStart >= 0 ? this.valueStart : this.pos;
      const parent = top;
      const key = parent ? this.lastKey : null;
      let role = 'other';
      if (!parent) role = c === '[' ? 'list' : 'root';
      else if ((parent.role === 'root' || parent.role === 'wrapper') && parent.type === '{') {
        if (c === '[' && LIST_KEYS.has(key)) role = 'list';
        else if (c === '{' && WRAPPER_KEYS.has(key)) role = 'wrapper';
      } else if (parent.role === 'list' && (c === '{' || c === '(')) role = 'beat';
      else if (parent.role === 'beat' && parent.type === '(' && c === '{' && key === null) role = 'beat-args';
      if (role === 'list' && parent) { for (const frame of this.stack) frame.hasList = true; }
      const streamsSay = role === 'root' || role === 'wrapper' || role === 'beat' || role === 'beat-args';
      this.stack.push({ type: c, start, role, streamsSay, hasList: false, expectValue: c !== '{', hadValue: false });
      if (parent) parent.expectValue = false;
      this.lastKey = null; this.pendingString = null; this.valueStart = -1;
      this.pos += 1;
      return true;
    }

    if (c === '}' || c === ']' || c === ')') {
      this.pos += 1;
      if (!top) return true;                                        // stray closer
      if (CLOSE[top.type] !== c) {
        // Mismatched bracket: treat as closing the nearest matching container.
        const index = this.stack.map((frame) => CLOSE[frame.type]).lastIndexOf(c);
        if (index < 0) return true;
        this.stack.length = index + 1;
      }
      const frame = this.stack.pop();
      this.lastKey = null; this.pendingString = null; this.valueStart = -1;
      const parent = this.stack[this.stack.length - 1];
      if (parent) parent.hadValue = true;
      if (frame.role === 'beat') this.#parseAndEmit(frame.start, this.pos);
      if (this.stack.length === 0) {
        if ((frame.role === 'root') && !frame.hasList) this.#parseAndEmit(frame.start, this.pos);
        else if (frame.role === 'root' && this.rootEmitted === 0) this.#parseAndEmit(frame.start, this.pos);
        this.idle = true; this.rootCount += 1;
        this.handlers.onRootEnd?.();
      }
      return true;
    }

    if (c === ':' || c === '=') {
      if (top && (top.type === '{' || top.type === '(')) {
        if (this.pendingString !== null) this.lastKey = this.pendingString;
        else if (this.valueStart >= 0) this.lastKey = text.slice(this.valueStart, this.pos).trim();
        top.expectValue = true;
      }
      this.pendingString = null; this.valueStart = -1;
      this.pos += 1;
      return true;
    }

    if (c === ',' || c === ';') {
      if (top) { top.expectValue = top.type !== '{'; if (top.type !== '[') this.lastKey = null; }
      this.pendingString = null; this.valueStart = -1;
      this.pos += 1;
      return true;
    }

    if (c === ' ' || c === '\n' || c === '\r' || c === '\t') { this.pos += 1; return true; }

    // Bare token (number, true/false, identifier before "(" or "=").
    if (this.valueStart < 0) this.valueStart = this.pos;
    this.pos += 1;
    return true;
  }

  #parseAndEmit(start, end) {
    const source = this.text.slice(start, end);
    try {
      const value = parseLenient(source);
      this.#emitBeat(value);
    } catch (error) {
      this.handlers.onError?.(`Unreadable beat (${error.message}): ${source.slice(0, 120)}`);
    }
  }
}
