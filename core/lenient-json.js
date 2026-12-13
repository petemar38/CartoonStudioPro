// Tolerant parser for what small local models emit when asked for JSON.
//
// Accepts strict JSON plus the usual near-misses: single-quoted strings,
// unquoted keys, trailing commas, Python literals (True/False/None), comments,
// and "pythonic" tool calls such as  perform(say="hi", motions=[...])  or
// [perform(...), perform(...)], which become { name, arguments } objects.
// With { partial: true } a value cut off mid-stream is closed as far as it
// got instead of throwing.

class Truncated extends Error {}

class Reader {
  constructor(text, partial) {
    this.text = text; this.i = 0; this.partial = partial; this.truncated = false;
  }

  fail(message) {
    const error = new SyntaxError(`${message} at position ${this.i}`);
    error.position = this.i;
    throw error;
  }

  end() {
    if (this.partial) { this.truncated = true; throw new Truncated(); }
    this.fail('Unexpected end of input');
  }

  skip() {
    const { text } = this;
    for (;;) {
      const c = text[this.i];
      if (c === ' ' || c === '\n' || c === '\r' || c === '\t' || c === '\u00a0' || c === '\ufeff') this.i += 1;
      else if (c === '/' && text[this.i + 1] === '/') { while (this.i < text.length && text[this.i] !== '\n') this.i += 1; }
      else if (c === '/' && text[this.i + 1] === '*') { const close = text.indexOf('*/', this.i + 2); this.i = close < 0 ? text.length : close + 2; }
      else if (c === '#' && this.i > 0) { while (this.i < text.length && text[this.i] !== '\n') this.i += 1; }
      else break;
    }
  }

  value() {
    this.skip();
    const c = this.text[this.i];
    if (c === undefined) this.end();
    if (c === '{') return this.object();
    if (c === '[') return this.list(']');
    if (c === '(') return this.list(')');
    if (c === '"' || c === "'" || c === '\u201c' || c === '\u2018') return this.string();
    if (c === '-' || c === '+' || c === '.' || (c >= '0' && c <= '9')) return this.number();
    if (/[A-Za-z_$]/.test(c)) return this.word();
    return this.fail(`Unexpected "${c}"`);
  }

  string() {
    const { text } = this;
    const open = text[this.i];
    const close = open === '\u201c' ? '\u201d' : open === '\u2018' ? '\u2019' : open;
    this.i += 1;
    let out = '';
    for (;;) {
      const c = text[this.i];
      if (c === undefined) { if (this.partial) { this.truncated = true; return out; } this.end(); }
      if (c === close) { this.i += 1; return out; }
      if (c === '\\') {
        const next = text[this.i + 1];
        if (next === undefined) { if (this.partial) { this.truncated = true; this.i += 1; return out; } this.end(); }
        if (next === 'u') {
          const hex = text.slice(this.i + 2, this.i + 6);
          if (hex.length < 4) { if (this.partial) { this.truncated = true; this.i = text.length; return out; } this.end(); }
          if (!/^[0-9a-fA-F]{4}$/.test(hex)) this.fail('Bad unicode escape');
          out += String.fromCharCode(parseInt(hex, 16)); this.i += 6;
        } else {
          out += { n: '\n', r: '\r', t: '\t', b: '\b', f: '\f', '/': '/', '\\': '\\', '"': '"', "'": "'" }[next] ?? next;
          this.i += 2;
        }
      } else { out += c; this.i += 1; }
    }
  }

  number() {
    const match = this.text.slice(this.i).match(/^[-+]?(?:\d+\.?\d*(?:[eE][-+]?\d+)?|\.\d+(?:[eE][-+]?\d+)?|Infinity|NaN)/);
    if (!match) return this.fail('Bad number');
    this.i += match[0].length;
    const value = Number(match[0]);
    return Number.isFinite(value) ? value : null;
  }

  word() {
    const match = this.text.slice(this.i).match(/^[A-Za-z_$][\w$.]*/);
    const name = match[0];
    this.i += name.length;
    const save = this.i;
    this.skip();
    if (this.text[this.i] === '(') return this.call(name);
    this.i = save;
    switch (name) {
      case 'true': case 'True': return true;
      case 'false': case 'False': return false;
      case 'null': case 'None': case 'undefined': case 'nil': return null;
      case 'NaN': case 'Infinity': return null;
      default: return name;                     // bare word: treat as a string
    }
  }

  /** name(key=value, ...) or name({...}) -> { name, arguments } */
  call(name) {
    this.i += 1;                                // (
    const args = {}; const positional = [];
    for (;;) {
      try { this.skip(); } catch (error) { if (error instanceof Truncated) break; throw error; }
      const c = this.text[this.i];
      if (c === undefined) { if (this.partial) { this.truncated = true; break; } this.end(); }
      if (c === ')') { this.i += 1; break; }
      if (c === ',') { this.i += 1; continue; }
      const keyed = this.text.slice(this.i).match(/^([A-Za-z_$][\w$]*)\s*=(?!=)/);
      try {
        if (keyed) { this.i += keyed[0].length; args[keyed[1]] = this.value(); }
        else positional.push(this.value());
      } catch (error) { if (error instanceof Truncated) break; throw error; }
    }
    if (positional.length === 1 && positional[0] && typeof positional[0] === 'object' && !Array.isArray(positional[0])) Object.assign(args, positional[0]);
    else if (positional.length) args._ = positional;
    return { name, arguments: args };
  }

  object() {
    this.i += 1;
    const out = {};
    for (;;) {
      try { this.skip(); } catch (error) { if (error instanceof Truncated) return out; throw error; }
      const c = this.text[this.i];
      if (c === undefined) { if (this.partial) { this.truncated = true; return out; } this.end(); }
      if (c === '}') { this.i += 1; return out; }
      if (c === ',') { this.i += 1; continue; }
      let key;
      if (c === '"' || c === "'" || c === '\u201c' || c === '\u2018') key = this.string();
      else {
        const match = this.text.slice(this.i).match(/^[\w$.-]+/);
        if (!match) this.fail(`Unexpected "${c}" in object`);
        key = match[0]; this.i += key.length;
      }
      this.skip();
      const separator = this.text[this.i];
      if (separator === undefined) { if (this.partial) { this.truncated = true; return out; } this.end(); }
      if (separator !== ':' && separator !== '=') this.fail('Expected ":"');
      this.i += 1;
      try { out[key] = this.value(); } catch (error) { if (error instanceof Truncated) return out; throw error; }
    }
  }

  list(close) {
    this.i += 1;
    const out = [];
    for (;;) {
      try { this.skip(); } catch (error) { if (error instanceof Truncated) return out; throw error; }
      const c = this.text[this.i];
      if (c === undefined) { if (this.partial) { this.truncated = true; return out; } this.end(); }
      if (c === close) { this.i += 1; return out; }
      if (c === ',') { this.i += 1; continue; }
      try { out.push(this.value()); } catch (error) { if (error instanceof Truncated) return out; throw error; }
    }
  }
}

/** Strip a Markdown code fence wrapper and surrounding prose around the first JSON-ish value. */
function trimToValue(text) {
  let source = String(text).trim();
  const fence = source.match(/^```[\w-]*\s*\n?([\s\S]*?)(?:```\s*)?$/);
  if (fence) source = fence[1].trim();
  return source;
}

/**
 * Parse leniently. Throws SyntaxError when the text is not parseable.
 * @param options.partial  close a value that was cut off instead of throwing
 * @returns the parsed value
 */
export function parseLenient(text, { partial = false } = {}) {
  const source = trimToValue(text);
  if (!partial) {
    try { return JSON.parse(source); } catch { /* fall through to the tolerant reader */ }
  }
  const reader = new Reader(source, partial);
  let value;
  try {
    value = reader.value();
  } catch (error) {
    if (error instanceof Truncated) return undefined;
    throw error;
  }
  if (!partial) {
    reader.skip();
    // Several values in a row (JSON lines, or calls separated by newlines/semicolons).
    if (reader.i < source.length) {
      const values = [value];
      while (reader.i < source.length) {
        if (source[reader.i] === ',' || source[reader.i] === ';') { reader.i += 1; reader.skip(); continue; }
        values.push(reader.value());
        reader.skip();
      }
      return values;
    }
  }
  return value;
}

/** parseLenient that returns `fallback` instead of throwing. */
export function tryParseLenient(text, options, fallback = undefined) {
  try { const value = parseLenient(text, options); return value === undefined ? fallback : value; } catch { return fallback; }
}
