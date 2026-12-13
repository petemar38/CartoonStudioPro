// The "act" key of the puppet protocol: what a model may send to make
// Cornelius act on the desktop, how forgiving the reader is, what the model is
// told, and how acts travel from the model stream to the stage.
import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeActs, actVerb, ACT_BEAT_KEYS } from '../core/desktop-protocol.js';
import { ACTS, ACT_VERBS, ACT_ALIASES, ACT_LIMITS, STANCES, MOVES, DEFAULT_METRICS, DESKTOP_DEFAULTS } from '../core/desktop-spec.js';
import { normalizeBeat, normalizePerformance, looksLikePerformance } from '../core/protocol.js';
import { buildToolDefinition, buildProtocolPrompt, buildDesktopPrompt, DESKTOP_PROTOCOL_EXAMPLES } from '../core/tool-spec.js';
import { CHANNELS, CHANNEL_INDEX } from '../core/puppet-spec.js';
import { ResponseAssembler } from '../core/response-assembler.js';
import { scriptToSseFrames } from '../core/mock-llm.js';
import { BeatPerformer } from '../core/performer.js';
import { PerformanceDirector } from '../core/director.js';
import { ConversationEngine } from '../core/conversation.js';
import { DESKTOP_SCENES, DESKTOP_SCENE_IDS, desktopScenes, DEMO_PUSH } from '../core/desktop-demo.js';
import { demoScene, matchDemoScene, DEMO_SCENES } from '../core/demo-script.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { startMockLlm } from '../scripts/mock-servers.js';
import { streamRequest } from '../core/http-stream.js';
import { splitRandomly } from './helpers/split.js';

const acts = (raw) => { const warnings = []; return { acts: normalizeActs(raw, warnings), warnings }; };

test('the canonical forms: an object, a bare verb, a list', () => {
  assert.deepEqual(acts({ do: 'push', window: 'Notes', by: 300 }), { acts: [{ do: 'push', window: 'Notes', by: 300 }], warnings: [] });
  assert.deepEqual(acts('sit'), { acts: [{ do: 'sit' }], warnings: [] });
  assert.deepEqual(acts([{ do: 'climb', window: 1 }, { do: 'sit', at: 'center' }]).acts, [{ do: 'climb', window: 1 }, { do: 'sit', at: 'center' }]);
  assert.deepEqual(acts(undefined).acts, []); assert.deepEqual(acts(null).acts, []); assert.deepEqual(acts(false).acts, []);
});

test('forgiving about how a small model writes an act; every verb has a description and known parameters', () => {
  const cases = [
    ['climb demo', { do: 'climb', window: 'demo' }],
    [{ push: { window: 'Notes', by: 300 } }, { do: 'push', window: 'Notes', by: 300 }],
    [{ walk: 'left' }, { do: 'walk', to: 'left' }],
    [{ sit: true }, { do: 'sit' }],
    [{ pull: -200 }, { do: 'pull', by: -200 }],
    [{ action: 'Shove', target: 'firefox', distance: '250px', direction: 'left' }, { do: 'push', window: 'firefox', by: -250 }],
    [{ do: 'walk', to: 'Notes', side: 'right' }, { do: 'walk', window: 'Notes', side: 'right' }],
    [{ do: 'walk', to: { window: 2, side: 'left' } }, { do: 'walk', window: 2, side: 'left' }],
    [{ do: 'walk', x: 640 }, { do: 'walk', to: 640 }],
    [{ do: 'walk', to: 'centre' }, { do: 'walk', to: 'centre' }],
    [{ do: 'walk', by: 'left' }, { do: 'walk', to: 'left' }],
    [{ do: 'push', window: 1, direction: 'right' }, { do: 'push', window: 1, to: 'right' }],
    [{ do: 'sit_down', on: 'demo', side: 'left' }, { do: 'sit', window: 'demo', at: 'left' }],
    [{ do: 'jump onto', window: 'demo', at: 'middle' }, { do: 'jump', window: 'demo', at: 'center' }],
    [{ do: 'hide', window: 'demo' }, { do: 'behind', window: 'demo' }],
    [{ do: 'run', to: 'right' }, { do: 'walk', to: 'right', speed: 1.6 }],
    [{ do: 'walk', to: 'left', speed: 'fast' }, { do: 'walk', to: 'left', speed: 1.5 }],
    [{ do: 'get down' }, { do: 'down' }],
  ];
  for (const [raw, expected] of cases) {
    const out = acts(raw);
    assert.deepEqual(out.acts, [expected], JSON.stringify(raw));
    assert.deepEqual(out.warnings, [], JSON.stringify(raw));
  }
  for (const verb of ACT_VERBS) { assert.equal(actVerb(verb), verb); assert.ok(ACTS[verb].about.length > 5 && Array.isArray(ACTS[verb].params)); }
  for (const [alias, verb] of Object.entries(ACT_ALIASES)) { assert.ok(ACT_VERBS.includes(verb), `${alias} -> ${verb}`); assert.equal(actVerb(alias), verb); }
  assert.equal(actVerb('Climb Up'), 'climb'); assert.equal(actVerb('fly'), null); assert.equal(actVerb(7), null);
});

test('what is dropped, clamped or not understood is reported, never thrown', () => {
  assert.match(acts({ do: 'fly' }).warnings[0], /unknown act "fly"/);
  assert.deepEqual(acts({ do: 'fly' }).acts, []);
  assert.match(acts(42).warnings[0], /not an act/);
  const far = acts({ do: 'push', window: 1, by: 99999 });
  assert.equal(far.acts[0].by, ACT_LIMITS.by); assert.match(far.warnings[0], /clamped/);
  assert.equal(acts({ do: 'walk', to: 'left', speed: 50 }).acts[0].speed, ACT_LIMITS.speed[1]);
  assert.match(acts({ do: 'stand', window: 'x' }).warnings[0], /does not take a window/);
  assert.match(acts({ do: 'push', window: 1, by: 'far' }).warnings[0], /needs a number of pixels/);
  assert.match(acts({ do: 'climb', window: 1, side: 'top' }).warnings[0], /side must be/);
  assert.match(acts({ do: 'sit', at: 'roof' }).warnings[0], /"at" must be/);
  assert.match(acts({ do: 'sit', colour: 'red' }).warnings[0], /has no "colour"/);
  const many = acts(Array.from({ length: 9 }, () => 'sit'));
  assert.equal(many.acts.length, ACT_LIMITS.perBeat); assert.match(many.warnings[0], /only the first/);
  for (const junk of [[], {}, [[]], { do: {} }, { do: 'walk', to: {} }, { do: 'push', window: {} }, 'x'.repeat(5000), NaN]) assert.doesNotThrow(() => normalizeActs(junk, []));
  assert.equal(acts({ do: 'push', window: `  ${'t'.repeat(300)} ` }).acts[0].window.length, 80, 'window names are trimmed and bounded');
});

test('a beat carries its acts; a beat with only an act is a beat', () => {
  const beat = normalizeBeat({ say: 'Out of my way.', face: 'focused', act: { do: 'push', window: 'Notes', by: 300 } });
  assert.deepEqual(beat.acts, [{ do: 'push', window: 'Notes', by: 300 }]); assert.deepEqual(beat.warnings, []); assert.equal(beat.say, 'Out of my way.');
  for (const key of ACT_BEAT_KEYS) assert.equal(normalizeBeat({ [key]: 'sit' }).acts.length, 1, `"${key}" carries acts`);
  assert.deepEqual(normalizeBeat({ say: 'Hi.' }).acts, []);
  const beats = normalizePerformance([{ act: 'down' }, { say: 'Hello.' }, { act: { do: 'fly' } }]);
  assert.equal(beats.length, 3); assert.deepEqual(beats[0].acts, [{ do: 'down' }]);
  assert.equal(beats[2].acts.length, 0); assert.equal(beats[2].warnings.length, 1, 'a beat that is nothing but a mistake still reports it');
  assert.ok(looksLikePerformance({ act: 'sit' }) && looksLikePerformance([{ act: { do: 'walk', to: 'left' } }]));
});

test('the model is told about "act" only while he is out on the desktop, within a small-context budget', () => {
  const docked = buildToolDefinition(); const roaming = buildToolDefinition({ desktop: true });
  assert.equal(docked.function.parameters.properties.act, undefined);
  const schema = roaming.function.parameters.properties.act;
  assert.deepEqual(schema.properties.do.enum, [...ACT_VERBS]); assert.deepEqual(schema.required, ['do']);
  const params = new Set(Object.values(ACTS).flatMap((act) => act.params));
  for (const name of params) assert.ok(schema.properties[name], `tool schema offers "${name}"`);
  assert.deepEqual(Object.keys(schema.properties).sort(), ['do', ...params].sort(), 'and nothing the validator does not know');
  assert.doesNotThrow(() => JSON.parse(JSON.stringify(roaming)));

  const plain = buildProtocolPrompt('native'); const withDesk = buildProtocolPrompt('native', { desktop: true });
  assert.ok(!plain.includes('"act"') && !plain.includes('[stage]'), 'the docked prompt is unchanged');
  assert.ok(plain.length < 3200);
  assert.ok(withDesk.startsWith(plain) && withDesk.includes(buildDesktopPrompt()));
  assert.ok(buildDesktopPrompt().length < 1100 && withDesk.length < 4000, `desktop section ${buildDesktopPrompt().length} chars, whole prompt ${withDesk.length}`);
  for (const verb of ACT_VERBS.filter((name) => name !== 'stop')) assert.match(buildDesktopPrompt(), new RegExp(`\\b${verb}\\b`), `the prompt explains "${verb}"`);
  assert.ok(buildProtocolPrompt('inline', { desktop: true }).includes('"act"'));
  for (const example of DESKTOP_PROTOCOL_EXAMPLES) {
    const beat = normalizeBeat(example);
    assert.deepEqual(beat.warnings, []); assert.equal(beat.acts.length, 1);
    assert.ok(withDesk.includes(JSON.stringify(example)), 'the examples in the prompt are the validated ones');
  }
});

test('the desktop demo scenes are valid payloads in every wire format, for either lay-out', () => {
  assert.deepEqual(DESKTOP_SCENE_IDS, ['desk-push', 'desk-climb', 'desk-jump', 'desk-hide', 'desk-pull']);
  const verbs = new Set();
  for (const scenes of [DESKTOP_SCENES, desktopScenes({ direction: 1, distance: 180 })]) {
    for (const scene of scenes) {
      assert.equal(scene.stage, true); assert.ok(scene.title.startsWith('Desktop: ') && scene.prompt);
      const emitted = []; const warnings = [];
      const assembler = new ResponseAssembler({ onBeat: (beat) => emitted.push(beat), onWarning: (message) => warnings.push(message) });
      const wire = scriptToSseFrames(scene.reply).join('');
      for (const piece of splitRandomly(wire, 7, 19)) assembler.write(piece);
      const summary = assembler.end();
      assert.deepEqual(warnings, [], scene.id); assert.equal(summary.beats, scene.reply.beats.length, scene.id);
      assert.deepEqual(emitted.map((beat) => beat.say), scene.reply.beats.map((beat) => beat.say));
      assert.deepEqual(emitted.flatMap((beat) => beat.warnings), [], scene.id);
      assert.deepEqual(emitted.map((beat) => beat.acts.length), scene.reply.beats.map((beat) => (beat.act ? 1 : 0)), `${scene.id}: every scripted act arrives`);
      for (const beat of emitted) for (const act of beat.acts) { verbs.add(act.do); if (act.window !== undefined) assert.equal(act.window, 'demo', 'the demo only ever names its own window'); }
    }
  }
  for (const verb of ['push', 'pull', 'climb', 'jump', 'sit', 'down', 'behind', 'front', 'home']) assert.ok(verbs.has(verb), `the demo shows "${verb}"`);
  // Pushed away, pulled back by the same amount; mirrored when the open floor is on the other side.
  const by = (scenes, id) => scenes.find((scene) => scene.id === id).reply.beats[0].act.by;
  assert.equal(by(DESKTOP_SCENES, 'desk-push'), -DEMO_PUSH); assert.equal(by(DESKTOP_SCENES, 'desk-pull'), DEMO_PUSH);
  const mirrored = desktopScenes({ direction: 1, distance: 180 });
  assert.equal(by(mirrored, 'desk-push'), 180); assert.equal(by(mirrored, 'desk-pull'), -180);
  // Found by id and by what the user asks for; the context lines the app adds do not confuse the match.
  assert.equal(demoScene('desk-climb').id, 'desk-climb');
  assert.equal(matchDemoScene('[stage] 1280x720; you: on the floor at x=300; windows: 1 "pull requests" 400x300 at 10,10\nCan you push that window?').id, 'desk-push');
  assert.equal(matchDemoScene('hello there').id, 'hello');
  assert.ok(DEMO_SCENES.every((scene) => !scene.stage), 'the docked demo is unchanged: no desktop scenes in it');
});

test('stances and tuning refer to real joint channels and stay within their limits', () => {
  for (const [name, pose] of Object.entries(STANCES)) {
    for (const [id, value] of Object.entries(pose)) {
      const channel = CHANNELS[CHANNEL_INDEX[id]];
      assert.ok(channel, `${name}: ${id} is a puppet channel`);
      assert.ok(value >= channel.min && value <= channel.max, `${name}: ${id} = ${value} within ${channel.min}..${channel.max}`);
    }
  }
  assert.ok(MOVES.travelYaw < 90 && MOVES.workYaw < 90, 'never a full profile: his face is drawn on the front of the head');
  assert.ok(MOVES.pushHands[0] > MOVES.pushHands[1] && MOVES.pullHands[0] > MOVES.pullHands[1] && MOVES.climbGrip[0] > MOVES.climbGrip[1]);
  assert.ok(MOVES.standOff < DEFAULT_METRICS.armReach && MOVES.pullStandOff < DEFAULT_METRICS.armReach, 'he stands within arm\'s reach of the edge he handles');
  assert.ok(MOVES.hurry > 1 && MOVES.hurry <= ACT_LIMITS.speed[1] && MOVES.hurryFrom < MOVES.hurryTo);
  assert.equal(DESKTOP_DEFAULTS.windowLeadMs, 0); assert.equal(DESKTOP_DEFAULTS.startRoaming, false);
});

// ---- from the stream to the stage ------------------------------------------------------

function fakePuppet() {
  const calls = [];
  return { calls, scheduleMove: (move) => calls.push({ type: 'move', ...move }), scheduleReach: (reach) => calls.push({ type: 'reach', ...reach }), releaseOwners: () => {}, releaseAll: () => calls.push({ type: 'releaseAll' }), releasePart: () => {}, autoDuration: () => 0.3 };
}

/** A stage whose acts finish when the test says so (like the real one, it remembers acts that ended before anybody asked). */
function fakeStage() {
  const stage = {
    active: true, queued: [], cancelled: 0, next: 1, waiting: new Map(), done: new Set(), asked: [],
    enqueue(act) { const id = stage.next; stage.next += 1; stage.queued.push({ id, ...act }); return id; },
    whenDone(ids) { stage.asked.push(...ids); return Promise.all(ids.map((id) => (stage.done.delete(id) ? Promise.resolve() : new Promise((resolve) => { stage.waiting.set(id, resolve); })))); },
    finish(id) { const resolve = stage.waiting.get(id); if (resolve) { stage.waiting.delete(id); resolve(); } else stage.done.add(id); },
    cancel() { stage.cancelled += 1; for (const resolve of stage.waiting.values()) resolve(); stage.waiting.clear(); },
  };
  return stage;
}

function pipeline(stage) {
  const t0 = performance.now(); const clock = () => (performance.now() - t0) / 1000;
  const events = []; const warnings = [];
  const performer = new BeatPerformer({ puppet: fakePuppet(), face: { setExpression: () => {}, blink: () => {} }, stage, onWarning: (message) => warnings.push(message) });
  const speech = (text) => { const s = createProceduralSpeech(text, 10); return { duration: s.duration, mouthCues: s.cues, words: s.words }; };
  const player = { async play(clip, { onStart }) { onStart(); await new Promise((resolve) => { player.finish = resolve; setTimeout(resolve, clip.duration * 1000); }); return { completed: true }; }, stop() { player.finish?.(); } };
  const director = new PerformanceDirector({ tts: { synthesize: async (text) => ({ audioUrl: 'mock://x', ...speech(text) }) }, fallback: speech, player, performer, clock, onEvent: (event) => events.push({ ...event, at: clock() }) });
  return { director, performer, events, warnings, clock };
}
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
async function until(probe, label) {
  for (let waited = 0; waited < 5000; waited += 10) { if (probe()) return; await sleep(10); }
  throw new Error(`timed out waiting for ${label}`);
}

test('performer + director: a beat is over when its sentence is spoken AND its act is done', async () => {
  const stage = fakeStage(); const p = pipeline(stage);
  p.director.enqueue(normalizeBeat({ say: 'Out of my way.', act: { do: 'push', window: 'Notes', by: 300 } }));
  p.director.enqueue(normalizeBeat({ say: 'There.' }));
  const finished = p.director.finish();
  await until(() => stage.asked.includes(1), 'the director to wait for the act');
  assert.deepEqual(stage.queued, [{ id: 1, do: 'push', window: 'Notes', by: 300 }], 'the act went to the stage when the beat began');
  const types = () => p.events.filter((event) => ['beat-start', 'beat-end', 'chunk-end'].includes(event.type)).map((event) => `${event.type}:${event.id}`);
  await sleep(150);
  assert.deepEqual(types(), ['beat-start:0', 'chunk-end:0'], 'the sentence is over, but the push is not: the next beat waits');
  stage.finish(1);
  await finished;
  assert.deepEqual(types(), ['beat-start:0', 'chunk-end:0', 'beat-end:0', 'beat-start:1', 'chunk-end:1', 'beat-end:1']);
  assert.deepEqual(p.warnings, []);

  // An act that is over before the sentence is: nothing left to wait for.
  const quick = fakeStage(); const q = pipeline(quick);
  q.director.enqueue(normalizeBeat({ say: 'A long enough sentence to still be going.', act: 'stand' }));
  const done = q.director.finish();
  await until(() => quick.queued.length === 1, 'the act to be queued');
  quick.finish(1);
  await done;
  assert.equal(q.events.filter((event) => event.type === 'beat-end').length, 1);
});

test('performer + director: an act-only beat stands alone; cancel stops the act; docked, acts are refused with a warning', async () => {
  const stage = fakeStage(); const p = pipeline(stage);
  // A motion-only beat rides along with the next beat, an act-only beat does not.
  p.director.enqueue(normalizeBeat({ act: 'down' }));
  p.director.enqueue(normalizeBeat({ say: 'Hello.' }));
  const finished = p.director.finish();
  await until(() => stage.asked.includes(1), 'the director to wait for the act');
  await sleep(100);
  assert.deepEqual(stage.queued.map((act) => act.do), ['down']);
  assert.equal(p.events.filter((event) => event.type === 'beat-start').length, 1, 'the hello waits for him to get down');
  stage.finish(1);
  await finished;
  assert.equal(p.events.filter((event) => event.type === 'beat-end').length, 2);

  // Cancel while an act runs: the stage is told, nothing hangs.
  p.director.enqueue(normalizeBeat({ say: 'Up.', act: { do: 'climb', window: 1 } }));
  await until(() => stage.asked.includes(2), 'the director to wait for the climb');
  await Promise.race([p.director.cancel(), sleep(1000).then(() => { throw new Error('cancel did not settle'); })]);
  assert.equal(stage.cancelled, 1);

  // In his window there is no stage to act on.
  const docked = pipeline({ ...fakeStage(), active: false });
  docked.director.enqueue(normalizeBeat({ say: 'Pushing.', act: { do: 'push', window: 1 } }));
  await docked.director.finish();
  assert.match(docked.warnings[0], /"push" needs desktop mode/);
  const none = pipeline(null);
  none.director.enqueue(normalizeBeat({ say: 'Sitting.', act: 'sit' }));
  await none.director.finish();
  assert.match(none.warnings[0], /needs desktop mode/);
});

test('conversation: while he roams, the request offers "act" and carries the [stage] line; docked, nothing changes', () => {
  let stage = null;
  const engine = new ConversationEngine({
    config: { baseUrl: 'http://127.0.0.1:1/v1', model: 'm', promptProtocol: true, toolMode: 'native' },
    transport: { stream: async () => ({ ok: false, status: 0, error: 'not used' }) }, director: { enqueue() {}, hint() {}, retract() {}, finish: async () => {}, cancel() {} },
    getStage: () => stage,
  });
  const docked = engine.buildRequest('Hi');
  assert.equal(docked.body.tools[0].function.parameters.properties.act, undefined);
  assert.ok(!docked.body.messages[0].content.includes('[stage]'));
  stage = { context: '[stage] 1920x1040; you: on the floor at x=1332; windows: 1 "Notes" 440x250 at 709,753' };
  const roaming = engine.buildRequest('Hi');
  assert.ok(roaming.body.tools[0].function.parameters.properties.act, 'the tool gains "act"');
  assert.ok(roaming.body.messages[0].content.includes(buildDesktopPrompt()), 'the system prompt explains it');
  assert.ok(engine.buildRequest('Hi', 'inline').body.messages[0].content.includes(buildDesktopPrompt()));
  assert.equal(engine.buildRequest('Hi', 'inline').body.tools, undefined);
});
