// 3.2: the real PerformanceDirector, driven by a virtual clock, performs every
// demo scene faster than real time with the timings the speech clips dictate.
import test from 'node:test';
import assert from 'node:assert/strict';
import { VirtualTransport } from '../core/virtual-transport.js';
import { PerformanceDirector } from '../core/director.js';
import { BeatPerformer, motionSpan } from '../core/performer.js';
import { normalizePerformance } from '../core/protocol.js';
import { DEMO_SCENES } from '../core/demo-script.js';
import { chunkText } from '../core/sentence-chunker.js';
import { createProceduralSpeech } from '../renderer/visemes.js';
import { makePuppet } from './helpers/rig.js';

const FPS = 30;

test('VirtualTransport emits whole frames and never loses one to rounding', () => {
  const frames = [];
  const vt = new VirtualTransport({ fps: FPS, onFrame: (time, dt) => frames.push({ time, dt }) });
  for (let i = 0; i < 10; i += 1) vt.advance(0.1);        // ten 0.1 s steps = 30 frames
  assert.equal(frames.length, 30);
  assert.ok(Math.abs(vt.clock() - 1) < 1e-9);
  assert.ok(frames.every((f) => Math.abs(f.dt - 1 / FPS) < 1e-9));
  vt.advance(0.01);                                         // less than a frame: clock moves, no frame yet
  assert.equal(frames.length, 30);
  assert.ok(Math.abs(vt.clock() - 1.01) < 1e-9);
});

test('player.play and sleep advance the clock; an aborted sleep does not', async () => {
  const vt = new VirtualTransport({ fps: FPS });
  let started = 0;
  const result = await vt.player.play({ duration: 2 }, { onStart: () => { started += 1; } });
  assert.deepEqual(result, { completed: true });
  assert.equal(started, 1);
  await vt.sleep(0.5);
  assert.ok(Math.abs(vt.clock() - 2.5) < 1e-9);
  const controller = new AbortController(); controller.abort();
  await vt.sleep(5, controller.signal);
  assert.ok(Math.abs(vt.clock() - 2.5) < 1e-9);
});

const puppetScenes = DEMO_SCENES.filter((scene) => scene.reply?.beats && !scene.id.startsWith('desk-'));

test('the six demo scenes run through the real director in far less than real time with exact timings', async () => {
  assert.ok(puppetScenes.length >= 6, 'six puppet scenes');
  let totalVirtual = 0;
  const wallStart = performance.now();
  for (const scene of puppetScenes) {
    const { puppet } = await makePuppet();
    const events = [];
    const stepped = [];
    const performer = new BeatPerformer({ puppet, face: { setExpression() {}, blink() {} } });
    const vt = new VirtualTransport({
      fps: FPS,
      onFrame: (time, dt) => { performer.update(time); puppet.update(dt, time); stepped.push(time); },
    });
    const director = new PerformanceDirector({
      tts: { synthesize: async (text) => { const s = createProceduralSpeech(text, 1); return { audioUrl: null, duration: s.duration, mouthCues: s.cues, words: s.words }; },
      },
      player: vt.player, performer, clock: vt.clock, sleep: vt.sleep, onEvent: (event) => events.push(event),
    });

    const beats = normalizePerformance(scene.reply.beats);
    for (const beat of beats) director.enqueue(beat, { source: 'test' });
    await director.finish();

    // Expected timeline from the clips themselves: beats play back to back.
    let expected = 0;
    const starts = events.filter((e) => e.type === 'beat-start');
    const chunkStarts = events.filter((e) => e.type === 'chunk-start');
    let chunkIndex = 0;
    beats.forEach((beat, i) => {
      assert.ok(Math.abs(starts[i].time - expected) < 1e-9, `${scene.id}: beat ${i} starts at ${expected}, got ${starts[i].time}`);
      if (beat.say) {
        for (const chunk of chunkText(beat.say)) {
          const clip = createProceduralSpeech(chunk.text, 1);
          assert.ok(Math.abs(chunkStarts[chunkIndex].time - expected) < 1e-9, `${scene.id}: chunk ${chunkIndex} start`);
          assert.ok(Math.abs(chunkStarts[chunkIndex].duration - clip.duration) < 1e-9);
          expected += clip.duration;
          chunkIndex += 1;
        }
      } else {
        expected += beat.wait > 0 ? beat.wait : Math.min(8, motionSpan(beat));
      }
      if (beat.say && beat.wait > 0) expected += beat.wait;
    });
    // Only assert the strict end time for scenes made of speech beats.
    if (beats.every((b) => b.say && !b.acts?.length)) assert.ok(Math.abs(vt.clock() - expected) < 1e-6, `${scene.id}: ends at ${expected}, got ${vt.clock()}`);

    // One frame per 1/fps, no gaps.
    assert.equal(stepped.length, Math.floor(vt.clock() * FPS + 1e-9), `${scene.id}: frame count`);
    stepped.forEach((time, i) => assert.ok(Math.abs(time - (i + 1) / FPS) < 1e-9));
    totalVirtual += vt.clock();
  }
  const wall = (performance.now() - wallStart) / 1000;
  assert.ok(totalVirtual > 10, `scenes total ${totalVirtual.toFixed(1)} s of performance`);
  assert.ok(wall < totalVirtual / 5, `ran ${totalVirtual.toFixed(1)} s of performance in ${wall.toFixed(2)} s`);
});
