// Builds OpenAI-compatible streaming responses from a script. Used by the
// offline demo (in the renderer), by scripts/mock-servers.js and by the tests,
// so all three exercise the same parser with the same wire format.

/** Rough tokeniser: words with their leading space, punctuation kept separate enough to split tags. */
export function pseudoTokens(text, size = 4) {
  const tokens = [];
  const pattern = /\s*\S+/g;
  let match;
  while ((match = pattern.exec(text))) {
    const piece = match[0];
    for (let i = 0; i < piece.length; i += size) tokens.push(piece.slice(i, i + size));
  }
  const trailing = text.match(/\s+$/);
  if (trailing) tokens.push(trailing[0]);
  return tokens;
}

const frame = (object) => `data: ${JSON.stringify(object)}\n\n`;
const chunk = (id, model, delta, finish = null) => ({ id, object: 'chat.completion.chunk', created: 0, model, choices: [{ index: 0, delta, finish_reason: finish }] });

/**
 * Expand a scripted reply into SSE frames.
 * reply: {
 *   reasoning?: string                     private reasoning
 *   reasoningStyle?: 'field' | 'tags' | 'orphan'   reasoning_content field, <think> tags, or only "</think>"
 *   content?: string                       plain reply text (may contain inline payloads)
 *   beats?: object[]                       puppet beats
 *   beatStyle?: 'tool_calls' | 'tool_beats' | 'lfm' | 'hermes' | 'jsonl' | 'puppet'
 *                                          how beats are put on the wire
 * }
 * @returns string[] of SSE frames, one per "token"
 */
export function scriptToSseFrames(reply, { model = 'mock-lfm', id = 'chatcmpl-mock', tokenSize = 4 } = {}) {
  const frames = [frame(chunk(id, model, { role: 'assistant' }))];
  const content = (text) => { for (const token of pseudoTokens(text, tokenSize)) frames.push(frame(chunk(id, model, { content: token }))); };
  const style = reply.reasoningStyle || 'field';
  if (reply.reasoning) {
    if (style === 'field') for (const token of pseudoTokens(reply.reasoning, tokenSize)) frames.push(frame(chunk(id, model, { reasoning_content: token })));
    else if (style === 'tags') content(`<think>\n${reply.reasoning}\n</think>\n`);
    else content(`${reply.reasoning}\n</think>\n`);
  }
  if (reply.content) content(reply.content);
  const beats = reply.beats || [];
  const beatStyle = reply.beatStyle || 'tool_calls';
  if (beats.length) {
    if (beatStyle === 'tool_calls') {
      beats.forEach((beat, index) => {
        frames.push(frame(chunk(id, model, { tool_calls: [{ index, id: `call_${index}`, type: 'function', function: { name: 'perform', arguments: '' } }] })));
        for (const token of pseudoTokens(JSON.stringify(beat), tokenSize)) frames.push(frame(chunk(id, model, { tool_calls: [{ index, function: { arguments: token } }] })));
      });
    } else if (beatStyle === 'tool_beats') {
      frames.push(frame(chunk(id, model, { tool_calls: [{ index: 0, id: 'call_0', type: 'function', function: { name: 'perform', arguments: '' } }] })));
      for (const token of pseudoTokens(JSON.stringify({ beats }), tokenSize)) frames.push(frame(chunk(id, model, { tool_calls: [{ index: 0, function: { arguments: token } }] })));
    } else if (beatStyle === 'lfm') {
      const python = (value) => JSON.stringify(value).replace(/\btrue\b/g, 'True').replace(/\bfalse\b/g, 'False').replace(/\bnull\b/g, 'None');
      const calls = beats.map((beat) => `perform(${Object.entries(beat).map(([key, value]) => `${key}=${python(value)}`).join(', ')})`);
      content(`<|tool_call_start|>[${calls.join(', ')}]<|tool_call_end|>`);
    } else if (beatStyle === 'hermes') {
      for (const beat of beats) content(`<tool_call>\n${JSON.stringify({ name: 'perform', arguments: beat })}\n</tool_call>\n`);
    } else if (beatStyle === 'puppet') {
      for (const beat of beats) content(`<puppet>${JSON.stringify(beat)}</puppet>\n`);
    } else {
      for (const beat of beats) content(`${JSON.stringify(beat)}\n`);
    }
  }
  const native = beats.length && (beatStyle === 'tool_calls' || beatStyle === 'tool_beats');
  frames.push(frame(chunk(id, model, {}, native ? 'tool_calls' : 'stop')));
  frames.push('data: [DONE]\n\n');
  return frames;
}
