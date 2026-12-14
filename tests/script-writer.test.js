// The script writer end to end against the mock LLM: a direction becomes beats in the script, not a performance.
import test from 'node:test';
import assert from 'node:assert/strict';
import { startMockLlm } from '../scripts/mock-servers.js';
import { streamRequest } from '../core/http-stream.js';
import { ScriptWriter, describeScript } from '../studio/script-writer.js';
import { Script } from '../studio/script.js';
import { useActNormalizer } from '../core/protocol.js';
import { normalizeStageActs } from '../core/stage-protocol.js';

useActNormalizer(normalizeStageActs);

async function setup(options = {}) {
  const llm = await startMockLlm({ port: 0, tokensPerSecond: 400 });
  const script = new Script();
  const writer = new ScriptWriter({
    config: { baseUrl: `${llm.url}/v1`, model: 'mock-lfm', toolMode: 'inline' },
    transport: { stream: (request, requestOptions) => streamRequest(request, requestOptions) },
    script, ...options,
  });
  return { llm, script, writer, close: () => llm.close() };
}

test('a direction adds the model\'s beats to the script (authoring form) and performs nothing', async () => {
  const t = await setup();
  try {
    const result = await t.writer.write('say hello');
    assert.ok(result.ok && result.added.length >= 1, JSON.stringify(result));
    assert.equal(t.script.beats.length, result.added.length);
    const first = t.script.get(result.added[0]);
    assert.ok(first.say.length > 3);
    assert.ok(!('warnings' in first) && !('acts' in first), 'authoring form: no normalised extras');
    assert.ok(t.script.normalized().every((entry) => entry.beat.say || entry.beat.motions.length));
  } finally { await t.close(); }
});

test('the model is shown the script so far and the set; a second direction carries on after the first', async () => {
  const set = '[set] floor 6 x 6; you: x=0.0 z=0.0 facing the viewer; table1 table at 1.0,0.0 facing left';
  const t = await setup({ getSet: () => set });
  try {
    const one = await t.writer.write('say hello');
    const two = await t.writer.write('walk to the table');
    assert.ok(one.ok && two.ok, JSON.stringify([one, two]));
    const requests = t.llm.state.requests;
    const last = [...requests.at(-1).messages].reverse().find((m) => m.role === 'user').content;
    assert.match(last, /^\[script\] \d+ beats?\./m);
    assert.match(last, new RegExp(`${one.added[0]}: "`), 'the first beat is in the script line');
    assert.match(last, /^\[set\] /m);
    assert.match(requests.at(-1).messages[0].content, /writing the next beats of a short scene/);
    const walks = t.script.list().filter((beat) => [].concat(beat.act ?? []).some((act) => act.do === 'walk' && act.to === 'table1'));
    assert.ok(walks.length >= 1, `the table walk was written as an act: ${JSON.stringify(t.script.list().map((b) => b.act))}`);
    assert.equal(t.script.indexOf(one.added[0]) < t.script.indexOf(two.added[0]), true, 'appended in order');
  } finally { await t.close(); }
});

test('"after" inserts in the middle; an empty direction does nothing; describeScript shortens', async () => {
  const t = await setup();
  try {
    t.script.replaceAll([{ say: 'one' }, { say: 'two' }]);
    const result = await t.writer.write('say hello', { after: 'b1' });
    assert.ok(result.ok);
    assert.equal(t.script.beats[0].say, 'one');
    assert.equal(t.script.beats[1].id, result.added[0], 'inserted right after b1');
    assert.deepEqual(await t.writer.write('   '), { ok: false, error: 'empty', added: [], warnings: [] });
    const long = new Script([{ say: 'x'.repeat(200), act: [{ do: 'walk', to: [1, 2] }, { do: 'sit', to: 'chair1' }] }]);
    const line = describeScript(long);
    assert.ok(line.length < 200 && /walk \[1, 2\]; sit chair1/.test(line), line);
    assert.equal(describeScript(new Script()), '[script] empty so far.');
  } finally { await t.close(); }
});
