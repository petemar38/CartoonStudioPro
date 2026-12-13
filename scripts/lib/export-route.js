// /api/export/mp4/* for the dev server: the same contract as v3's
// server/export_session.py + recorder.py (session, frame, finalize, download, cancel),
// encoding with the FFmpeg on the PATH. Sessions live in a temp folder, finished
// videos in `.exports/` (ignored by git). Without FFmpeg, finalize answers 500
// "FFmpeg executable not found", like v3.
import { mkdir, writeFile, readFile, readdir, rm, stat } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';

const clean = (name) => path.basename(String(name || '').trim());
const send = (response, status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); };

function run(command, args) {
  return new Promise((resolve) => {
    let out = ''; let err = '';
    const child = spawn(command, args, { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
    child.on('error', (error) => resolve({ code: -1, out, err: error.message }));
    child.on('close', (code) => resolve({ code, out, err }));
  });
}

async function readBody(request) {
  const chunks = [];
  for await (const chunk of request) chunks.push(chunk);
  return Buffer.concat(chunks);
}

export function createExportRoute({ sessionsDir = path.join(os.tmpdir(), 'studiov4-export-sessions'), videoDir } = {}) {
  return async function handleExportRoute(request, response) {
    const url = new URL(request.url, 'http://localhost');
    if (!url.pathname.startsWith('/api/export/mp4/')) return false;
    const route = url.pathname.slice('/api/export/mp4/'.length);
    try {
      if (request.method === 'POST' && route === 'session') {
        const body = JSON.parse((await readBody(request)).toString('utf8') || '{}');
        const id = clean(body.session_id) || Math.random().toString(16).slice(2, 14);
        await mkdir(path.join(sessionsDir, id, 'frames'), { recursive: true });
        await writeFile(path.join(sessionsDir, id, 'meta.json'), JSON.stringify({ session_id: id, fps: Math.max(1, Number(body.fps) || 24), width: body.width, height: body.height, total_frames: body.total_frames, duration: body.duration }));
        send(response, 200, { status: 'ready', session_id: id });
        return true;
      }
      if (request.method === 'POST' && route === 'frame') {
        const id = clean(request.headers['x-session-id']);
        const index = Number(request.headers['x-frame-index'] || 0);
        const bytes = await readBody(request);
        if (!id) { send(response, 400, { detail: 'Missing session_id in request.' }); return true; }
        if (!bytes.length) { send(response, 400, { detail: 'Empty frame data received.' }); return true; }
        const dir = path.join(sessionsDir, id, 'frames');
        if (!(await stat(dir).catch(() => null))) { send(response, 500, { detail: `Export session '${id}' not found or not initialized.` }); return true; }
        await writeFile(path.join(dir, `frame_${String(index).padStart(5, '0')}.jpg`), bytes);
        send(response, 200, { status: 'received', session_id: id, frame_index: index, size: bytes.length });
        return true;
      }
      if (request.method === 'POST' && route === 'finalize') {
        const raw = await readBody(request);
        let id; let filename; let audio = null;
        const type = request.headers['content-type'] || '';
        if (type.includes('multipart/form-data')) {
          const form = await new Response(raw, { headers: { 'content-type': type } }).formData();
          id = clean(form.get('session_id')); filename = form.get('filename');
          const file = form.get('audio');
          if (file && typeof file !== 'string') audio = Buffer.from(await file.arrayBuffer());
        } else {
          const body = JSON.parse(raw.toString('utf8') || '{}');
          id = clean(body.session_id); filename = body.filename;
          if (body.audio_data) audio = Buffer.from(String(body.audio_data).split(',').pop(), 'base64');
        }
        if (!id) { send(response, 400, { detail: 'Missing session_id in finalize request.' }); return true; }
        send(response, ...(await finalize({ sessionsDir, videoDir, id, filename, audio })));
        return true;
      }
      if (request.method === 'POST' && route.startsWith('cancel/')) {
        const id = clean(decodeURIComponent(route.slice(7)));
        await rm(path.join(sessionsDir, id), { recursive: true, force: true });
        send(response, 200, { status: 'cancelled', session_id: id });
        return true;
      }
      if (request.method === 'GET' && route.startsWith('download/')) {
        const name = clean(decodeURIComponent(route.slice(9)));
        const file = [name, `${name}.mp4`].map((n) => path.join(videoDir, n)).find(() => true);
        const candidates = [path.join(videoDir, name), path.join(videoDir, `${name}.mp4`)];
        for (const candidate of candidates) {
          const bytes = await readFile(candidate).catch(() => null);
          if (bytes) { response.writeHead(200, { 'Content-Type': 'video/mp4', 'Content-Length': bytes.length, 'Content-Disposition': `attachment; filename="${path.basename(candidate)}"` }); response.end(bytes); return true; }
        }
        void file;
        send(response, 404, { detail: `Exported video for '${name}' not found.` });
        return true;
      }
    } catch (error) {
      send(response, 500, { detail: error.message });
      return true;
    }
    send(response, 404, { detail: 'Not Found' });
    return true;
  };
}

async function finalize({ sessionsDir, videoDir, id, filename, audio }) {
  const session = path.join(sessionsDir, id);
  const frames = path.join(session, 'frames');
  const meta = JSON.parse(await readFile(path.join(session, 'meta.json'), 'utf8').catch(() => '{}'));
  const names = (await readdir(frames).catch(() => [])).filter((n) => /^frame_\d+\.jpg$/.test(n)).sort();
  if (!names.length) return [500, { detail: `No frames found for export session '${id}'.` }];
  const indices = names.map((n) => Number(/\d+/.exec(n)[0]));
  const hole = indices.findIndex((value, i) => value !== i);
  if (hole >= 0) return [500, { detail: `Export session '${id}' is missing frame frame_${String(hole).padStart(5, '0')}.jpg (${hole} of ${indices.at(-1) + 1} contiguous frames present). Aborting instead of producing a truncated video.` }];
  const fps = meta.fps || 24;
  let audioPath = null;
  if (audio && audio.length > 44) { audioPath = path.join(session, 'composite_audio.wav'); await writeFile(audioPath, audio); }
  let name = clean(filename) || `cornelius_export_${id}.mp4`;
  if (!/\.mp4$/i.test(name)) name += '.mp4';
  await mkdir(videoDir, { recursive: true });
  const out = path.join(videoDir, name);
  const args = ['-y', '-framerate', String(fps), '-start_number', '0', '-i', path.join(frames, 'frame_%05d.jpg')];
  if (audioPath) args.push('-i', audioPath, '-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-c:a', 'aac', '-b:a', '192k', '-shortest');
  else args.push('-vf', 'pad=ceil(iw/2)*2:ceil(ih/2)*2', '-c:v', 'libx264', '-pix_fmt', 'yuv420p');
  args.push('-movflags', '+faststart', out);
  const encoded = await run('ffmpeg', args);
  if (encoded.code === -1) return [500, { detail: 'FFmpeg executable not found in PATH or standard system directories.' }];
  if (encoded.code !== 0) return [500, { detail: `FFmpeg encoding failed: ${encoded.err.trim().slice(-400)}` }];
  const probe = await run('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-count_frames', '-show_entries', 'stream=nb_read_frames', '-of', 'csv=p=0', out]);
  const verified = probe.code === 0 ? Number(probe.out.trim()) : null;
  const info = await stat(out);
  await rm(session, { recursive: true, force: true });
  return [200, { status: 'completed', session_id: id, filename: name, filepath: out, size: info.size, fps, frames_encoded: names.length, frames_verified: verified, video_url: `/api/export/mp4/download/${name}` }];
}
