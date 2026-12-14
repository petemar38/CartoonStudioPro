// 3.8: project format v4 and its routes; save, reload, bake gives identical frames.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startDevServer } from '../scripts/dev-server.js';
import { safeProjectFilename } from '../scripts/lib/projects-route.js';
import { ProjectStore, parseProject, projectFilename, serializeProject, PROJECT_SUFFIX } from '../studio/project.js';
import { Script } from '../studio/script.js';
import { SpeechCache, resolveSpeech } from '../studio/speech-resolver.js';
import { bakeScript } from '../studio/bake.js';
import { BakeBody } from '../studio/bake-body.js';
import { SAMPLE_SCRIPT } from '../studio/production.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { loadRig } from './helpers/rig.js';

const tts = { synthesize: async (text) => { const s = createProceduralSpeech(text, 1); return { audioUrl: `/audio/${text.length}.wav`, duration: s.duration, mouthCues: s.cues, words: s.words }; } };

test('file names are safe, end in .studio4.json, and are never empty', () => {
  assert.equal(projectFilename('My show #1!'), `My show 1${PROJECT_SUFFIX}`);
  assert.equal(projectFilename('../../etc/passwd'), `etcpasswd${PROJECT_SUFFIX}`);
  assert.equal(projectFilename('   '), `untitled${PROJECT_SUFFIX}`);
  assert.equal(projectFilename('already.studio4.json'), `already${PROJECT_SUFFIX}`);
  assert.equal(safeProjectFilename('../x'), 'x.json');
  assert.equal(safeProjectFilename('..'), null);
});

test('a project holds the script, the speech refs and the stage, not the bake, and starts with nothing v3 recognises', async () => {
  const script = new Script([...SAMPLE_SCRIPT]);
  const speech = new SpeechCache();
  await resolveSpeech(script.normalized().map((i) => i.beat), { cache: speech, voice: 'v', tts });
  const project = serializeProject({ name: 'T', script, speech, stage: { character: 'cornelius', fps: 30, seed: 1 }, now: new Date('2026-12-13T12:00:00Z') });
  const head = JSON.stringify(project, null, 2).slice(0, 512);
  assert.ok(!head.includes('cornelius_project') && !head.includes('"timeline"'), 'v3 must not take it for its own');
  assert.equal(project.format, 'studiov4_project');
  assert.ok(!JSON.stringify(project).includes('"bones"'));
  const parsed = parseProject(JSON.parse(JSON.stringify(project)));
  assert.ok(parsed.ok);
  assert.equal(parsed.project.script.length, SAMPLE_SCRIPT.length);
  assert.equal(parsed.project.speech.size, speech.size);
  assert.equal(parseProject({ format: 'cornelius_project', timeline: {} }).ok, false);
  assert.equal(parseProject({ format: 'studiov4_project', version: 3, script: [] }).ok, false);
  assert.equal(parseProject({ format: 'studiov4_project', version: 4 }).ok, false);
});

test('store: save, list (only v4 files), load, delete through the dev server routes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v4-projects-'));
  await writeFile(path.join(dir, 'old-v3.json'), JSON.stringify({ format: 'cornelius_project', timeline: {} }));
  const dev = await startDevServer({ port: 0, projectsDir: dir, log: () => {} });
  try {
    const store = new ProjectStore({ base: `${dev.url}/api/projects` });
    const project = serializeProject({ name: 'Demo', script: new Script([{ say: 'Hi.' }]), speech: new SpeechCache(), stage: {} });
    const saved = await store.save(projectFilename('Demo'), project);
    assert.equal(saved.status, 'saved');
    assert.deepEqual((await store.list()).map((p) => p.filename), [`Demo${PROJECT_SUFFIX}`], 'v3 files are not offered');
    assert.deepEqual(await store.load(`Demo${PROJECT_SUFFIX}`), project);
    assert.match(JSON.parse(await readFile(path.join(dir, `Demo${PROJECT_SUFFIX}`), 'utf8')).format, /studiov4/);
    await assert.rejects(() => store.load('nope.studio4.json'), /not found/);
    await store.remove(`Demo${PROJECT_SUFFIX}`);
    assert.equal((await store.list()).length, 0);
  } finally { await dev.close(); }
});

test('save, reload, bake gives identical frames', async () => {
  const body = new BakeBody(await loadRig());
  const bake = async (script, speech) => (await bakeScript({ items: script.normalized(), speech, voice: 'v', seed: 9, makeMotion: body.makeMotion() })).track;

  const script = new Script([...SAMPLE_SCRIPT]);
  const speech = new SpeechCache();
  await resolveSpeech(script.normalized().map((i) => i.beat), { cache: speech, voice: 'v', tts });
  const first = await bake(script, speech);

  const file = JSON.stringify(serializeProject({ name: 'RT', script, speech, stage: { fps: 30, seed: 9 } }));
  const loaded = parseProject(JSON.parse(file)).project;
  const reloaded = new Script(loaded.script);
  assert.deepEqual(reloaded.list(), script.list(), 'ids and beats survive');
  const second = await bake(reloaded, loaded.speech);
  assert.ok(first.equals(second));
  assert.deepEqual(first.beats, second.beats);
  assert.deepEqual(first.speech, second.speech);
});

test('the set (lights, cameras, cuts) is saved and read back; an older file without one gets the defaults', async () => {
  const { defaultSet, addCut, setLight } = await import('../studio/set.js');
  const { Script } = await import('../studio/script.js');
  const { SpeechCache } = await import('../studio/speech-resolver.js');
  const { serializeProject, parseProject } = await import('../studio/project.js');
  const set = defaultSet(); setLight(set, 'key', { intensity: 3.5 }); addCut(set, 2, 'face');
  const file = JSON.parse(JSON.stringify(serializeProject({ name: 'x', script: new Script(), speech: new SpeechCache(), stage: {}, set })));
  assert.deepEqual(parseProject(file).project.set, set);
  delete file.set;
  assert.deepEqual(parseProject(file).project.set, defaultSet());
});
