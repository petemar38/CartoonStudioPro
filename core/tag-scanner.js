// Finds literal tags (e.g. "<think>", "<|tool_call_start|>") in text that
// arrives in arbitrary chunks. A tag split across two chunks is held back
// until it can be recognised, so the output never depends on where the
// transport happened to cut the stream.
export class TagScanner {
  /** @param tags array of literal tags; matching is case-insensitive */
  constructor(tags) {
    this.tags = [...new Set(tags.map((tag) => tag.toLowerCase()))].sort((a, b) => b.length - a.length);
    this.firstChars = new Set(this.tags.map((tag) => tag[0]));
    this.buffer = '';
  }

  /** Feed text; returns tokens { type: 'text', text } | { type: 'tag', tag }. */
  write(text) {
    this.buffer += text;
    return this.#drain(false);
  }

  /** Stream finished: whatever is held back is plain text. */
  flush() {
    return this.#drain(true);
  }

  #drain(final) {
    const tokens = [];
    const buffer = this.buffer;
    const lower = buffer.toLowerCase();
    let start = 0;       // beginning of pending text
    let i = 0;
    while (i < buffer.length) {
      if (!this.firstChars.has(lower[i])) { i += 1; continue; }
      let matched = null; let partial = false;
      for (const tag of this.tags) {
        if (lower.startsWith(tag, i)) { matched = tag; break; }
        if (!final && i + tag.length > buffer.length && tag.startsWith(lower.slice(i))) partial = true;
      }
      if (matched) {
        if (i > start) tokens.push({ type: 'text', text: buffer.slice(start, i) });
        tokens.push({ type: 'tag', tag: matched });
        i += matched.length; start = i;
      } else if (partial) {
        break;                                   // could still become a tag: wait for more input
      } else {
        i += 1;
      }
    }
    const keepFrom = i < buffer.length ? i : buffer.length;
    if (keepFrom > start) tokens.push({ type: 'text', text: buffer.slice(start, keepFrom) });
    this.buffer = buffer.slice(keepFrom);
    return tokens;
  }
}
