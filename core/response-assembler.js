// Turns a streaming LLM reply into performance beats, as early as possible.
//
//   SSE text -> events -> { reasoning | content | tool-call deltas }
//   content  -> think filter -> router -> prose sentences / inline payloads
//   tool-call argument deltas -> incremental beat scanner
//
// Every beat is emitted the moment it is complete, so sentence 1 can be sent
// to speech synthesis and performed while the model is still decoding
// sentence 2. Reasoning (reasoning_content or <think> blocks) is reported
// separately and never spoken.
import { SseDecoder, parseStreamEvent } from './llm-stream.js';
import { ThinkFilter } from './think-filter.js';
import { ContentRouter } from './content-router.js';
import { JsonBeatStream } from './json-stream.js';
import { SentenceChunker, cleanForSpeech } from './sentence-chunker.js';
import { normalizePerformance, looksLikePerformance } from './protocol.js';
import { tryParseLenient } from './lenient-json.js';

export const DEFAULT_TOOL_NAMES = Object.freeze(['perform', 'puppet', 'act', 'speak', 'say', 'puppet_perform']);

export class ResponseAssembler {
  /**
   * @param handlers {
   *   onBeat(beat, meta)        normalised beat; meta = { id, source: 'prose'|'inline'|'tool' }
   *   onSpeechHint(text)        a sentence that will be spoken soon (prefetch its audio)
   *   onReasoning(text)         reasoning text delta (not spoken)
   *   onState(state)            'thinking' | 'answering'
   *   onWarning(message)
   *   onRetract()               discard beats emitted so far (they turned out to be reasoning)
   * }
   * @param options { chunking, startInThink, toolNames }
   */
  constructor(handlers = {}, options = {}) {
    this.handlers = handlers;
    this.options = options;
    this.toolNames = new Set((options.toolNames || DEFAULT_TOOL_NAMES).map((name) => name.toLowerCase()));
    this.decoder = new SseDecoder((payload) => this.writeEvent(parseStreamEvent(payload)));
    this.think = new ThinkFilter({
      onVisible: (text) => this.#visible(text),
      onReasoning: (text) => this.#reasoning(text),
      onOrphanClose: () => this.#orphanClose(),
      onAssumptionDropped: (text) => this.#notReasoning(text),
    }, { startInside: Boolean(options.startInThink) });
    this.router = new ContentRouter({
      onProse: (text) => this.#prose(text),
      onPayloadStart: () => this.#flushProse(),
      onBeat: (raw) => this.#rawBeat(raw, 'inline'),
      onSayText: (text, info) => this.#sayText(`inline:${info.payload}:${info.beat}`, text),
      onSayEnd: (info) => this.#sayEnd(`inline:${info.payload}:${info.beat}`),
      onError: (message) => this.#warn(message),
    });
    this.proseChunker = null;
    this.hintChunkers = new Map();
    this.tools = new Map();           // index -> { name, id, text, stream, ended }
    this.state = null;
    this.beatCount = 0;
    this.finished = false;
    this.summary = {
      beats: 0, spokenText: '', visibleContent: '', reasoningChars: 0, toolCalls: [], finishReason: null,
      usedNativeTools: false, sawThinkTags: false, orphanThinkClose: false, assumedThinkMiss: false, error: null, usage: null, warnings: [],
    };
  }

  /** Feed raw response text (SSE or NDJSON framing). */
  write(text) { if (!this.finished) this.decoder.write(text); }

  /** Feed one already-parsed event (see parseStreamEvent). */
  writeEvent(event) {
    if (this.finished) return;
    if (event.error) { this.summary.error = event.error; this.#warn(event.error); return; }
    if (event.usage) this.summary.usage = event.usage;
    if (event.reasoning) {
      // Reasoning arrives in its own field, so the content is not inside a think block.
      this.think.dropAssumption();
      this.#reasoning(event.reasoning);
    }
    if (event.content) {
      this.summary.rawContentSeen = true;
      this.think.write(event.content);
    }
    for (const call of event.toolCalls) this.#toolDelta(call);
    if (event.finishReason) this.summary.finishReason = event.finishReason;
  }

  /** The stream is over: flush everything that is still buffered. */
  end() {
    if (this.finished) return this.summary;
    this.decoder.end();
    this.finished = true;
    this.think.end();
    if (this.think.assuming) {
      // The stream was assumed to start inside a think block but never closed
      // one. Cut off mid-thought (token limit): it really was reasoning.
      // Otherwise the model simply did not think this time: that was the answer.
      if (this.summary.finishReason === 'length') this.#warn('The reply ended inside the reasoning block (token limit); nothing was said.');
      else { this.summary.assumedThinkMiss = true; this.think.dropAssumption(); }
    }
    this.router.end();
    this.#flushProse();
    for (const [, tool] of this.tools) this.#endTool(tool);
    for (const key of [...this.hintChunkers.keys()]) this.#sayEnd(key);
    this.summary.sawThinkTags = this.think.sawOpen;
    this.summary.beats = this.beatCount;
    this.summary.toolCalls = [...this.tools.values()].map((tool) => ({ id: tool.id, name: tool.name, arguments: tool.text }));
    return this.summary;
  }

  #setState(state) {
    if (this.state === state) return;
    this.state = state;
    this.handlers.onState?.(state);
  }

  #warn(message) {
    this.summary.warnings.push(message);
    this.handlers.onWarning?.(message);
  }

  #reasoning(text) {
    this.summary.reasoningChars += text.length;
    this.#setState('thinking');
    this.handlers.onReasoning?.(text);
  }

  #visible(text) {
    if (text.trim()) this.#setState('answering');
    this.summary.visibleContent += text;
    this.router.write(text);
  }

  /** Text that was reported as reasoning under a wrong "starts inside a think block" assumption. */
  #notReasoning(text) {
    if (!text) return;
    this.summary.reasoningChars = Math.max(0, this.summary.reasoningChars - text.length);
    this.#visible(text);
  }

  #orphanClose() {
    // The server swallowed the opening <think>: everything so far was reasoning.
    this.summary.orphanThinkClose = true;
    const mistaken = this.summary.visibleContent;
    this.summary.visibleContent = '';
    this.summary.spokenText = '';
    this.summary.reasoningChars += mistaken.length;
    this.proseChunker = null;
    this.hintChunkers.clear();
    this.router = new ContentRouter(this.router.handlers);
    this.beatCount = 0;
    this.handlers.onRetract?.();
    if (mistaken) this.handlers.onReasoning?.(mistaken);
  }

  #prose(text) {
    if (!this.proseChunker) {
      this.proseChunker = new SentenceChunker((chunk) => {
        const say = cleanForSpeech(chunk);
        if (say) this.#emit({ say, face: null, wait: 0, reset: false, motions: [], acts: [], warnings: [] }, 'prose');
      }, this.options.chunking);
    }
    this.proseChunker.write(text);
  }

  #flushProse() {
    if (!this.proseChunker) return;
    const chunker = this.proseChunker;
    this.proseChunker = null;
    chunker.end();
  }

  #sayText(key, text) {
    let chunker = this.hintChunkers.get(key);
    if (!chunker) {
      chunker = new SentenceChunker((chunk) => { const say = cleanForSpeech(chunk); if (say) this.handlers.onSpeechHint?.(say); }, this.options.chunking);
      this.hintChunkers.set(key, chunker);
    }
    chunker.write(text);
  }

  #sayEnd(key) {
    const chunker = this.hintChunkers.get(key);
    if (!chunker) return;
    this.hintChunkers.delete(key);
    chunker.end();
  }

  #rawBeat(raw, source) {
    let value = raw;
    // OpenAI-style nested wrapper: { name, arguments: "<json string>" }
    if (value && typeof value === 'object' && typeof value.arguments === 'string') {
      value = { ...value, arguments: tryParseLenient(value.arguments, {}, {}) };
    }
    if (!looksLikePerformance(value)) {
      this.#warn(`Ignored JSON that is not a puppet payload: ${JSON.stringify(raw).slice(0, 100)}`);
      return;
    }
    for (const beat of normalizePerformance(value)) {
      for (const warning of beat.warnings) this.#warn(warning);
      if (beat.say) beat.say = cleanForSpeech(beat.say);
      if (!beat.say && !beat.motions.length && !beat.acts.length && !beat.face && !beat.reset && !(beat.wait > 0)) continue;
      this.#emit(beat, source);
    }
  }

  #emit(beat, source) {
    this.#setState('answering');
    const id = this.beatCount;
    this.beatCount += 1;
    if (beat.say) this.summary.spokenText += (this.summary.spokenText ? ' ' : '') + beat.say;
    this.handlers.onBeat?.(beat, { id, source });
  }

  #toolDelta(call) {
    this.summary.usedNativeTools = true;
    this.#flushProse();
    // A new call index means every earlier call is complete.
    for (const [index, tool] of this.tools) if (index < call.index) this.#endTool(tool);
    let tool = this.tools.get(call.index);
    if (!tool) {
      tool = { index: call.index, id: call.id, name: call.name, text: '', ended: false, stream: null, accepted: null };
      tool.stream = new JsonBeatStream({
        onBeat: (raw) => { if (this.#acceptTool(tool, raw)) this.#rawBeat(raw, 'tool'); },
        onSayText: (text, info) => { if (tool.accepted !== false) this.#sayText(`tool:${tool.index}:${info.beat}`, text); },
        onSayEnd: (info) => this.#sayEnd(`tool:${tool.index}:${info.beat}`),
        onError: (message) => this.#warn(message),
      });
      this.tools.set(call.index, tool);
    }
    if (call.id) tool.id = call.id;
    if (call.name) tool.name = (tool.name && tool.name !== call.name && call.name.length < 40 && !tool.name.endsWith(call.name)) ? tool.name + call.name : call.name;
    if (call.arguments && !tool.ended) {
      tool.text += call.arguments;
      tool.stream.write(call.arguments);
    }
    if (call.complete || call.whole) this.#endTool(tool);
  }

  #acceptTool(tool, raw) {
    if (tool.accepted !== null) return tool.accepted;
    const name = (tool.name || '').toLowerCase();
    tool.accepted = !name || this.toolNames.has(name) || looksLikePerformance(raw);
    if (!tool.accepted) this.#warn(`Ignored call to unknown tool "${tool.name}".`);
    return tool.accepted;
  }

  #endTool(tool) {
    if (tool.ended) return;
    tool.ended = true;
    tool.stream.end();
  }
}
