import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultSet } from '../studio/set.js';
import { addProp, addMark } from '../studio/props.js';
import { describeSet } from '../studio/set-context.js';
import { setScene, matchDemoScene } from '../core/demo-script.js';
import { buildProtocolPrompt, SET_PROMPT } from '../core/tool-spec.js';
import { ConversationEngine } from '../core/conversation.js';

const sample = () => { const set = defaultSet(); addProp(set, 'chair', { position: [1, 0, -0.5], yaw: 90 }); addProp(set, 'table', { position: [0, 0, -1] }); addMark(set, { name: 'Centre', position: [0, 0, 1.2] }); return set; };

test('the [set] line is one line, short, and names every prop, its sockets and every mark', () => {
  const line = describeSet(sample());
  assert.ok(line.startsWith('[set] ') && !line.includes('\n'));
  assert.match(line, /chair1 chair at 1\.0,-0\.5 facing 90° \(seat, entry\)/);
  assert.match(line, /table1 table at 0\.0,-1\.0 facing 0° \(top, entry\)/);
  assert.match(line, /mark1 "Centre" at 0\.0,1\.2/);
  assert.match(line, /you: x=0\.0 z=0\.0 facing 0°/);
  assert.ok(line.length < 400, `${line.length} characters`);
});

test('an empty set says so; a crowded one is cut off and says how many more', () => {
  assert.match(describeSet(defaultSet()), /nothing else on the floor/);
  const set = defaultSet(); for (let i = 0; i < 15; i += 1) addProp(set, 'ball');
  assert.match(describeSet(set), /and 3 more/);
});

test('the mock model answers a question about a named prop from the [set] line, and ignores it otherwise', () => {
  const text = `${describeSet(sample())}\nWhere is the chair?`;
  const scene = setScene(text);
  assert.equal(scene.id, 'set-ask');
  const say = scene.reply.beats[0].say;
  assert.match(say, /chair/i); assert.match(say, /right/); assert.match(say, /back/);
  assert.match(setScene(`${describeSet(sample())}\nWhat about the mark centre?`).reply.beats[0].say, /centre/i);
  assert.equal(setScene(`${describeSet(sample())}\nTell me a joke`), null);
  assert.equal(setScene('Where is the chair?'), null, 'no [set] line: not a question about the set');
  assert.notEqual(matchDemoScene(`${describeSet(sample())}\nhello`).id, 'set-ask', 'the context line is not what the user said');
});

test('the engine puts the [set] line in the user message and the prompt explains it, only when there is one', () => {
  const make = (getSet) => new ConversationEngine({ config: { baseUrl: 'http://x', model: 'm', toolMode: 'inline', promptProtocol: true }, transport: {}, director: {}, getSet });
  const withSet = make(() => describeSet(sample())).buildRequest('hi', 'inline');
  assert.ok(withSet.body.messages[0].content.includes(SET_PROMPT));
  const without = make(() => null).buildRequest('hi', 'inline');
  assert.ok(!without.body.messages[0].content.includes('[set]'));
  assert.ok(!buildProtocolPrompt('inline').includes('[set]'));
});
