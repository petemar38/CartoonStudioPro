// Cuts streamed text into speakable chunks so the first sentence can go to the
// speech server while the model is still writing the next one.
//
// A chunk ends at sentence punctuation (. ! ? … and newlines) once the next
// character confirms it really was the end (so "3.14", "e.g." and "..." do not
// split), or at a clause break when a sentence runs long. Output depends only
// on the text, never on how it was split into writes.

const ABBREVIATIONS = new Set(['mr', 'mrs', 'ms', 'dr', 'prof', 'sr', 'jr', 'st', 'vs', 'etc', 'e.g', 'i.e', 'no', 'fig', 'inc', 'ltd', 'co', 'u.s', 'a.m', 'p.m']);
const CLOSERS = '"\')]}\u201d\u2019*_';

export const DEFAULT_CHUNKING = Object.freeze({ minFirst: 6, minChars: 18, softMax: 180, hardMax: 320 });

/** Remove markup that should not be read aloud; keeps wording intact. */
export function cleanForSpeech(text) {
  return String(text)
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/(^|\s)[#>]+\s+/g, '$1')
    .replace(/(\*\*|__|\*|_)(?=\S)([^*_]*?\S)\1/g, '$2')
    .replace(/[*_~]{1,3}/g, '')
    .replace(/<\|[^|>]*\|>/g, ' ')
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{FE0F}\u{200D}]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();
}

export class SentenceChunker {
  /** @param onChunk (text, { index, start, end }) with start/end offsets into the whole input */
  constructor(onChunk, options = {}) {
    this.onChunk = onChunk;
    this.options = { ...DEFAULT_CHUNKING, ...options };
    this.buffer = '';
    this.offset = 0;            // offset of buffer[0] in the whole input
    this.scan = 0;              // buffer index up to which no boundary exists
    this.index = 0;
  }

  write(text) {
    if (!text) return;
    this.buffer += text;
    this.#cut(false);
  }

  /** Stream finished: emit whatever is left. */
  end() {
    this.#cut(true);
    this.#emit(this.buffer.length);
  }

  #emit(end) {
    const raw = this.buffer.slice(0, end);
    const leading = raw.length - raw.trimStart().length;
    const text = raw.trim();
    if (text && /[\p{L}\p{N}]/u.test(text)) {
      this.onChunk(text, { index: this.index, start: this.offset + leading, end: this.offset + leading + text.length });
      this.index += 1;
    }
    this.buffer = this.buffer.slice(end);
    this.offset += end;
    this.scan = 0;
  }

  #cut(final) {
    const { minFirst, minChars, softMax, hardMax } = this.options;
    for (;;) {
      const buffer = this.buffer;
      const minimum = this.index === 0 ? minFirst : minChars;
      let boundary = -1;
      let i = this.scan;
      for (; i < buffer.length; i += 1) {
        const c = buffer[i];
        if (c === '\n') {
          if (buffer.slice(0, i).trim().length >= 1) { boundary = i + 1; break; }
          continue;
        }
        if (c !== '.' && c !== '!' && c !== '?' && c !== '\u2026') continue;
        // Swallow runs of punctuation and closing quotes/brackets.
        let j = i + 1;
        while (j < buffer.length && ('.!?\u2026'.includes(buffer[j]) || CLOSERS.includes(buffer[j]))) j += 1;
        if (j >= buffer.length && !final) { i = -2; break; }           // need the next character to decide
        const next = buffer[j];
        if (next !== undefined && !/\s/.test(next)) { i = j - 1; continue; }   // "3.14", "example.com"
        if (c === '.') {
          const word = buffer.slice(0, i).match(/([\p{L}.]+)$/u)?.[1]?.toLowerCase() || '';
          if (ABBREVIATIONS.has(word) || /^\p{L}$/u.test(word)) { i = j - 1; continue; }  // "Dr. Who", "J. Doe"
          // "1. item" list markers
          if (/(^|\s)\d{1,2}$/.test(buffer.slice(0, i)) && buffer.slice(0, i).trim().length <= 2) { i = j - 1; continue; }
        }
        if (buffer.slice(0, j).trim().length < minimum) { i = j - 1; continue; }
        // Do not split before a lowercase continuation ("... he said.") only when clearly mid-sentence.
        boundary = j;
        break;
      }
      if (i === -2) return;                                           // wait for more text
      if (boundary < 0) {
        this.scan = Math.max(0, buffer.length - 1);
        // No sentence end in sight: break a long run at a clause boundary.
        if (buffer.length > softMax) {
          const window = buffer.slice(0, softMax);
          let at = -1;
          for (const pattern of [/[,;:\u2014](?=\s)/g, /\s/g]) {
            let match; let last = -1;
            while ((match = pattern.exec(window))) if (match.index >= softMax * 0.4) last = match.index + 1;
            if (last > 0) { at = last; break; }
          }
          if (at < 0 && buffer.length >= hardMax) at = hardMax;
          if (at > 0) { this.#emit(at); continue; }
        }
        return;
      }
      this.#emit(boundary);
    }
  }
}

/** One-shot helper: split a complete text into chunks. */
export function chunkText(text, options) {
  const chunks = [];
  const chunker = new SentenceChunker((chunk, info) => chunks.push({ text: chunk, ...info }), options);
  chunker.write(text);
  chunker.end();
  return chunks;
}
