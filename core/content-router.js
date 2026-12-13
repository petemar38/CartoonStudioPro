// Routes the visible part of a reply: prose goes to the sentence chunker,
// puppet payloads (tagged tool calls or bare JSON) go to the beat scanner.
//
// Recognised inline tool-call wrappers:
//   <|tool_call_start|> ... <|tool_call_end|>   (LFM2 family)
//   <tool_call> ... </tool_call>                (Hermes / Qwen style)
//   <puppet> ... </puppet>, <function_call> ... </function_call>
// plus a JSON object/array (optionally inside a ``` fence) that starts a line.
import { TagScanner } from './tag-scanner.js';
import { JsonBeatStream } from './json-stream.js';

const OPEN_TAGS = ['<|tool_call_start|>', '<tool_call>', '<puppet>', '<function_call>'];
const CLOSE_TAGS = ['<|tool_call_end|>', '</tool_call>', '</puppet>', '</function_call>'];
const DROP_TAGS = ['<|im_end|>', '<|im_start|>', '<|endoftext|>', '<|eot_id|>', '<|end_of_text|>', '<|startoftext|>', '</s>', '<|tool_response_start|>', '<|tool_response_end|>'];

export class ContentRouter {
  /**
   * @param handlers {
   *   onProse(text)                       text to be spoken
   *   onBeat(raw, info), onSayText, onSayEnd, onError   see JsonBeatStream
   *   onPayloadStart(), onPayloadEnd()    a JSON/tool-call region began/ended
   * }
   */
  constructor(handlers) {
    this.handlers = handlers;
    this.scanner = new TagScanner([...OPEN_TAGS, ...CLOSE_TAGS, ...DROP_TAGS, '```']);
    this.mode = 'prose';              // 'prose' | 'tagged' | 'json'
    this.lineStart = true;
    this.inFence = false;
    this.fenceHeader = false;         // swallowing the "json" after an opening fence
    this.json = null;
    this.payloads = 0;
  }

  write(text) { this.#handle(this.scanner.write(text)); }

  end() {
    this.#handle(this.scanner.flush());
    if (this.json) { this.json.end(); this.#closePayload(); }
  }

  #openPayload(mode) {
    this.mode = mode;
    this.payloads += 1;
    this.json = new JsonBeatStream({
      onBeat: (raw, info) => this.handlers.onBeat?.(raw, { ...info, payload: this.payloads }),
      onSayText: (chunk, info) => this.handlers.onSayText?.(chunk, { ...info, payload: this.payloads }),
      onSayEnd: (info) => this.handlers.onSayEnd?.({ ...info, payload: this.payloads }),
      onError: (message) => this.handlers.onError?.(message),
    });
    this.handlers.onPayloadStart?.();
  }

  #closePayload() {
    this.json = null;
    this.mode = 'prose';
    this.lineStart = true;
    this.handlers.onPayloadEnd?.();
  }

  #handle(tokens) {
    for (const token of tokens) {
      if (token.type === 'tag') {
        if (OPEN_TAGS.includes(token.tag)) {
          if (this.json) { this.json.end(); this.#closePayload(); }
          this.#openPayload('tagged');
        } else if (CLOSE_TAGS.includes(token.tag)) {
          if (this.json) { this.json.end(); this.#closePayload(); }
        } else if (token.tag === '```') {
          if (this.mode === 'tagged') continue;
          if (this.json && this.mode === 'json' && this.json.open) { this.json.write('```'); continue; }
          this.inFence = !this.inFence;
          this.fenceHeader = this.inFence;
          this.lineStart = true;
        }
        // DROP_TAGS: nothing to do.
        continue;
      }
      this.#text(token.text);
    }
  }

  #text(text) {
    let i = 0;
    while (i < text.length) {
      if (this.mode === 'tagged') { this.json.write(text.slice(i)); return; }
      if (this.mode === 'json') {
        // Feed until the top-level value closes, then look at what follows.
        let j = i;
        while (j < text.length) {
          this.json.write(text[j]); j += 1;
          if (!this.json.open) break;
        }
        i = j;
        if (!this.json.open) this.#closePayload();
        continue;
      }
      // Prose.
      if (this.fenceHeader) {
        const newline = text.indexOf('\n', i);
        if (newline < 0) return;                       // still on the ```json line
        this.fenceHeader = false; i = newline + 1; this.lineStart = true;
        continue;
      }
      const c = text[i];
      if (this.lineStart && (c === '{' || c === '[')) { this.#openPayload('json'); continue; }
      if (this.lineStart && (c === ',' || c === ';') && this.payloads > 0) { i += 1; continue; }   // separators between payloads
      // Emit a run of prose up to the next possible payload start.
      let j = i;
      while (j < text.length) {
        const ch = text[j];
        if (this.lineStart && (ch === '{' || ch === '[')) break;
        if (ch === '\n') this.lineStart = true;
        else if (ch !== ' ' && ch !== '\t' && ch !== '\r') this.lineStart = false;
        j += 1;
      }
      if (j > i && !this.inFence) this.handlers.onProse?.(text.slice(i, j));
      else if (j > i && this.inFence) { /* code inside a fence is never spoken */ }
      i = j;
    }
  }
}
