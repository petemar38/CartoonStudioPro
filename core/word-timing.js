// Word-level timing for gesture sync.
//
// The speech server returns Rhubarb mouth cues (viseme spans) but no word
// timestamps, so word times are estimated: words are spread over the voiced
// spans of the cue track ("X" cues are silence) in proportion to their
// length, and punctuation pauses are matched to silent gaps when the counts
// line up. If a response does carry `words: [{ word, start, end }]`, those
// are used as they are.

const VOWELS = 'aeiouyàáâäãåæèéêëìíîïòóôöõøùúûüœ';
const MIN_GAP = 0.06;          // silences shorter than this are treated as part of speech

/** Words of a text with character offsets. `norm` is the comparison form ("Don't," -> "dont"). */
export function tokenizeWords(text) {
  const words = [];
  const pattern = /[\p{L}\p{N}][\p{L}\p{N}'\u2019-]*/gu;
  let match;
  while ((match = pattern.exec(String(text)))) {
    const norm = normalizeWord(match[0]);
    if (norm) words.push({ text: match[0], norm, start: match.index, end: match.index + match[0].length });
  }
  return words;
}

export function normalizeWord(word) {
  return String(word).toLowerCase().normalize('NFKD').replace(/[^\p{L}\p{N}]/gu, '');
}

/**
 * Index of the n-th occurrence (1-based) of a word or phrase in tokenised text, or -1.
 * A phrase matches at its first word.
 */
export function findAnchor(words, phrase, n = 1) {
  const wanted = tokenizeWords(phrase).map((word) => word.norm);
  if (!wanted.length) return -1;
  let seen = 0;
  for (let i = 0; i + wanted.length <= words.length; i += 1) {
    let ok = true;
    for (let k = 0; k < wanted.length; k += 1) if (words[i + k].norm !== wanted[k]) { ok = false; break; }
    if (ok && (seen += 1) === n) return i;
  }
  // Fall back to a prefix match on single words ("know" ~ "knowing").
  if (wanted.length === 1 && wanted[0].length >= 3) {
    seen = 0;
    for (let i = 0; i < words.length; i += 1) if (words[i].norm.startsWith(wanted[0]) && (seen += 1) === n) return i;
  }
  return -1;
}

function wordWeight(norm) {
  let weight = 0;
  for (const c of norm) weight += VOWELS.includes(c) ? 0.105 : (c >= '0' && c <= '9' ? 0.22 : 0.065);
  return Math.max(0.08, weight);
}

/** Voiced spans of a mouth-cue track. */
export function voicedSpans(cues, duration) {
  const spans = [];
  for (const cue of Array.isArray(cues) ? cues : []) {
    const start = Number(cue?.start); const end = Number(cue?.end);
    if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) continue;
    if (String(cue.value || 'X').toUpperCase() === 'X') continue;
    const last = spans[spans.length - 1];
    if (last && start - last.end < MIN_GAP) last.end = Math.max(last.end, end);
    else spans.push({ start, end });
  }
  if (!spans.length && duration > 0) spans.push({ start: Math.min(0.08, duration * 0.1), end: Math.max(duration - 0.1, duration * 0.9) });
  return spans;
}

function spread(words, weights, from, to, spans, out) {
  // Lay words[from..to) over the given spans, in proportion to their weights.
  const gap = 0.03;
  let total = 0;
  for (let i = from; i < to; i += 1) total += weights[i] + (i > from ? gap : 0);
  const voiced = spans.reduce((sum, span) => sum + (span.end - span.start), 0);
  if (total <= 0 || voiced <= 0) return;
  const at = (fraction) => {
    let remaining = fraction * voiced;
    for (const span of spans) {
      const length = span.end - span.start;
      if (remaining <= length) return span.start + remaining;
      remaining -= length;
    }
    return spans[spans.length - 1].end;
  };
  let cursor = 0;
  for (let i = from; i < to; i += 1) {
    if (i > from) cursor += gap;
    const start = at(cursor / total);
    cursor += weights[i];
    out[i] = { ...words[i], time: start, endTime: Math.max(start + 0.02, at(cursor / total)) };
  }
}

/**
 * Estimate when each word of `text` is spoken.
 * @returns words (see tokenizeWords) with `time` and `endTime` in seconds, plus `exact: boolean`
 */
export function estimateWordTimings(text, cues, duration, serverWords = null) {
  const words = tokenizeWords(text);
  if (!words.length) return [];
  if (Array.isArray(serverWords) && serverWords.length) {
    const timed = serverWords.map((entry) => ({ norm: normalizeWord(entry.word ?? entry.text ?? ''), start: Number(entry.start), end: Number(entry.end) }))
      .filter((entry) => entry.norm && Number.isFinite(entry.start) && Number.isFinite(entry.end));
    // Accept only if the server's words line up with ours one-to-one.
    if (timed.length === words.length && timed.every((entry, i) => entry.norm === words[i].norm)) {
      return words.map((word, i) => ({ ...word, time: timed[i].start, endTime: Math.max(timed[i].end, timed[i].start + 0.02), exact: true }));
    }
  }
  const total = Math.max(0, Number(duration) || 0);
  const spans = voicedSpans(cues, total);
  if (!spans.length) return words.map((word, i) => ({ ...word, time: 0, endTime: 0, exact: false, index: i }));
  const weights = words.map((word) => wordWeight(word.norm));
  const out = new Array(words.length);

  // More voiced spans than words cannot be told apart: merge across the smallest gaps.
  const merged = spans.map((span) => ({ ...span }));
  while (merged.length > words.length) {
    let best = 1;
    for (let k = 2; k < merged.length; k += 1) if (merged[k].start - merged[k - 1].end < merged[best].start - merged[best - 1].end) best = k;
    merged[best - 1].end = merged[best].end;
    merged.splice(best, 1);
  }

  // Partition the words into one contiguous group per voiced span so that each
  // group's expected length matches its span (dynamic programme). A pause in
  // the audio then lands between the right two words instead of drifting.
  const n = words.length; const m = merged.length;
  const prefix = [0];
  for (let i = 0; i < n; i += 1) prefix.push(prefix[i] + weights[i] + (i > 0 ? 0.03 : 0));
  const voiced = merged.reduce((sum, span) => sum + (span.end - span.start), 0);
  const rate = voiced / prefix[n];
  const cost = (j, a, b) => { const d = (merged[j].end - merged[j].start) - rate * (prefix[b] - prefix[a]); return d * d; };
  const dp = Array.from({ length: m + 1 }, () => new Float64Array(n + 1).fill(Infinity));
  const from = Array.from({ length: m + 1 }, () => new Int32Array(n + 1).fill(-1));
  dp[0][0] = 0;
  for (let j = 1; j <= m; j += 1) {
    for (let i = j; i <= n - (m - j); i += 1) {
      for (let a = j - 1; a < i; a += 1) {
        if (dp[j - 1][a] === Infinity) continue;
        const value = dp[j - 1][a] + cost(j - 1, a, i);
        if (value < dp[j][i]) { dp[j][i] = value; from[j][i] = a; }
      }
    }
  }
  let end = n;
  for (let j = m; j >= 1; j -= 1) {
    const begin = from[j][end];
    spread(words, weights, begin, end, [merged[j - 1]], out);
    end = begin;
  }
  return out.map((word) => ({ ...word, exact: false }));
}
