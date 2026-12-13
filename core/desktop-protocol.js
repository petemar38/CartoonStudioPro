// The "act" key of a beat: what Cornelius does on the desktop.
//
//   { "say": "Out of my way.", "act": { "do": "push", "window": "Notes", "by": 300 } }
//   { "act": [ { "do": "climb", "window": 1 }, { "do": "sit" } ] }
//   { "say": "Up here.", "act": "sit" }
//
// Like the rest of the protocol (core/protocol.js) this is forgiving about how
// a small model writes things and strict about telling: whatever is dropped,
// clamped or reinterpreted ends up in `warnings`.
import { ACTS, ACT_VERBS, ACT_ALIASES, ACT_LIMITS, PLACES, SEATS } from './desktop-spec.js';

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const slug = (value) => String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

const KEYS = {
  do: ['do', 'act', 'action', 'verb', 'type', 'name', 'command'],
  window: ['window', 'win', 'target', 'on', 'onto', 'title', 'app', 'object', 'what'],
  by: ['by', 'dx', 'distance', 'px', 'pixels', 'amount'],
  to: ['to', 'x', 'toward', 'towards', 'place', 'where', 'position'],
  direction: ['direction', 'dir'],
  side: ['side', 'edge', 'from'],
  at: ['at', 'seat', 'spot'],
  speed: ['speed', 'pace'],
};
const ALL_KEYS = new Set(Object.values(KEYS).flat());

function pick(object, names) {
  for (const name of names) if (object[name] !== undefined && object[name] !== null) return object[name];
  return undefined;
}

function number(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'string') {
    const match = value.trim().match(/^[-+]?(?:\d+\.?\d*|\.\d+)/);
    return match ? Number(match[0]) : NaN;
  }
  return NaN;
}

/** The verb a word stands for, or null. */
export function actVerb(word) {
  if (typeof word !== 'string') return null;
  const name = slug(word);
  if (ACT_VERBS.includes(name)) return name;
  return ACT_ALIASES[name] || null;
}

const sideOf = (value) => ({ left: 'left', l: 'left', right: 'right', r: 'right' }[slug(value)] || null);

function normalizeAct(raw, label, warnings) {
  let source = raw;
  // "sit", "climb demo"
  if (typeof source === 'string') {
    const words = source.trim().split(/\s+/);
    source = { do: words[0], window: words.length > 1 ? words.slice(1).join(' ') : undefined };
  }
  if (!isObject(source)) { warnings.push(`${label}: not an act; ignored.`); return null; }
  // { "push": { "window": "Notes", "by": 300 } }, { "walk": "left" }, { "sit": true }
  if (pick(source, KEYS.do) === undefined) {
    const key = Object.keys(source).find((name) => actVerb(name));
    if (key) {
      const value = source[key];
      const verb = actVerb(key);
      if (isObject(value)) source = { ...value, do: verb };
      else if (value === true || value === null || value === '') source = { do: verb };
      else if (verb === 'walk') source = { do: verb, to: value };
      else if ((verb === 'push' || verb === 'pull') && Number.isFinite(number(value))) source = { do: verb, by: value };
      else source = { do: verb, window: value };
    }
  }
  const word = pick(source, KEYS.do);
  const verb = actVerb(word);
  if (!verb) { warnings.push(`${label}: unknown act ${JSON.stringify(word ?? null)}; ignored.`); return null; }
  const allowed = ACTS[verb].params;
  const act = { do: verb };

  let reference = pick(source, KEYS.window);
  let to = pick(source, KEYS.to);
  if (isObject(to)) {                                   // "to": { "window": "Notes", "side": "left" }
    reference = reference ?? pick(to, KEYS.window);
    if (to.side !== undefined && source.side === undefined) source = { ...source, side: to.side };
    to = pick(to, ['x', 'place']);
  }
  // "to": "Notes" (not a place, not a number) names a window.
  if (typeof to === 'string' && !(slug(to) in PLACES) && !Number.isFinite(number(to)) && !sideOf(to)) {
    if (reference === undefined) reference = to;
    to = undefined;
  }
  if (isObject(reference)) reference = reference.id ?? reference.title ?? reference.name ?? reference.index;
  if (reference !== undefined) {
    if (typeof reference === 'string' || typeof reference === 'number') {
      if (allowed.includes('window')) act.window = typeof reference === 'number' ? reference : reference.trim().slice(0, 80);
      else warnings.push(`${label}: "${verb}" does not take a window; ignored.`);
    } else warnings.push(`${label}: could not read which window is meant.`);
  }

  const direction = pick(source, KEYS.direction);
  let by = pick(source, KEYS.by);
  if (typeof by === 'string' && sideOf(by) && !Number.isFinite(number(by))) { to = to ?? by; by = undefined; }    // "by": "left"
  if (by !== undefined) {
    let value = number(by);
    if (!Number.isFinite(value)) warnings.push(`${label}: "by" needs a number of pixels, got ${JSON.stringify(by)}.`);
    else if (!allowed.includes('by')) warnings.push(`${label}: "${verb}" does not take "by"; ignored.`);
    else {
      if (direction !== undefined && sideOf(direction)) value = Math.abs(value) * (sideOf(direction) === 'left' ? -1 : 1);
      if (Math.abs(value) > ACT_LIMITS.by) { warnings.push(`${label}: by ${value} is more than ${ACT_LIMITS.by} pixels; clamped.`); value = clamp(value, -ACT_LIMITS.by, ACT_LIMITS.by); }
      act.by = value;
    }
  } else if (direction !== undefined && sideOf(direction) && to === undefined) to = sideOf(direction);

  if (to !== undefined && act.by === undefined) {
    if (!allowed.includes('to')) warnings.push(`${label}: "${verb}" does not take "to"; ignored.`);
    else if (typeof to === 'string' && (slug(to) in PLACES || sideOf(to))) act.to = slug(to) in PLACES ? slug(to) : sideOf(to);
    else if (Number.isFinite(number(to))) act.to = number(to);
    else warnings.push(`${label}: could not read where "to" is.`);
  }

  const side = pick(source, KEYS.side);
  if (side !== undefined) {
    if (!allowed.includes('side')) { if (allowed.includes('at') && source.at === undefined) source = { ...source, at: side }; else warnings.push(`${label}: "${verb}" does not take "side"; ignored.`); }
    else if (sideOf(side)) act.side = sideOf(side);
    else warnings.push(`${label}: side must be "left" or "right".`);
  }
  const at = pick(source, KEYS.at);
  if (at !== undefined) {
    const name = typeof at === 'string' ? (sideOf(at) || slug(at)) : '';
    if (!allowed.includes('at')) warnings.push(`${label}: "${verb}" does not take "at"; ignored.`);
    else if (name in SEATS) act.at = name === 'centre' || name === 'middle' ? 'center' : name;
    else warnings.push(`${label}: "at" must be left, center or right.`);
  }
  const speed = pick(source, KEYS.speed);
  if (speed !== undefined) {
    const named = { slow: 0.6, slowly: 0.6, normal: 1, fast: 1.5, quick: 1.5, quickly: 1.5, run: 1.8 }[typeof speed === 'string' ? slug(speed) : ''];
    const value = named ?? number(speed);
    if (!allowed.includes('speed')) warnings.push(`${label}: "${verb}" does not take "speed"; ignored.`);
    else if (!Number.isFinite(value)) warnings.push(`${label}: speed needs a number.`);
    else act.speed = clamp(value, ACT_LIMITS.speed[0], ACT_LIMITS.speed[1]);
  }
  if (word !== undefined && typeof word === 'string' && ['run'].includes(slug(word)) && act.speed === undefined) act.speed = 1.6;
  for (const key of Object.keys(source)) {
    if (!ALL_KEYS.has(key) && !actVerb(key)) warnings.push(`${label}: "${verb}" has no "${key}"; ignored.`);
  }
  return act;
}

/**
 * Normalise the value of a beat's "act" key into a list of acts:
 *   { do, window?, by?, to?, side?, at?, speed? }
 * @param warnings array that explanations are appended to
 */
export function normalizeActs(raw, warnings = []) {
  if (raw === undefined || raw === null || raw === false) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const acts = [];
  list.slice(0, ACT_LIMITS.perBeat).forEach((entry, index) => {
    const act = normalizeAct(entry, list.length > 1 ? `act ${index + 1}` : 'act', warnings);
    if (act) acts.push(act);
  });
  if (list.length > ACT_LIMITS.perBeat) warnings.push(`only the first ${ACT_LIMITS.perBeat} acts of a beat are used.`);
  return acts;
}

/** Keys of a beat that carry acts. */
export const ACT_BEAT_KEYS = Object.freeze(['act', 'acts', 'action', 'do', 'desktop']);
