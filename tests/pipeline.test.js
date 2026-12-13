// From model stream to performed beats: assembler, word timing, performer and
// director. No network; speech synthesis and playback are scripted.
import test from 'node:test';
import assert from 'node:assert/strict';
import { ResponseAssembler } from '../core/response-assembler.js';
import { scriptToSseFrames } from '../core/mock-llm.js';
import { estimateWordTimings, tokenizeWords, findAnchor, voicedSpans } from '../core/word-timing.js';
import { BeatPerformer, motionSpan } from '../core/performer.js';
import { PerformanceDirector } from '../core/director.js';
import { normalizeBeat } from '../core/protocol.js';
import { createProceduralSpeech, createProceduralCues, normalizeMouthCues } from '../renderer/visemes.js';
import { DEMO_SCENES } from '../core/demo-script.js';
import { splitRandomly } from './helpers/split.js';

const BEATS = [
  { say: "I don't know, man.", face: 'skeptical', motions: [{ part: 'shoulders', raise: 25, on: 'know' }, { part: 'head', tilt: 12, on: 'know' }] },
  { say: 'Let me think about it. Maybe later!', motions: [{ part: 'hand_r', reach: 'chin', hold: 'beat' }] },
];

function assemble(reply, { pieces = null, options = undefined } = {}) {
  const log = [];
  const assembler = new ResponseAssembler({
    onBeat: (beat, meta) => log.push({ type: 'beat', id: meta.id, source: meta.source, say: beat.say, motions: beat.motions.length, face: beat.face }),
    onSpeechHint: (text) => log.push({ type: 'hint', text }),
    onReasoning: (text) => { const last = log[log.length - 1]; if (last?.type === 'reasoning') last.text += text; else log.push({ type: 'reasoning', text }); },
    onState: (state) => log.push({ type: 'state', state }),
    onRetract: () => log.push({ type: 'retract' }),
    onWarning: (message) => log.push({ type: 'warning', message }),
  }, options);
  const wire = scriptToSseFrames(reply).join('');
  for (const piece of pieces ? pieces(wire) : [wire]) assembler.write(piece);
  return { log, summary: assembler.end() };
}

const FORMATS = {
  'native tool_calls + reasoning_content': { reasoning: 'Cannot know this. Shrug.', beats: BEATS, beatStyle: 'tool_calls' },
  'one tool call with beats[]': { beats: BEATS, beatStyle: 'tool_beats' },
  'LFM-style inline call + <think>': { reasoning: 'Think first.', reasoningStyle: 'tags', beats: BEATS, beatStyle: 'lfm' },
  'Hermes-style <tool_call>': { beats: BEATS, beatStyle: 'hermes' },
  'JSON lines in content': { beats: BEATS, beatStyle: 'jsonl' },
  '<puppet> tags': { beats: BEATS, beatStyle: 'puppet' },
};

for (const [name, reply] of Object.entries(FORMATS)) {
  test(`assembler: ${name}`, () => {
    const { log, summary } = assemble(reply);
    const emitted = log.filter((entry) => entry.type === 'beat');
    assert.deepEqual(emitted.map((beat) => beat.say), BEATS.map((beat) => beat.say));
    assert.deepEqual(emitted.map((beat) => beat.motions), [3, 1], 'shoulders expand to two channels + head; one reach');
    assert.equal(emitted[0].face, 'skeptical');
    assert.equal(summary.beats, 2);
    assert.equal(summary.spokenText, "I don't know, man. Let me think about it. Maybe later!");
    assert.equal(log.filter((entry) => entry.type === 'warning').length, 0);
    // Reasoning is reported but never becomes speech.
    const reasoning = log.filter((entry) => entry.type === 'reasoning').map((entry) => entry.text).join('');
    if (reply.reasoning) { assert.ok(reasoning.includes(reply.reasoning)); assert.ok(!summary.spokenText.includes('Shrug') && !summary.spokenText.includes('Think first')); }
    // Speech hints arrive before the beat they belong to (audio can be prefetched).
    const firstHint = log.findIndex((entry) => entry.type === 'hint'); const firstBeat = log.findIndex((entry) => entry.type === 'beat');
    assert.ok(firstHint >= 0 && firstHint < firstBeat, 'the first sentence is announced before its beat is complete');
    // Same result for any chunking of the byte stream.
    const reference = JSON.stringify(log);
    for (let seed = 1; seed <= 60; seed += 1) assert.equal(JSON.stringify(assemble(reply, { pieces: (wire) => splitRandomly(wire, seed, 23) }).log), reference, `seed ${seed}`);
  });
}

test('assembler: beat 1 is emitted while the model is still decoding beat 2', () => {
  const frames = scriptToSseFrames({ beats: BEATS, beatStyle: 'tool_calls' });
  const emittedAt = [];
  const assembler = new ResponseAssembler({ onBeat: (beat) => emittedAt.push({ frame: index, say: beat.say }) });
  let index = 0;
  for (; index < frames.length; index += 1) assembler.write(frames[index]);
  assembler.end();
  assert.equal(emittedAt.length, 2);
  assert.ok(emittedAt[0].frame < frames.length * 0.55, `beat 1 at frame ${emittedAt[0].frame} of ${frames.length}`);
  assert.ok(emittedAt[1].frame - emittedAt[0].frame > 10, 'many tokens of beat 2 were still to come');
});

test('assembler: plain prose is sentence-chunked; reasoning in <think> or reasoning_content is dropped', () => {
  const tags = assemble({ reasoning: 'plan the answer', reasoningStyle: 'tags', content: 'Hello there! I am Cornelius. Nice to meet you.' });
  assert.deepEqual(tags.log.filter((e) => e.type === 'beat').map((e) => [e.source, e.say]), [['prose', 'Hello there!'], ['prose', 'I am Cornelius. Nice to meet you.']]);
  assert.equal(tags.summary.sawThinkTags, true);
  assert.deepEqual(tags.log.filter((e) => e.type === 'state').map((e) => e.state), ['thinking', 'answering']);
  const field = assemble({ reasoning: 'plan the answer', reasoningStyle: 'field', content: 'Short answer.' });
  assert.equal(field.summary.spokenText, 'Short answer.');
  assert.ok(field.summary.reasoningChars > 10);
});

test('assembler: an orphan </think> retracts what was wrongly taken for speech; startInThink avoids it', () => {
  const reply = { reasoning: 'Hidden plan that leaked. It has sentences.', reasoningStyle: 'orphan', content: 'Real answer here.' };
  const naive = assemble(reply);
  const types = naive.log.map((entry) => entry.type);
  assert.ok(types.indexOf('retract') > types.indexOf('beat'), 'beats were emitted, then retracted');
  assert.equal(naive.summary.orphanThinkClose, true);
  assert.equal(naive.summary.spokenText, 'Real answer here.');
  assert.equal(naive.summary.beats, 1);
  const informed = assemble(reply, { options: { startInThink: true } });
  assert.deepEqual(informed.log.filter((e) => e.type === 'beat').map((e) => e.say), ['Real answer here.']);
  assert.equal(informed.log.filter((e) => e.type === 'retract').length, 0);
});

test('assembler: a wrong "starts inside <think>" assumption never silences the reply', () => {
  const says = (run) => run.log.filter((e) => e.type === 'beat').map((e) => e.say);
  const inside = { options: { startInThink: true } };
  // Reasoning comes in its own field: the content is the answer, spoken as it streams.
  const field = assemble({ reasoning: 'Plan it.', reasoningStyle: 'field', content: 'First sentence here. Second sentence here.' }, inside);
  assert.deepEqual(says(field), ['First sentence here.', 'Second sentence here.']);
  assert.equal(field.summary.assumedThinkMiss, false);
  assert.equal(field.summary.reasoningChars, 'Plan it.'.length);
  // Inline payloads with no thinking at all, in every inline wire format.
  for (const beatStyle of ['jsonl', 'lfm', 'hermes', 'puppet']) {
    const run = assemble({ beats: BEATS, beatStyle }, inside);
    assert.deepEqual(says(run), BEATS.map((beat) => beat.say), beatStyle);
    assert.equal(run.summary.assumedThinkMiss, false, beatStyle);
    assert.equal(run.summary.reasoningChars, 0, beatStyle);
  }
  // Native tool calls are not content and are unaffected.
  assert.deepEqual(says(assemble({ beats: BEATS, beatStyle: 'tool_calls' }, inside)), BEATS.map((beat) => beat.say));
  // Plain prose and no closing tag: the model did not think. Spoken once the stream ends, and flagged.
  const prose = assemble({ content: 'No thinking today. Just this.' }, inside);
  assert.deepEqual(says(prose), ['No thinking today.', 'Just this.']);
  assert.equal(prose.summary.assumedThinkMiss, true);
  assert.equal(prose.summary.reasoningChars, 0);
  assert.equal(prose.summary.spokenText, 'No thinking today. Just this.');
  // ...unless the reply was cut off by the token limit: then it was unfinished reasoning.
  const cut = new ResponseAssembler({}, { startInThink: true });
  cut.writeEvent({ content: 'Let me think about what to', reasoning: '', toolCalls: [], finishReason: 'length', error: null, usage: null });
  const summary = cut.end();
  assert.equal(summary.beats, 0); assert.equal(summary.assumedThinkMiss, false);
  assert.ok(summary.warnings.some((warning) => /token limit/.test(warning)));
});

test('assembler: malformed and foreign payloads are reported, not spoken', () => {
  const foreign = assemble({ content: '{"weather":"sunny","temp":21}\nAnyway, hello.' });
  assert.deepEqual(foreign.log.filter((e) => e.type === 'beat').map((e) => e.say), ['Anyway, hello.']);
  assert.ok(foreign.log.some((e) => e.type === 'warning' && /not a puppet payload/.test(e.message)));
  const assembler = new ResponseAssembler({});
  assembler.writeEvent({ content: '', reasoning: '', toolCalls: [{ index: 0, id: 'x', name: 'get_weather', arguments: '{"city":"Oslo"}' }], finishReason: null, error: null, usage: null });
  const summary = assembler.end();
  assert.equal(summary.beats, 0);
  assert.ok(summary.warnings.some((w) => /unknown tool "get_weather"/.test(w)));
  const truncated = new ResponseAssembler({});
  truncated.writeEvent({ content: '', reasoning: '', toolCalls: [{ index: 0, id: 'x', name: 'perform', arguments: '{"say":"Cut off mid sen' }], finishReason: 'length', error: null, usage: null });
  assert.equal(truncated.end().spokenText, 'Cut off mid sen', 'a reply cut off by max_tokens still speaks what it has');
});

test('assembler handles every demo scene in its own wire format', () => {
  for (const scene of DEMO_SCENES) {
    const { log, summary } = assemble(scene.reply);
    assert.equal(log.filter((e) => e.type === 'warning').length, 0, scene.id);
    assert.equal(summary.beats, scene.reply.beats.length, scene.id);
  }
});

test('word timing: exact when the speech source provides words, estimated from mouth cues otherwise', () => {
  const text = "I don't know, man. Really no idea!";
  const speech = createProceduralSpeech(text, 1);
  assert.deepEqual(createProceduralCues(text, 1), speech.cues, 'the legacy cue generator is unchanged');
  const exact = estimateWordTimings(text, speech.cues, speech.duration, speech.words);
  assert.ok(exact.every((word) => word.exact));
  assert.deepEqual(exact.map((word) => word.text), ['I', "don't", 'know', 'man', 'Really', 'no', 'idea']);
  // Without words: estimate from a Rhubarb-like track (silence only at punctuation).
  const rhubarb = [];
  for (const cue of speech.cues) {
    const last = rhubarb[rhubarb.length - 1];
    if (cue.value === 'X' && cue.end - cue.start < 0.1 && last && cue !== speech.cues[speech.cues.length - 1]) { last.end = cue.end; continue; }
    if (last && last.value !== 'X' && cue.value !== 'X') { last.end = cue.end; continue; }
    rhubarb.push({ ...cue, value: cue.value === 'X' ? 'X' : 'C' });
  }
  assert.equal(voicedSpans(rhubarb, speech.duration).length, 3, 'three phrases');
  const estimated = estimateWordTimings(text, rhubarb, speech.duration, null);
  assert.ok(estimated.every((word) => !word.exact));
  estimated.forEach((word, i) => assert.ok(Math.abs(word.time - exact[i].time) < 0.1, `${word.text}: estimated ${word.time.toFixed(2)} vs ${exact[i].time.toFixed(2)}`));
  // Server words that do not line up with the text are ignored rather than trusted.
  const mismatched = estimateWordTimings(text, rhubarb, speech.duration, [{ word: 'other', start: 0, end: 1 }]);
  assert.ok(mismatched.every((word) => !word.exact));
  // No cues at all still yields monotonic times inside the clip.
  const blind = estimateWordTimings(text, [], 3, null);
  for (let i = 1; i < blind.length; i += 1) assert.ok(blind[i].time >= blind[i - 1].time && blind[i].time <= 3);
});

test('word anchors: occurrences, phrases, punctuation and case', () => {
  const words = tokenizeWords("No. No way, I don't KNOW... know?");
  assert.deepEqual(words.map((word) => word.norm), ['no', 'no', 'way', 'i', 'dont', 'know', 'know']);
  assert.equal(findAnchor(words, 'no'), 0); assert.equal(findAnchor(words, 'No', 2), 1); assert.equal(findAnchor(words, 'know', 2), 6);
  assert.equal(findAnchor(words, "don't know"), 4); assert.equal(findAnchor(words, 'DONT'), 4); assert.equal(findAnchor(words, 'kno'), 5, 'prefix fallback');
  assert.equal(findAnchor(words, 'banana'), -1); assert.equal(findAnchor(words, 'no', 3), -1);
});

function fakePuppet() {
  const calls = [];
  return {
    calls,
    scheduleMove: (move) => calls.push({ type: 'move', ...move }),
    scheduleReach: (reach) => calls.push({ type: 'reach', ...reach }),
    releaseOwners: (match, time) => calls.push({ type: 'releaseOwners', match, time }),
    releaseAll: (time) => calls.push({ type: 'releaseAll', time }),
    releasePart: (scope, time) => calls.push({ type: 'releasePart', scope, time }),
    autoDuration: () => 0.4,
  };
}

test('performer: timed motions start with the beat, word motions land on their word', () => {
  const puppet = fakePuppet(); const faces = []; const warnings = [];
  const performer = new BeatPerformer({ puppet, face: { setExpression: (name) => faces.push(name), blink: () => faces.push('blink') }, onWarning: (message) => warnings.push(message) });
  const beat = normalizeBeat({ say: "I don't know, man. Really no idea.", face: 'skeptical', motions: [
    { part: 'head', turn: 20, at: 0.25 },
    { part: 'shoulders', raise: 25, on: 'know', dur: 0.3 },
    { part: 'hand_r', reach: 'chin', on: 'idea', hold: 'beat' },
    { part: 'head', nod: 10, on: 'banana' },
    { part: 'face', expression: 'happy', at: 1 },
    { part: 'eyes', blink: true, at: 0.5 },
    { part: 'all', at: 2.5 },
  ] });
  performer.begin(beat, 7, 100);
  assert.deepEqual(faces, ['skeptical']);
  assert.match(warnings[0], /"banana" is not in the spoken text/);
  const immediate = puppet.calls.filter((call) => call.type === 'move');
  assert.deepEqual(immediate.map((call) => [call.channel, call.start]), [[13, 100.25], [14, 100]], 'time-anchored move at +0.25 s; the unmatched word falls back to the beat start');
  // Sentence 1 starts playing at t = 100.2; "know" is spoken 0.74 .. 1.04 s into it.
  performer.speech(7, { start: 0, end: 18 }, [{ time: 0.12, endTime: 0.22 }, { time: 0.3, endTime: 0.66 }, { time: 0.74, endTime: 1.04 }, { time: 1.25, endTime: 1.49 }], 100.2);
  const shrug = puppet.calls.filter((call) => call.type === 'move' && ['b7:timed:1', 'b7:timed:2'].includes(call.owner));
  assert.equal(shrug.length, 2, 'both shoulders');
  assert.equal(shrug[0].start, shrug[1].start);
  const landing = 100.2 + 0.74 + 0.3 * (1.04 - 0.74);
  assert.ok(Math.abs(shrug[0].start - (landing - 0.3)) < 1e-9, 'starts one travel time before the stressed part of "know"');
  assert.equal(puppet.calls.filter((call) => call.type === 'reach').length, 0, '"idea" is in the second sentence: not scheduled yet');
  // Sentence 2 starts at t = 102; "idea" is its 3rd word.
  performer.speech(7, { start: 19, end: 34 }, [{ time: 0.1, endTime: 0.5 }, { time: 0.6, endTime: 0.8 }, { time: 0.9, endTime: 1.3 }], 102);
  const reach = puppet.calls.find((call) => call.type === 'reach');
  assert.equal(reach.side, 'r'); assert.deepEqual(reach.target, { landmark: 'chin' }); assert.equal(reach.owner, 'b7:beat:3');
  assert.ok(Math.abs(reach.start + reach.dur - (102 + 0.9 + 0.3 * 0.4)) < 1e-9, 'the hand arrives as "idea" is spoken');
  // Deferred cues fire from update().
  performer.update(100.4); assert.deepEqual(faces, ['skeptical']);
  performer.update(100.6); assert.deepEqual(faces, ['skeptical', 'blink']);
  performer.update(101.1); assert.deepEqual(faces, ['skeptical', 'blink', 'happy']);
  performer.update(102.6); assert.ok(puppet.calls.some((call) => call.type === 'releaseAll' && call.time === 102.6));
  // End of beat releases only what was held "for the beat".
  performer.end(7, 104);
  const release = puppet.calls.find((call) => call.type === 'releaseOwners');
  assert.equal(release.time, 104);
  assert.ok(release.match('b7:beat:3') && !release.match('b7:keep:3') && !release.match('b7:timed:1') && !release.match('b8:beat:0'));
});

test('motionSpan estimates how long a silent beat needs', () => {
  assert.ok(Math.abs(motionSpan(normalizeBeat({ motions: [{ part: 'head', turn: 20, at: 1, dur: 0.5, hold: 0.5, back: 0.5 }] })) - 2.5) < 1e-9);
  assert.equal(motionSpan(normalizeBeat({ say: 'x' })), 0);
});

function stage({ ttsDelay = 30, ttsFail = () => false, clockScale = 1 } = {}) {
  const t0 = performance.now();
  const clock = () => ((performance.now() - t0) / 1000) * clockScale;
  const events = []; const puppet = fakePuppet(); const requested = [];
  let active = 0; let maxActive = 0;
  const performer = new BeatPerformer({ puppet, face: { setExpression: () => {}, blink: () => {} } });
  const tts = {
    async synthesize(text, { signal }) {
      requested.push({ text, at: clock() });
      active += 1; maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, ttsDelay));
      active -= 1;
      if (signal.aborted) throw new Error('aborted');
      if (ttsFail(text)) throw new Error('Kokoro is not loaded');
      const speech = createProceduralSpeech(text, 8);                 // 8x speed keeps the test fast
      return { audioUrl: `mock://${requested.length}`, duration: speech.duration, mouthCues: speech.cues, words: speech.words };
    },
  };
  const played = [];
  const player = {
    stopped: 0,
    async play(clip, { onStart }) {
      played.push({ text: clip.text, at: clock(), audio: clip.audioUrl, silent: clip.silent });
      onStart();
      await new Promise((resolve) => { player.finish = resolve; setTimeout(resolve, clip.duration * 1000); });
      return { completed: true };
    },
    stop() { player.stopped += 1; player.finish?.(); },
  };
  const director = new PerformanceDirector({ tts, fallback: (text) => { const s = createProceduralSpeech(text, 8); return { duration: s.duration, mouthCues: s.cues, words: s.words }; }, player, performer, clock, onEvent: (event) => events.push(event) });
  return { director, events, puppet, requested, played, player, clock, maxActive: () => maxActive };
}

test('director: sentence-chunked speech, synthesis runs ahead of playback, one request at a time', async () => {
  const s = stage();
  s.director.enqueue(normalizeBeat({ say: 'First sentence here. Second sentence follows. Third one ends it.', motions: [{ part: 'head', turn: 20, on: 'Second' }] }));
  s.director.enqueue(normalizeBeat({ say: 'Another beat.' }));
  await s.director.finish();
  assert.deepEqual(s.played.map((clip) => clip.text), ['First sentence here.', 'Second sentence follows.', 'Third one ends it.', 'Another beat.']);
  assert.equal(s.maxActive(), 1, 'synthesis requests are serialised (the speech server shares the CPU with the LLM)');
  const event = (type, index = 0) => s.events.filter((e) => e.type === type)[index];
  // Audio for sentence 2 was requested before sentence 1 finished playing.
  const secondRequested = s.requested.find((r) => r.text === 'Second sentence follows.').at;
  const firstEnded = event('chunk-end', 0).time;
  assert.ok(secondRequested < firstEnded, `sentence 2 requested at ${secondRequested.toFixed(3)}, sentence 1 ended at ${firstEnded.toFixed(3)}`);
  assert.deepEqual(s.events.filter((e) => e.type === 'beat-start' || e.type === 'beat-end').map((e) => `${e.type}:${e.id}`), ['beat-start:0', 'beat-end:0', 'beat-start:1', 'beat-end:1']);
  assert.equal(s.events[s.events.length - 1].type, 'drained');
  // The word-synced head turn was scheduled when sentence 2 started, not at beat start.
  const turn = s.puppet.calls.find((call) => call.type === 'move');
  assert.ok(turn.start >= event('chunk-start', 1).time - 0.005 && turn.start > event('chunk-end', 0).time - 0.005, 'scheduled against sentence 2, not sentence 1');
});

test('director: hints prefetch audio; the beat then reuses it', async () => {
  const s = stage({ ttsDelay: 40 });
  s.director.hint('Prefetched sentence.');
  await new Promise((resolve) => setTimeout(resolve, 60));
  s.director.enqueue(normalizeBeat({ say: 'Prefetched sentence.' }));
  await s.director.finish();
  assert.equal(s.requested.length, 1, 'no second synthesis request');
  const waited = s.events.find((e) => e.type === 'waiting');
  assert.equal(waited, undefined, 'audio was ready when the beat arrived');
});

test('director: a motion-only beat rides along with the next spoken beat; alone it is performed silently', async () => {
  const s = stage();
  s.director.enqueue(normalizeBeat({ motions: [{ part: 'head', nod: 10, on: 'hello' }] }));
  s.director.enqueue(normalizeBeat({ say: 'Well hello there.' }));
  await s.director.finish();
  assert.equal(s.events.filter((e) => e.type === 'beat-start').length, 1, 'merged into one beat');
  assert.equal(s.puppet.calls.filter((call) => call.type === 'move').length, 1);
  const alone = stage();
  alone.director.enqueue(normalizeBeat({ motions: [{ part: 'head', nod: 10, at: 0, dur: 0.05, hold: 0, back: 0.05 }] }));
  await alone.director.finish();
  assert.equal(alone.played.length, 0);
  assert.equal(alone.events.filter((e) => e.type === 'beat-start')[0].silent, true);
});

test('director: if speech synthesis fails the beat is still performed, silently, and the error is reported', async () => {
  const s = stage({ ttsFail: (text) => text.startsWith('Broken') });
  s.director.enqueue(normalizeBeat({ say: 'Broken sentence. Fine sentence.', motions: [{ part: 'head', turn: 10 }] }));
  await s.director.finish();
  assert.deepEqual(s.played.map((clip) => [clip.text, Boolean(clip.silent), clip.audio]), [['Broken sentence.', true, null], ['Fine sentence.', false, 'mock://2']]);
  assert.match(s.events.find((e) => e.type === 'tts-error').message, /Kokoro is not loaded/);
  assert.equal(s.puppet.calls.filter((call) => call.type === 'move').length, 1);
});

test('director: retract drops queued beats and cuts off the one being spoken; cancel stops everything', async () => {
  const s = stage({ ttsDelay: 20 });
  s.director.enqueue(normalizeBeat({ say: 'This sentence is long enough to still be playing when it is retracted, and it has a second part. Which never starts.' }));
  s.director.enqueue(normalizeBeat({ say: 'Will be retracted.' }));
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(s.played.length, 1, 'the first chunk is playing');
  const before = s.clock();
  s.director.retract();
  s.director.enqueue(normalizeBeat({ say: 'The real answer.' }));
  await s.director.finish();
  assert.deepEqual(s.played.map((clip) => clip.text), [s.played[0].text, 'The real answer.'], 'neither the rest of the retracted beat nor the queued one is played');
  assert.equal(s.player.stopped, 1, 'the clip that was playing is stopped');
  const retracted = s.events.find((event) => event.type === 'retracted');
  assert.deepEqual([retracted.dropped, retracted.interrupted], [1, true]);
  assert.ok(s.events.find((event) => event.type === 'chunk-end' && event.interrupted).time - before < 0.05, 'cut off at once');
  assert.ok(s.played[1].at - before < 0.2, 'the answer follows without waiting for the retracted clip to run out');

  const c = stage({ ttsDelay: 10 });
  c.director.enqueue(normalizeBeat({ say: 'This is a rather long sentence that will be interrupted before it can finish playing.' }));
  c.director.enqueue(normalizeBeat({ say: 'Never heard.' }));
  await new Promise((resolve) => setTimeout(resolve, 60));
  await c.director.cancel();
  assert.ok(c.player.stopped >= 1);
  assert.ok(c.puppet.calls.some((call) => call.type === 'releaseAll'), 'the puppet relaxes');
  assert.equal(c.director.idle, true);
  assert.deepEqual(c.played.map((clip) => clip.text), ['This is a rather long sentence that will be interrupted before it can finish playing.']);
  // The director is reusable after a cancel.
  c.director.enqueue(normalizeBeat({ say: 'Back again.' }));
  await c.director.finish();
  assert.equal(c.played[c.played.length - 1].text, 'Back again.');

  // A synthesis request that is still in flight when the run is cancelled must not
  // free a second slot later: speech requests stay strictly one at a time.
  const d = stage({ ttsDelay: 60 });
  d.director.enqueue(normalizeBeat({ say: 'Cancelled while this is being synthesised.' }));
  await new Promise((resolve) => setTimeout(resolve, 20));
  await d.director.cancel();
  await new Promise((resolve) => setTimeout(resolve, 80));          // the stale request finishes
  const mark = d.requested.length;
  for (const say of ['One sentence.', 'Another sentence.', 'A third sentence.']) d.director.enqueue(normalizeBeat({ say }));
  await d.director.finish();
  const fresh = d.requested.slice(mark);
  assert.equal(fresh.length, 3);
  for (let i = 1; i < fresh.length; i += 1) assert.ok(fresh[i].at - fresh[i - 1].at >= 0.055, `request ${i + 1} waited for request ${i} (${((fresh[i].at - fresh[i - 1].at) * 1000).toFixed(0)} ms apart)`);
  assert.equal(d.events.filter((event) => event.type === 'tts-done' && /Cancelled while/.test(event.text)).length, 0, 'the stale result is not reported');
});

test('visemes: existing cue helpers still behave', () => {
  const cues = normalizeMouthCues([{ start: 0.2, end: 0.5, value: 'c' }, { start: 0.4, end: 0.9, value: 'D' }, { start: 2, end: 1, value: 'A' }, { start: 0, end: 1, value: 'Z' }], 1.2);
  assert.deepEqual(cues, [{ start: 0, end: 0.2, value: 'X' }, { start: 0.2, end: 0.5, value: 'C' }, { start: 0.5, end: 0.9, value: 'D' }, { start: 0.9, end: 1.2, value: 'X' }]);
});
