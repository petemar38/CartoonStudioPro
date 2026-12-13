// Streaming text machinery: tag scanning, <think> filtering, sentence
// chunking, SSE decoding and incremental JSON, each checked for independence
// from how the stream is cut into chunks.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TagScanner } from '../core/tag-scanner.js';
import { ThinkFilter } from '../core/think-filter.js';
import { SentenceChunker, chunkText, cleanForSpeech } from '../core/sentence-chunker.js';
import { SseDecoder, parseStreamEvent } from '../core/llm-stream.js';
import { JsonBeatStream } from '../core/json-stream.js';
import { ContentRouter } from '../core/content-router.js';
import { splitRandomly, everyCut } from './helpers/split.js';

function scan(pieces, tags) {
  const scanner = new TagScanner(tags);
  const tokens = [];
  for (const piece of pieces) tokens.push(...scanner.write(piece));
  tokens.push(...scanner.flush());
  // Merge adjacent text tokens so the comparison ignores chunking.
  return tokens.reduce((out, token) => {
    const last = out[out.length - 1];
    if (token.type === 'text' && last?.type === 'text') last.text += token.text; else out.push({ ...token });
    return out;
  }, []);
}

test('TagScanner finds tags split at every possible position', () => {
  const tags = ['<think>', '</think>', '<|tool_call_start|>'];
  const text = 'a < b <thin air> <THINK>x</think> y <|tool_call_start|>z <|tool_';
  const whole = scan([text], tags);
  assert.deepEqual(whole, [
    { type: 'text', text: 'a < b <thin air> ' }, { type: 'tag', tag: '<think>' }, { type: 'text', text: 'x' }, { type: 'tag', tag: '</think>' },
    { type: 'text', text: ' y ' }, { type: 'tag', tag: '<|tool_call_start|>' }, { type: 'text', text: 'z <|tool_' },
  ]);
  for (const cut of everyCut(text)) assert.deepEqual(scan(cut, tags), whole);
  for (let seed = 1; seed <= 100; seed += 1) assert.deepEqual(scan(splitRandomly(text, seed, 5), tags), whole);
});

function think(pieces, options, after = null) {
  const out = { visible: '', reasoning: '', orphan: 0 };
  const filter = new ThinkFilter({
    onVisible: (t) => { out.visible += t; }, onReasoning: (t) => { out.reasoning += t; }, onOrphanClose: () => { out.orphan += 1; },
    onAssumptionDropped: (t) => { out.dropped = t; },
  }, options);
  for (const piece of pieces) filter.write(piece);
  filter.end();
  after?.(filter, out);
  return out;
}

test('ThinkFilter separates reasoning from speech, however the stream is cut', () => {
  const text = "<think>I can't know that.\nShrug.</think>\nI don't know, man. <think>second thought</think>Bye.";
  const whole = think([text]);
  assert.deepEqual(whole, { visible: "\nI don't know, man. Bye.", reasoning: "I can't know that.\nShrug.second thought", orphan: 0 });
  for (const cut of everyCut(text)) assert.deepEqual(think(cut), whole);
  for (let seed = 1; seed <= 200; seed += 1) assert.deepEqual(think(splitRandomly(text, seed, 6)), whole);
});

test('ThinkFilter edge cases: unclosed block, orphan close, starting inside, other tag names', () => {
  assert.deepEqual(think(['<think>never closes. So nothing is spoken.']), { visible: '', reasoning: 'never closes. So nothing is spoken.', orphan: 0 });
  assert.deepEqual(think(['leaked reasoning</think>answer']), { visible: 'leaked reasoninganswer', reasoning: '', orphan: 1 });
  assert.deepEqual(think(['leaked reasoning</think>answer'], { startInside: true }), { visible: 'answer', reasoning: 'leaked reasoning', orphan: 0 });
  assert.deepEqual(think(['<thinking>a</thinking>b<reasoning>c</reasoning>d']), { visible: 'bd', reasoning: 'ac', orphan: 0 });
  assert.deepEqual(think(['2 < 3 and a<b>c']), { visible: '2 < 3 and a<b>c', reasoning: '', orphan: 0 });
});

test('ThinkFilter startInside is an assumption that the stream can overrule', () => {
  const inside = { startInside: true };
  // An explicit opening tag, or the closing tag, confirm it.
  assert.deepEqual(think(['<think>plan</think>answer'], inside), { visible: 'answer', reasoning: 'plan', orphan: 0 });
  assert.deepEqual(think(['\nplan one. plan two.\n</think>\nanswer'], inside), { visible: '\nanswer', reasoning: '\nplan one. plan two.\n', orphan: 0 });
  // A stream that opens with a payload is not thinking: visible from the first character, however it is cut.
  for (const text of ['{"say":"Hi."}', '  \n[{"say":"Hi."}]', '<|tool_call_start|>[perform(say="Hi.")]<|tool_call_end|>', '<tool_call>{"name":"perform"}</tool_call>', '<puppet>{"say":"Hi."}</puppet>']) {
    for (const cut of [[text], ...everyCut(text)]) {
      const out = think(cut, inside);
      assert.equal(out.visible.trimStart(), text.trimStart(), text);       // leading whitespace is not significant
      assert.equal(out.reasoning, '', text);
    }
  }
  // Prose with no closing tag stays reasoning until the consumer decides otherwise.
  let assuming = null;
  const prose = think(['Just an answer. No tags at all.'], inside, (filter) => { assuming = filter.assuming; filter.dropAssumption(); });
  assert.equal(assuming, true);
  assert.deepEqual(prose, { visible: '', reasoning: 'Just an answer. No tags at all.', orphan: 0, dropped: 'Just an answer. No tags at all.' });
  // Dropping the assumption before any text arrives makes the stream ordinary.
  const filter = new ThinkFilter({ onVisible: (t) => { prose.later = (prose.later || '') + t; } }, inside);
  filter.dropAssumption(); filter.write('Plain answer.'); filter.end();
  assert.equal(prose.later, 'Plain answer.'); assert.equal(filter.assuming, false);
  // Without startInside nothing is ever assumed.
  assert.equal(think(['x'], {}, (f) => assert.equal(f.assuming, false)).visible, 'x');
});

test('SentenceChunker: sensible cuts, exact offsets, chunking-independent', () => {
  const text = 'Hi. I am Cornelius! Dr. Who paid $3.14 for e.g. two apples... Really? Yes. Visit example.com now. "Quoted end." Next one\nNew line here';
  const chunks = chunkText(text);
  assert.deepEqual(chunks.map((chunk) => chunk.text), [
    'Hi. I am Cornelius!', 'Dr. Who paid $3.14 for e.g. two apples...', 'Really? Yes. Visit example.com now.', '"Quoted end." Next one', 'New line here',
  ]);
  for (const chunk of chunks) assert.equal(text.slice(chunk.start, chunk.end), chunk.text, 'offsets index the original text');
  const reference = JSON.stringify(chunks);
  const run = (pieces) => { const out = []; const chunker = new SentenceChunker((t, info) => out.push({ text: t, ...info })); for (const piece of pieces) chunker.write(piece); chunker.end(); return JSON.stringify(out); };
  for (const cut of everyCut(text)) assert.equal(run(cut), reference);
  for (let seed = 1; seed <= 200; seed += 1) assert.equal(run(splitRandomly(text, seed)), reference);
});

test('SentenceChunker emits the first sentence before the second one is complete', () => {
  const emitted = [];
  const chunker = new SentenceChunker((text) => emitted.push(text));
  chunker.write('I do not know, man.');
  assert.deepEqual(emitted, [], 'waits for the character after the full stop');
  chunker.write(' Let me');
  assert.deepEqual(emitted, ['I do not know, man.'], 'sentence 1 is out while sentence 2 is still arriving');
  chunker.write(' think.');
  chunker.end();
  assert.deepEqual(emitted, ['I do not know, man.', 'Let me think.']);
});

test('SentenceChunker breaks run-on text at clause boundaries, and cleans markup for speech', () => {
  const long = `${'word '.repeat(30)}and so on, clause after clause, ${'more '.repeat(40)}until it finally ends`;
  const chunks = chunkText(long);
  assert.ok(chunks.length >= 2);
  for (const chunk of chunks) assert.ok(chunk.text.length <= 320, `chunk of ${chunk.text.length} chars`);
  assert.equal(chunks.map((chunk) => chunk.text).join(' ').replace(/\s+/g, ' '), long.replace(/\s+/g, ' '));
  assert.equal(cleanForSpeech('**Bold** and _it_ `code` [link](http://x) \u{1F600} <|im_end|>'), 'Bold and it code link');
  assert.deepEqual(chunkText('...').length, 0, 'punctuation alone is never spoken');
});

test('SseDecoder: frames, CRLF, comments, multi-line data, NDJSON, arbitrary chunking', () => {
  const wire = [
    ': keep-alive\r\n\r\n',
    'event: message\r\ndata: {"a":1}\r\n\r\n',
    'data:{"b":2}\n\n',
    'data: {"c":\ndata: 3}\n\n',
    '{"ndjson":true}\n',
    'data: [DONE]\n\n',
    'data: {"last":"no trailing blank line"}',
  ].join('');
  const run = (pieces) => { const out = []; const decoder = new SseDecoder((payload) => out.push(payload)); for (const piece of pieces) decoder.write(piece); decoder.end(); return out; };
  const whole = run([wire]);
  assert.deepEqual(whole, ['{"a":1}', '{"b":2}', '{"c":\n3}', '{"ndjson":true}', '[DONE]', '{"last":"no trailing blank line"}']);
  for (const cut of everyCut(wire)) assert.deepEqual(run(cut), whole);
  for (let seed = 1; seed <= 100; seed += 1) assert.deepEqual(run(splitRandomly(wire, seed, 7)), whole);
});

test('parseStreamEvent normalises OpenAI-style and Ollama-style chunks', () => {
  assert.deepEqual(parseStreamEvent('[DONE]').done, true);
  const openai = parseStreamEvent(JSON.stringify({ choices: [{ delta: { content: 'Hi', reasoning_content: 'hmm', tool_calls: [{ index: 1, id: 'c1', function: { name: 'perform', arguments: '{"sa' } }] }, finish_reason: null }] }));
  assert.equal(openai.content, 'Hi'); assert.equal(openai.reasoning, 'hmm');
  assert.deepEqual(openai.toolCalls, [{ index: 1, id: 'c1', name: 'perform', arguments: '{"sa', complete: false }]);
  assert.equal(parseStreamEvent(JSON.stringify({ choices: [{ delta: { reasoning: 'alt field' } }] })).reasoning, 'alt field');
  assert.equal(parseStreamEvent(JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })).finishReason, 'tool_calls');
  const ollama = parseStreamEvent(JSON.stringify({ message: { content: 'Yo', thinking: 'plan', tool_calls: [{ function: { name: 'perform', arguments: { say: 'x' } } }] }, done: true }));
  assert.equal(ollama.content, 'Yo'); assert.equal(ollama.reasoning, 'plan'); assert.equal(ollama.done, true);
  assert.deepEqual(JSON.parse(ollama.toolCalls[0].arguments), { say: 'x' });
  assert.match(parseStreamEvent(JSON.stringify({ error: { message: 'model not loaded' } })).error, /model not loaded/);
  assert.match(parseStreamEvent('{not json').error, /Unreadable/);
  assert.deepEqual(parseStreamEvent(''), { done: false, content: '', reasoning: '', toolCalls: [], finishReason: null, error: null, usage: null });
});

function beats(pieces) {
  const log = []; const say = {};
  const stream = new JsonBeatStream({
    onBeat: (raw, info) => log.push(['beat', info.beat, raw]),
    onSayText: (text, info) => { say[info.beat] = (say[info.beat] || '') + text; },
    onRootEnd: () => log.push(['root']),
    onError: (message) => log.push(['error', message.slice(0, 30)]),
  });
  for (const piece of pieces) stream.write(piece);
  stream.end();
  return { log, say };
}

const JSON_CASES = {
  single: '{"say":"I don\'t know, \\"man\\".\\nNew \\u00e9","motions":[{"part":"shoulders","raise":25,"on":"know"}]}',
  beats: '{"beats":[{"say":"One."},{"say":"Two.","motions":[{"part":"head","nod":10}]},{"motions":[{"part":"all"}]}]}',
  array: '[{"say":"A"},{"say":"B"}]',
  wrapper: '{"name":"perform","arguments":{"say":"Wrapped","face":"happy"}}',
  wrapperBeats: '{"name":"perform","arguments":{"beats":[{"say":"W1"},{"say":"W2"}]}}',
  pythonic: '[perform(say="I don\'t know", motions=[{"part": "shoulders", "raise": 25}]), perform(say=\'Second\')]',
  pythonicBare: 'perform(say="bare call", face="curious")',
  jsonLines: '{"say":"line one"}\n{"say":"line two"}\n',
  truncated: '{"beats":[{"say":"done"},{"say":"cut off he',
  broken: '{"say": "ok"} {"say": } {"say":"after"}',
  braceInString: '{"say":"a } and a ] and a \\\\ and a { inside","motions":[]}',
};

test('JsonBeatStream: every payload shape, split anywhere, yields the same beats', () => {
  const expected = {
    single: ['I don\'t know, "man".\nNew é'], beats: ['One.', 'Two.', undefined], array: ['A', 'B'], wrapper: ['Wrapped'], wrapperBeats: ['W1', 'W2'],
    pythonic: ["I don't know", 'Second'], pythonicBare: ['bare call'], jsonLines: ['line one', 'line two'], truncated: ['done', 'cut off he'], broken: ['ok', 'after'],
    braceInString: ['a } and a ] and a \\ and a { inside'],
  };
  for (const [name, text] of Object.entries(JSON_CASES)) {
    const whole = beats([text]);
    const says = whole.log.filter((entry) => entry[0] === 'beat').map((entry) => (entry[2].arguments || entry[2]).say);
    assert.deepEqual(says, expected[name], name);
    for (const cut of everyCut(text)) assert.deepEqual(beats(cut), whole, `${name} cut`);
    for (let seed = 1; seed <= 60; seed += 1) assert.deepEqual(beats(splitRandomly(text, seed, 6)), whole, `${name} seed ${seed}`);
    // The streamed "say" text equals the parsed value.
    for (const [index, value] of Object.entries(whole.say)) assert.equal(value, says[index], `${name} say stream`);
  }
});

test('JsonBeatStream hands over beat 1 long before the document ends, and its speech even earlier', () => {
  const text = JSON_CASES.beats;
  const events = [];
  const stream = new JsonBeatStream({ onBeat: (raw) => events.push({ at: stream.pos, beat: raw.say || '(motions)' }), onSayText: (chunk) => events.push({ at: stream.pos, say: chunk }) });
  for (const character of text) stream.write(character);
  const firstSay = events.find((event) => event.say);
  const firstBeat = events.find((event) => event.beat);
  assert.ok(firstSay.at < firstBeat.at, 'speech text is available before the beat closes');
  assert.ok(firstBeat.at < text.length * 0.3, `first beat after ${firstBeat.at} of ${text.length} characters`);
});

function route(pieces) {
  const log = [];
  const router = new ContentRouter({ onProse: (text) => { const last = log[log.length - 1]; if (last?.[0] === 'prose') last[1] += text; else log.push(['prose', text]); }, onBeat: (raw) => log.push(['beat', (raw.arguments || raw).say ?? null]), onError: (m) => log.push(['error', m.slice(0, 20)]) });
  for (const piece of pieces) router.write(piece);
  router.end();
  return log.map(([kind, value]) => [kind, typeof value === 'string' ? value.replace(/\s+/g, ' ').trim() : value]).filter(([kind, value]) => kind !== 'prose' || value);
}

test('ContentRouter tells speech from payloads in mixed replies', () => {
  const cases = [
    ['Sure thing. <puppet>{"say":"A"}</puppet> And then some.', [['prose', 'Sure thing.'], ['beat', 'A'], ['prose', 'And then some.']]],
    ['<|tool_call_start|>[perform(say="L")]<|tool_call_end|>', [['beat', 'L']]],
    ['<tool_call>\n{"name":"perform","arguments":{"say":"H"}}\n</tool_call>\n', [['beat', 'H']]],
    ['{"say":"one"}\n{"say":"two"}', [['beat', 'one'], ['beat', 'two']]],
    ['```json\n{"say":"fenced"}\n```\nAfter the fence.', [['beat', 'fenced'], ['prose', 'After the fence.']]],
    ['Here it is:\n{"say":"inline"}', [['prose', 'Here it is:'], ['beat', 'inline']]],
    ['[laughs] That is funny.<|im_end|>', [['prose', 'That is funny.']]],
    ['A set {x} is not a payload mid-sentence.', [['prose', 'A set {x} is not a payload mid-sentence.']]],
  ];
  for (const [text, expected] of cases) {
    assert.deepEqual(route([text]), expected, text);
    for (const cut of everyCut(text)) assert.deepEqual(route(cut), expected, `${text} cut at ${cut[0].length}`);
  }
});
