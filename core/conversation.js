// ConversationEngine: one LLM turn from prompt to performance.
//
//   prompt (+ desktop context) -> streaming chat completion -> ResponseAssembler
//   -> beats -> PerformanceDirector (speech synthesis + playback + puppet)
//
// The engine owns the chat history and the request shape; the HTTP stream
// itself is an injected transport so the same code runs in Electron (IPC to
// the main process), in the offline demo (scripted stream) and under test.
import { ResponseAssembler } from './response-assembler.js';
import { buildToolDefinition, buildProtocolPrompt, TOOL_NAME } from './tool-spec.js';
import { formatDesktopContext, describeTrigger } from './telemetry.js';

// What the engine assumes for keys config.json leaves out. Model and token budget are those of the
// demo box (kept equal to config.json by tests/settings.test.js). `toolMode` and `startsInThink`
// stay on their adaptive values here - they work against any server, at the price of one refused
// request and one retracted sentence on a server like the box - and config.json states the box's.
export const DEFAULT_LLM_CONFIG = Object.freeze({
  baseUrl: 'http://127.0.0.1:8080/v1',
  model: 'LFM2.5-24B-A2B-UD-IQ3_XXS.gguf',
  apiKey: '',
  temperature: 0.6,
  maxTokens: 768,              // room for the reasoning the 24B-A2B template opens with, before the JSON beat
  toolMode: 'auto',            // 'auto' | 'native' | 'inline' | 'none'
  toolChoice: 'auto',
  promptProtocol: true,        // include the puppet cheat-sheet in the system prompt
  historyTurns: 6,
  historyFormat: 'auto',       // 'auto' (replay tool calls as produced) | 'spoken' (plain text only)
  startsInThink: false,        // the server strips the opening <think> tag (also learned from the first orphan </think>)
  timeoutMs: 120000,
  systemPrompt: 'You are Cornelius, a dry-witted handyman who lives on the user\'s desktop as a small 3D puppet. You talk out loud, briefly and casually.',
  extraBody: {},
});

const TOOL_REJECTION = /tool|function|jinja|template|not support|unsupported|unknown (field|parameter)/i;

export class ConversationEngine {
  /**
   * @param options {
   *   config      partial DEFAULT_LLM_CONFIG
   *   transport   { stream(request, { onText, signal }) -> Promise<{ ok, status, error? }> }
   *   director    PerformanceDirector
   *   getTelemetry () -> snapshot | null
   *   getStage    () -> { context: string } | null   non-null while Cornelius is out on the desktop:
   *               the model is then offered "act" and told what is on the stage
   *   getSet      () -> string | null   the "[set] ..." line for the studio's props and marks (studio/set-context.js), or null
   *   getMood     () -> string | null   "[mood] ..." line for the user message (renderer/neural-controller.js), or null
   *   telemetryOptions { titles: 'full' | 'app' | 'none' }
   *   chunking    sentence chunker options
   *   onEvent     (event) -> void
   * }
   */
  constructor({ config = {}, transport, director, getTelemetry = () => null, getStage = () => null, getMood = () => null, getSet = () => null, telemetryOptions = {}, chunking = undefined, onEvent = null }) {
    this.config = { ...DEFAULT_LLM_CONFIG, ...config };
    this.transport = transport; this.director = director; this.getTelemetry = getTelemetry; this.getStage = getStage; this.getMood = getMood; this.getSet = getSet;
    this.telemetryOptions = telemetryOptions; this.chunking = chunking; this.onEvent = onEvent;
    this.history = [];
    this.abort = null;
    this.busy = false;
    this.turn = 0;
    this.toolsRejected = false;                      // learned: this server refuses the tools parameter
    this.startsInThink = Boolean(this.config.startsInThink);   // learned from an orphan </think>
  }

  setConfig(config) {
    const endpoint = () => `${this.config.baseUrl}\n${this.config.model}`;
    const before = endpoint();
    this.config = { ...this.config, ...config };
    if (endpoint() !== before || 'startsInThink' in config) {
      // What was learned about one server/model says nothing about another.
      if (endpoint() !== before) this.toolsRejected = false;
      this.startsInThink = Boolean(this.config.startsInThink);
    }
  }

  #emit(type, detail = {}) { this.onEvent?.({ type, ...detail }); }

  #toolMode() {
    const mode = this.config.toolMode;
    if (mode === 'auto') return this.toolsRejected ? 'inline' : 'native';
    return mode;
  }

  /** The request that would be sent for a user message (exposed for tests and debugging). */
  buildRequest(userContent, mode = this.#toolMode()) {
    const { config } = this;
    const desktop = Boolean(this.getStage());
    const mood = Boolean(this.getMood());
    const set = Boolean(this.getSet());
    const system = [config.systemPrompt];
    if (config.promptProtocol && mode !== 'none') system.push(buildProtocolPrompt(mode === 'inline' ? 'inline' : 'native', { desktop, mood, set }));
    const messages = [{ role: 'system', content: system.filter(Boolean).join('\n\n') }, ...this.history, { role: 'user', content: userContent }];
    const body = { model: config.model, messages, stream: true, temperature: config.temperature, max_tokens: config.maxTokens, ...config.extraBody };
    if (mode === 'native') { body.tools = [buildToolDefinition({ desktop, set })]; body.tool_choice = config.toolChoice; }
    const headers = {};
    if (config.apiKey) headers.Authorization = `Bearer ${config.apiKey}`;
    return { url: `${String(config.baseUrl).replace(/\/+$/, '')}/chat/completions`, method: 'POST', headers, body, timeoutMs: config.timeoutMs };
  }

  /** Stop the current turn (stream, speech and motion). */
  cancel() {
    this.abort?.abort();
    this.abort = null;
    if (!this.busy) return;
    this.director.cancel();
    this.#emit('cancelled');
    this.busy = false;
  }

  /**
   * Run one turn.
   * @param input  { text } for something the user said, or { trigger } for a desktop event
   * @returns summary { ok, spokenText, beats, error?, ... }
   */
  async ask(input) {
    if (this.busy) {
      if (input.trigger) return { ok: false, skipped: true, error: 'busy' };     // never interrupt for an unprompted remark
      this.cancel();
    }
    const turn = this.turn += 1;
    this.busy = true;
    const abort = new AbortController();
    this.abort = abort;

    const context = formatDesktopContext(this.getTelemetry(), this.telemetryOptions);
    const stage = this.getStage()?.context || '';
    const mood = this.getMood() || '';
    const setLine = this.getSet() || '';
    const said = input.trigger ? describeTrigger(input.trigger, this.telemetryOptions) : String(input.text || '').trim();
    const userContent = [context, stage, setLine, mood, said].filter(Boolean).join('\n');
    this.#emit('turn-start', { turn, userContent, said: input.trigger ? null : said, trigger: input.trigger || null });

    let summary = null; let result = null; let mode = this.#toolMode();
    try {
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const request = this.buildRequest(userContent, mode);
        // Once the turn is cancelled nothing more may reach the director: it has
        // been reset and may already be performing the next turn.
        const live = (handler) => (...values) => { if (!abort.signal.aborted) handler(...values); };
        const assembler = new ResponseAssembler({
          onBeat: live((beat, meta) => { this.#emit('beat', { turn, beat, meta }); this.director.enqueue(beat, meta); }),
          onSpeechHint: live((text) => this.director.hint(text)),
          onReasoning: live((text) => this.#emit('reasoning', { turn, text })),
          onState: live((state) => this.#emit('state', { turn, state })),
          onWarning: live((message) => this.#emit('warning', { turn, message })),
          onRetract: live(() => { this.director.retract(); this.#emit('retract', { turn }); }),
        }, { chunking: this.chunking, startInThink: this.startsInThink });
        this.#emit('request', { turn, mode, url: request.url, messages: request.body.messages.length });
        const started = Date.now();
        let firstByte = null;
        result = await this.transport.stream(request, {
          signal: abort.signal,
          onText: (text) => { if (firstByte === null) { firstByte = Date.now() - started; this.#emit('first-byte', { turn, ms: firstByte }); } assembler.write(text); },
        });
        // A cancelled stream is dropped as it stands; flushing it would hand the
        // half-decoded last beat to the director after the user pressed Stop.
        if (abort.signal.aborted) return { ok: false, cancelled: true };
        summary = assembler.end();
        // A server that cannot do function calling: fall back to inline JSON once.
        const refused = !result.ok && mode === 'native' && this.config.toolMode === 'auto' && summary.beats === 0
          && (result.status === 400 || result.status === 422 || result.status === 500 || result.status === 501) && TOOL_REJECTION.test(result.error || '');
        if (refused && attempt === 0) {
          this.toolsRejected = true; mode = 'inline';
          this.#emit('warning', { turn, message: `The server rejected the tools parameter (${result.error}); switching to inline JSON.` });
          continue;
        }
        break;
      }

      if (!result.ok && summary.beats === 0) {
        const message = result.status ? `The language model server answered HTTP ${result.status}: ${result.error || 'no details'}` : `Could not reach the language model: ${result.error}`;
        this.#emit('error', { turn, message });
        await this.director.finish();
        return { ok: false, error: message };
      }
      if (summary.error && summary.beats === 0) {
        this.#emit('error', { turn, message: summary.error });
        await this.director.finish();
        return { ok: false, error: summary.error };
      }
      if (summary.orphanThinkClose) this.startsInThink = true;
      else if (summary.assumedThinkMiss && !this.config.startsInThink) this.startsInThink = false;   // learned wrongly: unlearn
      this.#emit('stream-end', { turn, beats: summary.beats, finishReason: summary.finishReason, reasoningChars: summary.reasoningChars });

      this.#remember(userContent, summary);
      await this.director.finish();
      if (abort.signal.aborted) return { ok: false, cancelled: true };
      this.#emit('turn-end', { turn, spokenText: summary.spokenText, beats: summary.beats });
      return { ok: true, spokenText: summary.spokenText, beats: summary.beats, usedNativeTools: summary.usedNativeTools, reasoningChars: summary.reasoningChars, finishReason: summary.finishReason, warnings: summary.warnings };
    } finally {
      if (this.turn === turn) { this.busy = false; this.abort = null; }
    }
  }

  #remember(userContent, summary) {
    const { config } = this;
    const entry = [{ role: 'user', content: userContent }];
    if (config.historyFormat === 'auto' && summary.usedNativeTools && summary.toolCalls.length) {
      const calls = summary.toolCalls.map((call, index) => ({ id: call.id || `call_${this.turn}_${index}`, type: 'function', function: { name: call.name || TOOL_NAME, arguments: call.arguments || '{}' } }));
      entry.push({ role: 'assistant', content: summary.visibleContent.trim() || null, tool_calls: calls });
      for (const call of calls) entry.push({ role: 'tool', tool_call_id: call.id, content: 'ok' });
    } else if (config.historyFormat === 'auto' && summary.visibleContent.trim()) {
      entry.push({ role: 'assistant', content: summary.visibleContent.trim() });
    } else {
      entry.push({ role: 'assistant', content: summary.spokenText || '...' });
    }
    this.history.push(...entry);
    // Keep the last N exchanges (an exchange starts at a user message).
    const starts = this.history.map((message, index) => (message.role === 'user' ? index : -1)).filter((index) => index >= 0);
    const keep = Math.max(0, config.historyTurns);
    if (starts.length > keep) this.history = keep === 0 ? [] : this.history.slice(starts[starts.length - keep]);
  }

  clearHistory() { this.history = []; }
}
