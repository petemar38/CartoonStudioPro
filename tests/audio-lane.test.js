// 4.1: speech and music clips start at the right offset when playback starts or the playhead is moved.
import test from 'node:test';
import assert from 'node:assert/strict';
import { clipsOf, scheduleFrom, busGain, defaultMixer, AudioPlayback, AudioSync } from '../studio/audio-lane.js';

class FakeParam { constructor() { this.value = 1; } }
class FakeNode { constructor(log) { this.gain = new FakeParam(); this.log = log; this.connected = []; } connect(node) { this.connected.push(node); return node; } }
class FakeSource extends FakeNode {
  start(when, offset, duration) { this.log.push({ type: 'start', when, offset, duration, buffer: this.buffer.name, bus: this.bus }); }
  stop() { this.log.push({ type: 'stop', buffer: this.buffer.name }); }
}
function fakeContext(log) {
  const context = {
    currentTime: 100, state: 'running', destination: {},
    createGain: () => new FakeNode(log),
    createBufferSource: () => new FakeSource(log),
  };
  return context;
}
const buffers = { 'a.wav': { name: 'a', duration: 2 }, 'b.wav': { name: 'b', duration: 3 }, 'm.wav': { name: 'm', duration: 10 } };
const decode = async (_context, url) => { if (!buffers[url]) throw new Error('404'); return buffers[url]; };

const track = { speech: [
  { start: 1, duration: 2, text: 'A', audioUrl: 'a.wav', beatId: 'b1' },
  { start: 5, duration: 3, text: 'B', audioUrl: 'b.wav', beatId: 'b2' },
  { start: 9, duration: 1, text: 'silent', audioUrl: null, silent: true },
] };

test('clipsOf keeps real audio only and merges the audio lane in time order', () => {
  const clips = clipsOf(track, [{ id: 'm1', lane: 'music', url: 'm.wav', start: 0, duration: 10, gain: 0.5 }, { id: 'x', lane: 'nope', url: 'q' }, { id: 'y', lane: 'sfx' }]);
  assert.deepEqual(clips.map((c) => [c.id, c.lane, c.start]), [['m1', 'music', 0], ['speech-0', 'speech', 1], ['speech-1', 'speech', 5]]);
});

test('scheduleFrom: later clips wait, running clips start part-way in, finished clips are skipped', () => {
  const clips = clipsOf(track);
  assert.deepEqual(scheduleFrom(clips, 0).map((s) => [s.clip.id, s.when, s.offset]), [['speech-0', 1, 0], ['speech-1', 5, 0]]);
  assert.deepEqual(scheduleFrom(clips, 1.5).map((s) => [s.clip.id, s.when, s.offset]), [['speech-0', 0, 0.5], ['speech-1', 3.5, 0]]);
  assert.deepEqual(scheduleFrom(clips, 6).map((s) => [s.clip.id, s.when, s.offset]), [['speech-1', 0, 1]]);
  assert.deepEqual(scheduleFrom(clips, 8), []);
});

test('scrubbing into the middle of a sentence starts that clip at the right offset', async () => {
  const log = [];
  const playback = new AudioPlayback({ createContext: () => fakeContext(log), decode });
  await playback.start(clipsOf(track), 6.25);
  const starts = log.filter((e) => e.type === 'start');
  assert.equal(starts.length, 1);
  assert.equal(starts[0].buffer, 'b');
  assert.ok(Math.abs(starts[0].offset - 1.25) < 1e-9);
  assert.ok(Math.abs(starts[0].duration - 1.75) < 1e-9, 'plays only the rest of the clip');
  assert.equal(starts[0].when, 100, 'now');
});

test('stop silences everything; a restart does not leave the old clips sounding', async () => {
  const log = [];
  const playback = new AudioPlayback({ createContext: () => fakeContext(log), decode });
  await playback.start(clipsOf(track), 0);
  assert.equal(log.filter((e) => e.type === 'start').length, 2);
  playback.stop();
  assert.equal(log.filter((e) => e.type === 'stop').length, 2);
  log.length = 0;
  await playback.start(clipsOf(track), 5.5);
  assert.deepEqual(log.filter((e) => e.type === 'start').map((e) => e.buffer), ['b']);
});

test('a clip that cannot be loaded is skipped, not fatal', async () => {
  const log = [];
  const playback = new AudioPlayback({ createContext: () => fakeContext(log), decode });
  const missing = await playback.preload([{ url: 'a.wav' }, { url: 'gone.wav' }]);
  assert.equal(missing, 1);
  await playback.start(clipsOf({ speech: [{ start: 0, duration: 1, audioUrl: 'gone.wav' }, { start: 0, duration: 1, audioUrl: 'a.wav' }] }), 0);
  assert.deepEqual(log.filter((e) => e.type === 'start').map((e) => e.buffer), ['a']);
});

test('buses: master and lane gains multiply, mute wins', () => {
  const mixer = defaultMixer();
  assert.equal(busGain(mixer, 'speech'), 1);
  mixer.master.volume = 0.5; mixer.buses.music.volume = 0.4;
  assert.ok(Math.abs(busGain(mixer, 'music') - 0.2) < 1e-9);
  mixer.buses.speech.muted = true;
  assert.equal(busGain(mixer, 'speech'), 0);
});

test('AudioSync follows the actor: play starts, seek while playing restarts, pause stops, drift resyncs', async () => {
  const calls = [];
  let listener = null;
  const actor = { onPlayback: (fn) => { listener = fn; return () => {}; } };
  let position = null;
  const playback = { start: async (clips, time) => { calls.push(['start', time]); position = time; }, stop: () => { calls.push(['stop']); position = null; }, position: () => position };
  new AudioSync({ actor, playback, getClips: () => [], maxDrift: 0.08 });
  listener({ time: 2, playing: true }, 'play');
  listener({ time: 2.5, playing: false }, 'seek');                  // seek while paused: nothing sounds
  listener({ time: 3, playing: true }, 'seek');
  listener({ time: 3.02, playing: true }, 'tick');                  // within tolerance
  listener({ time: 3.5, playing: true }, 'tick');                   // audio still at 3: drifted
  listener({ time: 4, playing: false }, 'pause');
  assert.deepEqual(calls, [['start', 2], ['start', 3], ['start', 3.5], ['stop']]);
});
