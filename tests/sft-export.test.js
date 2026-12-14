import test from 'node:test';
import assert from 'node:assert/strict';
import { sftExamples, sftJsonl, takes } from '../studio/sft-export.js';
import { Script } from '../studio/script.js';

const written = (direction) => ({ direction, context: `[script] empty so far.\nDirection: ${direction}`, model: 'm', original: JSON.stringify({ say: 'Hi.' }) });

test('takes run from one written beat to the next; hand-typed beats before any are left out', () => {
  const script = new Script([{ say: 'typed' }, { say: 'Hi.', written: written('greet') }, { say: 'Ok.' }, { say: 'Bye.', written: written('leave') }]);
  const t = takes(script.list());
  assert.deepEqual(t.map((x) => x.beats.map((b) => b.say)), [['Hi.', 'Ok.'], ['Bye.']]);
});

test('examples are merged-format messages: the exact request, the beats as edited, and whether they were edited', () => {
  const script = new Script([{ say: 'Hi.', written: written('greet'), act: [{ do: 'walk', to: 'chair1' }] }, { say: 'Ok.', face: 'happy', motions: [] }]);
  const [example] = sftExamples(script.list(), { persona: 'You are Cornelius.', project: 'p' });
  assert.deepEqual(example.messages.map((m) => m.role), ['system', 'user', 'assistant']);
  assert.match(example.messages[0].content, /^You are Cornelius\.\n\n.*writing the next beats/s);
  assert.equal(example.messages[1].content, '[script] empty so far.\nDirection: greet');
  assert.deepEqual(example.messages[2].content.split('\n').map((l) => JSON.parse(l)), [{ say: 'Hi.', act: [{ do: 'walk', to: 'chair1' }] }, { say: 'Ok.', face: 'happy' }]);
  assert.equal(example.meta.edited, true);
  assert.equal(example.meta.beats, 2);
  assert.ok(sftJsonl(script.list()).endsWith('\n') && JSON.parse(sftJsonl(script.list())).messages.length === 3);
});

test('a script nothing was written into exports nothing; an untouched take is not marked edited', () => {
  assert.equal(sftJsonl(new Script([{ say: 'typed' }]).list()), '');
  const same = new Script([{ say: 'Hi.', written: written('greet') }]);
  assert.equal(sftExamples(same.list())[0].meta.edited, false);
});
