// Separates a reasoning model's private thinking from what it wants said.
//
// Handles inline <think>...</think> blocks (LFM2.5-Thinking, DeepSeek-R1
// style), tags split across stream chunks, an unclosed block at the end of the
// stream, and servers whose chat template opens the block for the model so
// that only "</think>" ever appears in the text ("orphan close").
import { TagScanner } from './tag-scanner.js';

export const THINK_OPEN_TAGS = Object.freeze(['<think>', '<thinking>', '<reasoning>', '<|begin_of_thought|>']);
export const THINK_CLOSE_TAGS = Object.freeze(['</think>', '</thinking>', '</reasoning>', '<|end_of_thought|>']);
const MAX_ASSUMED = 256 * 1024;

export class ThinkFilter {
  /**
   * @param handlers {
   *   onVisible(text), onReasoning(text),
   *   onOrphanClose()            a closing tag arrived with no opening tag
   *   onAssumptionDropped(text)  `startInside` turned out to be wrong; `text` was reported as reasoning and is not
   * }
   * @param options.startInside  assume the stream starts inside a think block
   *        (the server strips the opening tag). The assumption is given up as
   *        soon as the stream shows otherwise: it opens with a payload
   *        ("{", "[", "<tool...") or dropAssumption() is called.
   */
  constructor(handlers, { startInside = false } = {}) {
    this.handlers = handlers;
    this.inside = Boolean(startInside);
    this.assumed = this.inside;        // inside only because we were told so; no tag seen yet
    this.undecided = this.assumed;     // the first visible character has not been looked at yet
    this.assumedText = '';
    this.sawOpen = false;
    this.orphanClose = false;
    this.scanner = new TagScanner([...THINK_OPEN_TAGS, ...THINK_CLOSE_TAGS]);
  }

  write(text) { this.#handle(this.scanner.write(text)); }

  end() { this.#handle(this.scanner.flush()); }

  /** True while the filter is inside a think block only by assumption. */
  get assuming() { return this.assumed; }

  /**
   * The stream is not inside a think block after all (for example the server
   * reports reasoning in a separate field). Text that was held back under the
   * assumption is handed to onAssumptionDropped.
   */
  dropAssumption() {
    if (!this.assumed) return;
    this.assumed = false; this.undecided = false; this.inside = false;
    const text = this.assumedText;
    this.assumedText = '';
    this.handlers.onAssumptionDropped?.(text);
  }

  #handle(tokens) {
    for (const token of tokens) {
      if (token.type === 'text') {
        if (!token.text) continue;
        if (this.undecided) {
          const first = token.text.trimStart()[0];
          if (first === undefined) continue;                       // leading whitespace decides nothing
          this.undecided = false;
          // Thinking never opens with a payload; this is the answer itself.
          if (first === '{' || first === '[' || first === '<') { this.assumed = false; this.inside = false; }
        }
        if (this.inside) {
          if (this.assumed && this.assumedText.length < MAX_ASSUMED) this.assumedText += token.text;
          this.handlers.onReasoning?.(token.text);
        } else this.handlers.onVisible?.(token.text);
      } else if (THINK_OPEN_TAGS.includes(token.tag)) {
        this.inside = true; this.sawOpen = true;
        this.assumed = false; this.undecided = false; this.assumedText = '';
      } else if (this.inside) {
        this.inside = false;
        this.assumed = false; this.undecided = false; this.assumedText = '';
      } else {
        // "</think>" with no opening tag: everything so far was reasoning that
        // the server did not mark. The consumer decides what to retract.
        this.orphanClose = true;
        this.handlers.onOrphanClose?.();
      }
    }
  }
}
