// Stock sounds for the dev server, shaped like v3's /api/audio/stock and
// /stock_audio/<file> (server/audio_streaming.py): the same ids, categories and urls,
// generated here instead of read from v3's folder so the repository carries no audio.
const RATE = 22050;

function wav(seconds, sample) {
  const n = Math.round(seconds * RATE);
  const data = Buffer.alloc(44 + n * 2);
  data.write('RIFF', 0); data.writeUInt32LE(36 + n * 2, 4); data.write('WAVEfmt ', 8);
  data.writeUInt32LE(16, 16); data.writeUInt16LE(1, 20); data.writeUInt16LE(1, 22); data.writeUInt32LE(RATE, 24);
  data.writeUInt32LE(RATE * 2, 28); data.writeUInt16LE(2, 32); data.writeUInt16LE(16, 34); data.write('data', 36); data.writeUInt32LE(n * 2, 40);
  let seed = 12345;
  const noise = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2147483648 - 1; };
  for (let i = 0; i < n; i += 1) {
    const t = i / RATE;
    const v = Math.max(-1, Math.min(1, sample(t, seconds, noise)));
    data.writeInt16LE(Math.round(v * 20000), 44 + i * 2);
  }
  return data;
}

const env = (t, total, attack = 0.01) => Math.min(1, t / attack) * Math.max(0, 1 - t / total);
const SOUNDS = {
  sfx_whoosh: { name: 'Whoosh Swish', category: 'sfx', seconds: 0.65, make: (t, d, noise) => noise() * Math.sin(Math.PI * t / d) * 0.6 },
  sfx_impact: { name: 'Comic Impact Thud', category: 'sfx', seconds: 0.5, make: (t, d) => Math.sin(2 * Math.PI * (90 - 60 * t) * t) * env(t, d) * 1.2 },
  sfx_pop: { name: 'Bubble Pop', category: 'sfx', seconds: 0.12, make: (t, d) => Math.sin(2 * Math.PI * (600 + 3000 * t) * t) * env(t, d, 0.002) },
  sfx_boing: { name: 'Cartoon Boing Spring', category: 'sfx', seconds: 0.75, make: (t, d) => Math.sin(2 * Math.PI * (220 + 80 * Math.sin(30 * t)) * t) * env(t, d) },
  sfx_chime: { name: 'Harmonic Bell Chime', category: 'sfx', seconds: 1.4, make: (t, d) => (Math.sin(2 * Math.PI * 880 * t) + 0.5 * Math.sin(2 * Math.PI * 1320 * t)) * env(t, d, 0.003) * 0.6 },
  bgm_lofi_loop: { name: 'Lo-Fi Chill Groove (85 BPM)', category: 'bgm', seconds: 4, make: (t) => ((Math.sin(2 * Math.PI * 110 * t) * 0.4 + Math.sin(2 * Math.PI * 165 * t) * 0.25) * (0.6 + 0.4 * Math.sin(2 * Math.PI * (85 / 60) * t))) * 0.7 },
};

const cache = new Map();
const file = (id) => { if (!cache.has(id)) cache.set(id, wav(SOUNDS[id].seconds, SOUNDS[id].make)); return cache.get(id); };

/** @returns true when the request was a stock-audio request (and has been answered) */
export function handleStockAudio(request, response) {
  const url = new URL(request.url, 'http://localhost');
  if (request.method === 'GET' && url.pathname === '/api/audio/stock') {
    const stock = Object.entries(SOUNDS).map(([id, s]) => ({ id, name: s.name, category: s.category, filename: `${id}.wav`, url: `/stock_audio/${id}.wav`, duration: s.seconds, size: 44 + Math.round(s.seconds * RATE) * 2 }));
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ stock }));
    return true;
  }
  const match = /^\/stock_audio\/([a-z0-9_]+)\.wav$/.exec(url.pathname);
  if (match && ['GET', 'HEAD'].includes(request.method)) {
    if (!SOUNDS[match[1]]) { response.writeHead(404, { 'Content-Type': 'application/json' }); response.end('{"detail":"Not Found"}'); return true; }
    const body = file(match[1]);
    response.writeHead(200, { 'Content-Type': 'audio/wav', 'Content-Length': body.length });
    response.end(request.method === 'HEAD' ? undefined : body);
    return true;
  }
  return false;
}
