// 4.3: export a baked track through the export routes with real FFmpeg:
// frame count, duration, an audio stream, and speech landing where the bake put the mouth.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { startDevServer } from '../scripts/dev-server.js';
import { ExportClient, exportMp4 } from '../studio/exporter.js';
import { mixdown } from '../studio/mixdown.js';
import { clipsOf } from '../studio/audio-lane.js';
import { parseWav, encodeWav } from '../studio/wav.js';
import { PoseTrack } from '../studio/pose-track.js';

const HAS_FFMPEG = spawnSync('ffmpeg', ['-version']).status === 0 && spawnSync('ffprobe', ['-version']).status === 0;
const skip = HAS_FFMPEG ? false : 'ffmpeg and ffprobe are not installed';

function tone(seconds, hz, rate = 22050, amp = 0.5) {
  const n = Math.round(seconds * rate); const out = new Float32Array(n);
  for (let i = 0; i < n; i += 1) out[i] = Math.sin(2 * Math.PI * hz * i / rate) * amp;
  return { sampleRate: rate, channels: [out] };
}

function fakeTrack(frames, fps, speech) {
  const track = new PoseTrack({ fps, boneKeys: ['hips'], capacity: frames });
  const q = { x: 0, y: 0, z: 0, w: 1 }; const v = { x: 0, y: 0, z: 0 };
  for (let k = 0; k < frames; k += 1) track.push([q], v, { speaking: false });
  track.speech = speech;
  return track;
}

test('wav round trip, and a mixdown puts a clip on the sample its start time names', async () => {
  const { sampleRate, channels } = tone(0.5, 440, 44100);
  const parsed = parseWav(encodeWav(channels[0], channels[0], sampleRate));
  assert.equal(parsed.sampleRate, 44100);
  assert.equal(parsed.channels.length, 2);
  assert.ok(Math.abs(parsed.channels[0][100] - channels[0][100]) < 1 / 16384);

  const clips = [{ id: 's', lane: 'speech', url: 'a', start: 1.2, duration: 0.5, gain: 1 }, { id: 'f', lane: 'sfx', url: 'b', start: 0.1, duration: 0.2, gain: 1 }];
  const sources = { a: tone(0.5, 300, 22050), b: tone(0.2, 900, 22050) };
  const { left, sampleRate: rate, missing } = await mixdown({ clips, duration: 2, sampleRate: 44100, decode: async (url) => sources[url] });
  assert.equal(rate, 44100); assert.equal(missing.length, 0);
  const first = (from, to) => { for (let i = from; i < to; i += 1) if (Math.abs(left[i]) > 0.01) return i; return -1; };
  assert.ok(Math.abs(first(Math.round(1.0 * 44100), left.length) - 1.2 * 44100) < 44100 / 30, 'speech starts within a frame of 1.2 s');
  assert.ok(Math.abs(first(0, 44100) - 0.1 * 44100) < 44100 / 30, 'effect starts at 0.1 s');
  assert.equal(left.length, 88200);
  const lost = await mixdown({ clips, duration: 1, decode: async () => { throw new Error('x'); } });
  assert.deepEqual(lost.missing.sort(), ['a', 'b']);
});

test('export: every frame is uploaded, the video has the right length and a mixed audio track', { skip }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v4-export-'));
  const dev = await startDevServer({ port: 0, exportsDir: path.join(dir, 'videos'), projectsDir: path.join(dir, 'p'), log: () => {} });
  try {
    // one real JPEG, made with ffmpeg, reused for every frame
    const jpg = path.join(dir, 'f.jpg');
    assert.equal(spawnSync('ffmpeg', ['-y', '-f', 'lavfi', '-i', 'testsrc=size=320x180:rate=1', '-frames:v', '1', jpg]).status, 0);
    const frameBytes = await readFile(jpg);
    const FPS = 30; const FRAMES = 61;                                   // 2 s + 1 frame
    const track = fakeTrack(FRAMES, FPS, [{ start: 0.5, duration: 0.8, text: 'Hi', audioUrl: 'speech.wav', beatId: 'b1' }]);
    const sources = { 'speech.wav': tone(0.8, 400, 22050, 0.6), 'boom.wav': tone(0.3, 120, 22050, 0.6) };
    const progress = [];
    const result = await exportMp4({
      track, audio: [{ id: 'a1', lane: 'sfx', url: 'boom.wav', start: 1.5, duration: 0.3, gain: 1 }],
      client: new ExportClient({ fetchImpl: (url, init) => fetch(new URL(url, dev.url), init) }),
      width: 320, height: 180, filename: 'e2e-test.mp4',
      renderFrame: async () => new Blob([frameBytes], { type: 'image/jpeg' }),
      decodeAudio: async (url) => sources[url],
      onProgress: (p) => progress.push(p),
    });
    assert.equal(result.frames, FRAMES);
    assert.deepEqual(result.audioMissing, []);
    assert.equal(progress.filter((p) => p.phase === 'frames').length, FRAMES);

    const video = path.join(dir, 'videos', 'e2e-test.mp4');
    const probe = JSON.parse(spawnSync('ffprobe', ['-v', 'error', '-count_frames', '-show_streams', '-of', 'json', video]).stdout.toString());
    const v = probe.streams.find((s) => s.codec_type === 'video'); const a = probe.streams.find((s) => s.codec_type === 'audio');
    assert.equal(Number(v.nb_read_frames), FRAMES, 'every uploaded frame is in the video');
    assert.equal(v.r_frame_rate, '30/1');
    assert.ok(a, 'the video has an audio stream');
    assert.ok(Math.abs(Number(probe.streams.find((s) => s.codec_type === 'video').duration) - FRAMES / FPS) < 0.05);

    // Decode the audio back and find where the speech tone starts: within one frame of the bake's start time.
    const wavPath = path.join(dir, 'back.wav');
    assert.equal(spawnSync('ffmpeg', ['-y', '-i', video, '-vn', '-ac', '1', '-ar', '22050', wavPath]).status, 0);
    const back = parseWav(new Uint8Array(await readFile(wavPath))).channels[0];
    let at = -1; for (let i = 0; i < back.length; i += 1) if (Math.abs(back[i]) > 0.05) { at = i; break; }
    assert.ok(Math.abs(at / 22050 - 0.5) < 1 / FPS, `speech heard at ${(at / 22050).toFixed(3)} s, baked mouth at 0.5 s`);
  } finally { await dev.close(); }
});

test('export: a frame the server refuses stops the export and cancels the session', async () => {
  const calls = [];
  const fetchImpl = async (url, init) => {
    calls.push(`${init?.method || 'GET'} ${url}`);
    if (url.endsWith('/session')) return new Response(JSON.stringify({ session_id: 's1' }), { status: 200 });
    if (url.endsWith('/frame')) return new Response('{}', { status: 500 });
    return new Response('{}', { status: 200 });
  };
  const track = fakeTrack(5, 30, []);
  await assert.rejects(() => exportMp4({
    track, client: new ExportClient({ fetchImpl, sleep: async () => {} }), renderFrame: async () => new Blob([new Uint8Array([1, 2, 3])]), decodeAudio: async () => null,
  }), /frame 0 could not be uploaded/);
  assert.equal(calls.filter((c) => c.endsWith('/frame')).length, 3, 'three attempts');
  assert.ok(calls.some((c) => c.includes('/cancel/s1')));
  assert.ok(!calls.some((c) => c.endsWith('/finalize')));
});

test('export: finalize refuses a sequence with a hole, naming the frame', { skip }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'v4-export-'));
  const dev = await startDevServer({ port: 0, exportsDir: path.join(dir, 'v'), projectsDir: path.join(dir, 'p'), log: () => {} });
  try {
    const base = `${dev.url}/api/export/mp4`;
    const { session_id: id } = await (await fetch(`${base}/session`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ fps: 30, session_id: 'holes' }) })).json();
    for (const k of [0, 1, 3]) await fetch(`${base}/frame`, { method: 'POST', headers: { 'x-session-id': id, 'x-frame-index': String(k) }, body: new Uint8Array([255, 216, 255, 217]) });
    const form = new FormData(); form.append('session_id', id);
    const answer = await fetch(`${base}/finalize`, { method: 'POST', body: form });
    assert.equal(answer.status, 500);
    assert.match((await answer.json()).detail, /missing frame frame_00002/);
  } finally { await dev.close(); }
});
