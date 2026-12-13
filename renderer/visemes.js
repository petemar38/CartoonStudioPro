import { tokenizeWords } from '../core/word-timing.js';

export const VALID_VISEMES = Object.freeze(['X', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H']);

export const VISEME_WEIGHT_TABLE = Object.freeze({
  X: { jawOpen: 0, mouthOpen: 0 },
  A: { jawOpen: 0.05, mouthOpen: 0.05 },
  B: { jawOpen: 0.25, mouthOpen: 0.2 },
  C: { jawOpen: 0.45, mouthOpen: 0.4 },
  D: { jawOpen: 0.85, mouthOpen: 0.85 },
  E: { jawOpen: 0.55, mouthOpen: 0.55 },
  F: { jawOpen: 0.25, mouthOpen: 0.25 },
  G: { jawOpen: 0.2, mouthOpen: 0.2 },
  H: { jawOpen: 0.35, mouthOpen: 0.35 },
});

export function clamp(value, min = 0, max = 1) {
  return Math.min(max, Math.max(min, value));
}

export function normalizeMouthCues(cues, duration) {
  const total = Math.max(0, Number(duration) || 0);
  if (!Array.isArray(cues) || cues.length === 0) {
    return [{ start: 0, end: total, value: 'X' }];
  }

  const cleaned = cues
    .map((cue) => ({
      start: clamp(Number(cue?.start) || 0, 0, total),
      end: clamp(Number(cue?.end) || 0, 0, total),
      value: String(cue?.value || 'X').toUpperCase(),
    }))
    .filter((cue) => cue.end > cue.start && VALID_VISEMES.includes(cue.value))
    .sort((a, b) => a.start - b.start);

  if (cleaned.length === 0) return [{ start: 0, end: total, value: 'X' }];
  const result = [];
  let cursor = 0;
  for (const cue of cleaned) {
    const start = Math.max(cursor, cue.start);
    if (start > cursor) result.push({ start: cursor, end: start, value: 'X' });
    if (cue.end > start) result.push({ start, end: cue.end, value: cue.value });
    cursor = Math.max(cursor, cue.end);
  }
  if (cursor < total) result.push({ start: cursor, end: total, value: 'X' });
  return result;
}

export function visemeAtTime(cues, time) {
  if (!Array.isArray(cues) || cues.length === 0 || time < 0) return 'X';
  let low = 0;
  let high = cues.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const cue = cues[middle];
    if (time < cue.start) high = middle - 1;
    else if (time >= cue.end) low = middle + 1;
    else return cue.value;
  }
  return 'X';
}

const LETTER_VISEMES = Object.freeze({
  a: 'D', b: 'A', c: 'B', d: 'B', e: 'C', f: 'G', g: 'B', h: 'H',
  i: 'C', j: 'B', k: 'B', l: 'H', m: 'A', n: 'B', o: 'E', p: 'A',
  q: 'B', r: 'F', s: 'B', t: 'B', u: 'F', v: 'G', w: 'F', x: 'B',
  y: 'C', z: 'B',
});

/**
 * Offline, deterministic stand-in for the speech server: Rhubarb-shaped mouth
 * cues plus exact word timings (the timings come from the same per-character
 * clock that produces the cues), so word-synced gestures can be tested with no
 * server running.
 * @returns { cues, duration, words: [{ word, start, end }] }
 */
export function createProceduralSpeech(text, rate = 1) {
  const source = String(text || 'Hello from Cornelius.').trim();
  const speed = clamp(Number(rate) || 1, 0.5, 2.5);
  const lower = source.toLowerCase();
  const cues = [];
  const charStart = new Float64Array(lower.length + 1);
  let time = 0;
  const push = (value, duration) => {
    const scaled = duration / speed;
    const previous = cues[cues.length - 1];
    if (previous?.value === value) previous.end = time + scaled;
    else cues.push({ start: time, end: time + scaled, value });
    time += scaled;
  };

  push('X', 0.12);
  for (let i = 0; i < lower.length; i += 1) {
    const character = lower[i];
    charStart[i] = time;
    if (/[.!?]/.test(character)) push('X', 0.24);
    else if (/[,;:]/.test(character)) push('X', 0.14);
    else if (/\s/.test(character)) push('X', 0.075);
    else {
      const viseme = LETTER_VISEMES[character] || 'B';
      const vowel = 'aeiou'.includes(character);
      push(viseme, vowel ? 0.105 : 0.065);
    }
  }
  charStart[lower.length] = time;
  push('X', 0.28);
  const words = lower.length === source.length
    ? tokenizeWords(source).map((word) => ({ word: word.text, start: charStart[word.start], end: charStart[word.end] }))
    : [];
  return { cues, duration: time, words };
}

/** Offline, deterministic Rhubarb-shaped cues for the no-server demo. */
export function createProceduralCues(text, rate = 1) {
  return createProceduralSpeech(text, rate).cues;
}

export function expressionForText(text) {
  const value = String(text || '').toLowerCase();
  if (/!|\bwow\b|\bamazing\b|\breally\b/.test(value)) return 'surprised';
  if (/[?]|\bwhy\b|\bhow\b|\bwhat\b|\bcurious\b|\bwonder\b/.test(value)) return 'curious';
  if (/\bthink\b|\bfocus\b|\bwork\b|\banaly[sz]e\b/.test(value)) return 'focused';
  if (/\bbut\b|\bhowever\b|\bnot sure\b|\bdoubt\b/.test(value)) return 'skeptical';
  return 'neutral';
}
