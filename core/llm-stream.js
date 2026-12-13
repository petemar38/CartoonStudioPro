// Decodes a streaming chat-completion response into uniform events.
//
// Transport framing handled: Server-Sent Events ("data: {...}", "[DONE]",
// comments, CRLF, events split across network chunks) and bare newline-
// delimited JSON. Payload dialects handled: OpenAI-compatible chat deltas
// (llama.cpp server, LM Studio, vLLM, Ollama /v1) including
// delta.reasoning_content / delta.reasoning and delta.tool_calls, and Ollama's
// native /api/chat lines (message.content / message.thinking / message.tool_calls).

export class SseDecoder {
  /** @param onData (payload: string) => void, called once per event payload */
  constructor(onData) {
    this.onData = onData;
    this.buffer = '';
    this.data = [];
  }

  write(text) {
    this.buffer += text;
    let newline;
    while ((newline = this.buffer.indexOf('\n')) >= 0) {
      let line = this.buffer.slice(0, newline);
      this.buffer = this.buffer.slice(newline + 1);
      if (line.endsWith('\r')) line = line.slice(0, -1);
      this.#line(line);
    }
  }

  end() {
    if (this.buffer.trim()) this.#line(this.buffer.replace(/\r$/, ''));
    this.buffer = '';
    this.#dispatch();
  }

  #line(line) {
    if (line === '') { this.#dispatch(); return; }
    if (line.startsWith(':')) return;                          // SSE comment / keep-alive
    if (line.startsWith('data:')) { this.data.push(line.slice(line[5] === ' ' ? 6 : 5)); return; }
    if (/^(event|id|retry):/.test(line)) return;
    const trimmed = line.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) {    // NDJSON line
      this.#dispatch();
      this.onData(trimmed);
    }
  }

  #dispatch() {
    if (!this.data.length) return;
    const payload = this.data.join('\n');
    this.data = [];
    this.onData(payload);
  }
}

const text = (value) => (typeof value === 'string' ? value : '');

/**
 * Normalise one event payload.
 * @returns { done, content, reasoning, toolCalls: [{ index, id, name, arguments }], finishReason, error, usage }
 */
export function parseStreamEvent(payload) {
  const event = { done: false, content: '', reasoning: '', toolCalls: [], finishReason: null, error: null, usage: null };
  const trimmed = String(payload).trim();
  if (!trimmed) return event;
  if (trimmed === '[DONE]') { event.done = true; return event; }
  let data;
  try { data = JSON.parse(trimmed); } catch { event.error = `Unreadable stream event: ${trimmed.slice(0, 120)}`; return event; }
  if (data === null || typeof data !== 'object') return event;
  if (data.error) {
    event.error = typeof data.error === 'string' ? data.error : (data.error.message || JSON.stringify(data.error));
    return event;
  }
  if (data.usage) event.usage = data.usage;

  const choice = Array.isArray(data.choices) ? data.choices[0] : null;
  if (choice) {
    const delta = choice.delta || choice.message || {};
    event.content = text(delta.content);
    event.reasoning = text(delta.reasoning_content) || text(delta.reasoning) || text(delta.thinking);
    if (Array.isArray(delta.tool_calls)) {
      delta.tool_calls.forEach((call, position) => {
        const fn = call.function || {};
        const args = fn.arguments;
        event.toolCalls.push({
          index: Number.isInteger(call.index) ? call.index : position,
          id: text(call.id) || null,
          name: text(fn.name) || text(call.name) || null,
          arguments: typeof args === 'string' ? args : (args && typeof args === 'object' ? JSON.stringify(args) : ''),
          complete: Boolean(args && typeof args === 'object'),
        });
      });
    }
    if (choice.finish_reason) event.finishReason = choice.finish_reason;
    return event;
  }

  // Ollama native /api/chat
  if (data.message && typeof data.message === 'object') {
    event.content = text(data.message.content);
    event.reasoning = text(data.message.thinking);
    if (Array.isArray(data.message.tool_calls)) {
      data.message.tool_calls.forEach((call, position) => {
        const fn = call.function || {};
        const args = fn.arguments;
        event.toolCalls.push({ index: position, id: null, name: text(fn.name) || null, arguments: typeof args === 'string' ? args : JSON.stringify(args ?? {}), complete: true, whole: true });
      });
    }
  } else if (typeof data.response === 'string') {
    event.content = data.response;                               // Ollama /api/generate
    event.reasoning = text(data.thinking);
  }
  if (data.done === true) { event.done = true; event.finishReason = data.done_reason || 'stop'; }
  return event;
}
