// MP4 export: every frame of the pose track rendered at the project rate and
// sent to the studio server's export session routes (v3's /api/export/mp4/*,
// which run FFmpeg), together with the mixed audio.
//
// The frame loop is a lookup: seek the actor to k / fps, render, upload.
// No clip plays, nothing is solved, so what you export is what the timeline shows.
import { mixdownWav } from './mixdown.js';
import { clipsOf } from './audio-lane.js';

/** The four export routes. `fetchImpl` is injectable for tests. */
export class ExportClient {
  constructor({ fetchImpl = (...args) => globalThis.fetch(...args), base = '/api/export/mp4', sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)) } = {}) {
    Object.assign(this, { fetch: fetchImpl, base, sleep });
  }

  async #json(response, what) {
    if (!response.ok) {
      const body = await response.json().catch(() => ({}));
      throw new Error(`${what}: ${typeof body.detail === 'string' ? body.detail : `HTTP ${response.status}`}`);
    }
    return response.json();
  }

  async session({ fps, width, height, totalFrames, duration, sessionId }) {
    return this.#json(await this.fetch(`${this.base}/session`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ fps, width, height, total_frames: totalFrames, duration, session_id: sessionId }),
    }), 'Starting the export');
  }

  /** One frame, retried a few times: a missing frame would otherwise make a short video. */
  async frame(sessionId, index, blob, { attempts = 3 } = {}) {
    if (!blob || !blob.size) throw new Error(`Export failed: frame ${index} produced no image.`);
    let last = null;
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        const response = await this.fetch(`${this.base}/frame`, { method: 'POST', headers: { 'x-session-id': sessionId, 'x-frame-index': String(index), 'Content-Type': 'image/jpeg' }, body: blob });
        if (response.ok) return;
        last = new Error(`HTTP ${response.status}`);
      } catch (error) { last = error; }
      if (attempt < attempts) await this.sleep(150 * 2 ** (attempt - 1));
    }
    throw new Error(`Export failed: frame ${index} could not be uploaded (${last?.message}).`);
  }

  async finalize(sessionId, { filename, wav }) {
    const form = new FormData();
    form.append('session_id', sessionId);
    if (filename) form.append('filename', filename);
    if (wav) form.append('audio', new Blob([wav], { type: 'audio/wav' }), 'mix.wav');
    return this.#json(await this.fetch(`${this.base}/finalize`, { method: 'POST', body: form }), 'Encoding the video');
  }

  async cancel(sessionId) {
    try { await this.fetch(`${this.base}/cancel/${encodeURIComponent(sessionId)}`, { method: 'POST' }); } catch { /* best effort */ }
  }
}

/**
 * @param options {
 *   track, audio (the audio lane), mixer, client (ExportClient),
 *   width, height, filename, sessionId,
 *   renderFrame  async (time, index) => Blob   the caller poses the actor and draws
 *   decodeAudio  async (url) -> { sampleRate, channels }
 *   onProgress   ({ phase: 'frames' | 'audio' | 'encode', done, total }) => void
 *   signal
 * }
 * @returns { filename, size, frames, url, audioMissing: string[], result }  (result: the server's answer)
 */
export async function exportMp4({ track, audio = [], mixer, client, width = 1280, height = 720, filename = 'studio-export.mp4', sessionId = null, renderFrame, decodeAudio, onProgress = () => {}, signal }) {
  const frames = track.frames;
  const fps = track.fps;
  const duration = frames / fps;
  const session = await client.session({ fps, width, height, totalFrames: frames, duration, sessionId });
  const id = session.session_id || session.sessionId || sessionId;
  if (!id) throw new Error('The server did not return an export session id.');
  try {
    for (let k = 0; k < frames; k += 1) {
      if (signal?.aborted) throw new Error('Export cancelled.');
      await client.frame(id, k, await renderFrame(k / fps, k));
      onProgress({ phase: 'frames', done: k + 1, total: frames });
    }
    onProgress({ phase: 'audio', done: 0, total: 1 });
    const clips = clipsOf(track, audio);
    const mixed = clips.length ? await mixdownWav({ clips, duration, mixer, decode: decodeAudio }) : { wav: null, missing: [] };
    onProgress({ phase: 'encode', done: 0, total: 1 });
    const result = await client.finalize(id, { filename, wav: mixed.wav });
    onProgress({ phase: 'encode', done: 1, total: 1 });
    return { filename: result.filename, size: result.size, frames: result.frames_encoded ?? frames, url: result.video_url, audioMissing: mixed.missing, result };
  } catch (error) {
    await client.cancel(id);
    throw error;
  }
}
