// Puppet performance protocol: validates and normalises what the LLM sends.
//
// A performance is a list of beats. A beat says something and/or moves parts:
//
//   { "say": "I don't know, man.",
//     "face": "skeptical",
//     "motions": [
//       { "part": "shoulders", "raise": 25, "on": "know" },
//       { "part": "hand_r", "reach": "nose", "at": 0.4, "hold": "beat" } ] }
//
// On the desktop a beat may also carry an act (core/desktop-protocol.js):
//
//   { "say": "Out of my way.", "act": { "do": "push", "window": "Notes", "by": 300 } }
//
// Input from small local models is messy, so normalisation is forgiving
// (aliases, strings for numbers, single objects for arrays) but never guesses
// silently: everything dropped or clamped is reported in `warnings`.
import {
  CHANNELS, CHANNEL_INDEX, PARTS, PAIRED_PARTS, REACH_TARGETS, REACH_TARGET_IDS, EXPRESSIONS, EASES, CONTACTS, PROTOCOL_VERSION,
} from './puppet-spec.js';
import { normalizeActs, ACT_BEAT_KEYS } from './desktop-protocol.js';

export const LIMITS = Object.freeze({
  beats: 64, motionsPerBeat: 64, sayLength: 2000, at: 120, dur: [0.05, 10], hold: 120, back: [0.05, 10], repeat: 12, wait: 30,
});
export const DEFAULT_HOLD = Object.freeze({ move: 0.6, reach: 1.0, face: 'beat' });

const BEAT_KEYS = { say: ['say', 'text', 'speak', 'speech', 'says', 'utterance', 'line'], motions: ['motions', 'motion', 'moves', 'move', 'actions', 'gestures', 'gesture', 'pose'], face: ['face', 'expression', 'emotion', 'mood'], wait: ['wait', 'pause'], reset: ['reset'], act: ACT_BEAT_KEYS };
const TIMING_KEYS = new Set(['at', 't', 'time', 'start', 'on', 'word', 'when', 'dur', 'duration', 'hold', 'back', 'release_time', 'return', 'ease', 'easing', 'repeat', 'times', 'count', 'alt', 'alternate', 'mirror', 'offset', 'n']);
const META_KEYS = new Set(['part', 'parts', 'joint', 'limb', 'contact', 'gap', 'release', 'rest', 'side']);

const PART_ALIASES = {
  spine: 'torso', chest: 'torso', waist: 'torso', back: 'torso', trunk: 'torso', pelvis: 'hips', hip: 'hips', gaze: 'eyes', eye: 'eyes',
  forearm: 'elbow', forearms: 'elbows', fore_arm: 'elbow', lower_arm: 'elbow', upperarm: 'arm', upperarms: 'arms', upper_arm: 'arm', up_leg: 'leg', upleg: 'leg', finger: 'hand', fingers: 'hands', thigh: 'leg', thighs: 'legs',
  shin: 'knee', shins: 'knees', ankle: 'foot', ankles: 'feet', clavicle: 'shoulder', clavicles: 'shoulders', all: 'all', everything: 'all', whole: 'all',
};

/** Per-part DOF aliases -> canonical DOF. */
const DOF_ALIASES = {
  head: { yaw: 'turn', rotate: 'turn', look: 'turn', pitch: 'nod', roll: 'tilt', lean: 'tilt' },
  neck: { yaw: 'turn', rotate: 'turn', pitch: 'nod', roll: 'tilt' },
  torso: { twist: 'turn', yaw: 'turn', rotate: 'turn', pitch: 'bend', forward: 'bend', bow: 'bend', side: 'lean', roll: 'lean', tilt: 'lean', sway: 'lean' },
  hips: { twist: 'turn', yaw: 'turn', rotate: 'turn', pitch: 'bend', tilt: 'bend', forward: 'z', side: 'lean', roll: 'lean', shift: 'x', sway: 'x', height: 'y', up: 'y' },
  body: { yaw: 'turn', rotate: 'turn', twist: 'turn', spin: 'turn' },
  shoulder: { shrug: 'raise', up: 'raise', lift: 'raise', elevate: 'raise', front: 'forward', roll: 'forward' },
  arm: { front: 'forward', flex: 'forward', raise: 'forward', lift: 'forward', up: 'forward', side: 'out', abduct: 'out', sideways: 'out', rotate: 'twist', roll: 'twist' },
  elbow: { flex: 'bend', fold: 'bend' },
  wrist: { flex: 'bend', deviate: 'side', rotate: 'twist', roll: 'twist', turn: 'twist' },
  hand: { close: 'curl', grip: 'curl', fist: 'curl', fingers: 'curl' },
  leg: { front: 'forward', raise: 'forward', lift: 'forward', kick: 'forward', side: 'out', rotate: 'twist' },
  knee: { flex: 'bend' },
  foot: { flex: 'bend', point: 'bend', rotate: 'turn' },
  eyes: { h: 'x', horizontal: 'x', look_x: 'x', v: 'y', vertical: 'y', look_y: 'y', close: 'closed', shut: 'closed' },
};

/** Direction words accepted instead of a number, per canonical channel suffix. */
const DIRECTION_VALUES = {
  'head.turn': { left: 35, right: -35, center: 0, forward: 0 }, 'head.nod': { down: 20, up: -20, level: 0 }, 'head.tilt': { left: 18, right: -18, none: 0 },
  'torso.turn': { left: 25, right: -25 }, 'torso.bend': { forward: 25, back: -12 }, 'torso.lean': { left: 15, right: -15 },
  'body.turn': { left: 60, right: -60, around: 180, back: 180, front: 0 },
};
const GAZE_WORDS = { left: [0.8, 0], right: [-0.8, 0], up: [0, 0.8], down: [0, -0.8], center: [0, 0], centre: [0, 0], camera: [0, 0], forward: [0, 0], 'up-left': [0.6, 0.6], 'up-right': [-0.6, 0.6], 'down-left': [0.6, -0.6], 'down-right': [-0.6, -0.6] };

const REACH_ALIASES = {
  head: 'head_top', hair: 'head_top', scalp: 'head_top', top_of_head: 'head_top', face: 'nose', lips: 'mouth', jaw: 'chin', brow: 'forehead', temple: 'forehead',
  // This character's neck is hidden between a large head and the shoulders; a hand cannot get in there.
  nape: 'back_of_head', neck: 'back_of_head', back_of_neck: 'back_of_head', throat: 'chin', collar: 'chest', stomach: 'belly', tummy: 'belly', gut: 'belly', sternum: 'chest', breast: 'chest',
  bicep: 'upperarm', biceps: 'upperarm', upper_arm: 'upperarm', waist: 'hip', hips: 'hip', side: 'ribs', rib: 'ribs', cross: 'ribs', crossed: 'ribs', fold: 'ribs',
  leg: 'thigh', pocket: 'hip', ears: 'ear', cheeks: 'cheek', shoulders: 'shoulder', elbows: 'elbow', wrists: 'wrist', hands: 'hand', thighs: 'thigh',
};
/** Sided targets that default to the hand's own side; all others default to the opposite side. */
const SAME_SIDE_TARGETS = new Set(['ear', 'cheek', 'hip', 'thigh']);
const TARGET_BY_ID = Object.fromEntries(REACH_TARGETS.map((target) => [target.id, target]));

const isObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value);
const slug = (value) => String(value).trim().toLowerCase().replace(/[\s-]+/g, '_');

function pick(object, names) {
  for (const name of names) if (object[name] !== undefined && object[name] !== null) return object[name];
  return undefined;
}

/** Number from a number or a string like "30", "30deg", "0.5s". */
export function toNumber(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : NaN;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'string') {
    const match = value.trim().match(/^[-+]?(?:\d+\.?\d*|\.\d+)(?:e[-+]?\d+)?/i);
    return match ? Number(match[0]) : NaN;
  }
  return NaN;
}

const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/** "left_arm", "armL", "arm_left", "l_arm", "right hand" ... -> { part, side } (side: 'l' | 'r' | 'both' | null). */
export function parsePart(raw) {
  let text = String(raw).trim().replace(/([a-z])([A-Z])/g, '$1_$2').toLowerCase().replace(/[\s.-]+/g, '_');
  let side = null;
  const take = (pattern, value) => { if (pattern.test(text)) { text = text.replace(pattern, '').replace(/^_+|_+$/g, '').replace(/__+/g, '_'); side = value; return true; } return false; };
  take(/(^|_)(left|lft)(_|$)/, 'l') || take(/(^|_)(right|rgt)(_|$)/, 'r') || take(/(^|_)both(_|$)/, 'both')
    || take(/_l$/, 'l') || take(/_r$/, 'r') || take(/^l_/, 'l') || take(/^r_/, 'r');
  if (PART_ALIASES[text]) text = PART_ALIASES[text];
  if (PAIRED_PARTS[text]) return { part: PAIRED_PARTS[text], side: side || 'both' };
  if (text === 'all') return { part: 'all', side: null };
  const paired = Object.values(PAIRED_PARTS).includes(text);
  if (paired) return { part: text, side: side || 'both' };
  if (PARTS[text]) return { part: text, side: null };
  return null;
}

function parseTiming(source, warnings, label) {
  const timing = { at: { t: 0 }, dur: null, hold: undefined, back: null, ease: 'smooth', repeat: 1, alt: false };
  const on = pick(source, ['on', 'word', 'when']);
  const at = pick(source, ['at', 't', 'time', 'start']);
  if (on !== undefined && on !== '') {
    if (isObject(on)) {
      const word = pick(on, ['word', 'text', 'phrase']);
      if (typeof word === 'string' && word.trim()) timing.at = { word: word.trim(), n: Math.max(1, Math.round(toNumber(pick(on, ['n', 'nth', 'occurrence'])) || 1)), offset: clamp(toNumber(on.offset) || 0, -5, 5) };
      else warnings.push(`${label}: "on" has no word; starting at 0.`);
    } else if (typeof on === 'string' || typeof on === 'number') {
      timing.at = { word: String(on).trim(), n: Math.max(1, Math.round(toNumber(source.n) || 1)), offset: clamp(toNumber(source.offset) || 0, -5, 5) };
    }
  } else if (at !== undefined) {
    const value = toNumber(at);
    if (Number.isFinite(value)) timing.at = { t: clamp(value, 0, LIMITS.at) };
    else if (typeof at === 'string' && at.trim()) timing.at = { word: at.trim(), n: 1, offset: 0 };   // "at": "know"
    else warnings.push(`${label}: could not read "at"; starting at 0.`);
  }
  const dur = toNumber(pick(source, ['dur', 'duration']));
  if (Number.isFinite(dur)) timing.dur = clamp(dur, LIMITS.dur[0], LIMITS.dur[1]);
  const hold = source.hold;
  if (hold === true || hold === 'keep' || hold === 'forever' || hold === 'stay') timing.hold = 'keep';
  else if (hold === 'beat' || hold === 'sentence' || hold === 'speech') timing.hold = 'beat';
  else if (hold !== undefined && hold !== null && hold !== false) {
    const value = toNumber(hold);
    if (Number.isFinite(value)) timing.hold = clamp(value, 0, LIMITS.hold);
    else warnings.push(`${label}: unknown hold "${hold}"; using the default.`);
  } else if (hold === false) timing.hold = 0;
  const back = toNumber(pick(source, ['back', 'release_time', 'return']));
  if (Number.isFinite(back)) timing.back = clamp(back, LIMITS.back[0], LIMITS.back[1]);
  const ease = pick(source, ['ease', 'easing']);
  if (ease !== undefined) {
    const name = slug(ease);
    const mapped = { ease: 'smooth', inout: 'smooth', in_out: 'smooth', minjerk: 'smooth', fast: 'snap', out: 'snap', overshoot: 'bounce', spring: 'bounce', back: 'bounce' }[name] || name;
    if (EASES.includes(mapped)) timing.ease = mapped; else warnings.push(`${label}: unknown ease "${ease}"; using smooth.`);
  }
  const repeat = toNumber(pick(source, ['repeat', 'times', 'count']));
  if (Number.isFinite(repeat)) timing.repeat = clamp(Math.round(repeat), 1, LIMITS.repeat);
  timing.alt = Boolean(pick(source, ['alt', 'alternate', 'mirror']));
  return timing;
}

function resolveReachTarget(raw, side, warnings, label) {
  if (Array.isArray(raw) && raw.length >= 3) raw = { x: raw[0], y: raw[1], z: raw[2] };
  if (isObject(raw)) {
    const x = toNumber(raw.x); const y = toNumber(raw.y); const z = toNumber(raw.z);
    if ([x, y, z].every(Number.isFinite)) return { point: { x: clamp(x, -0.6, 0.6), y: clamp(y, 0, 1.2), z: clamp(z, -0.4, 0.6) } };
    if (typeof raw.landmark === 'string') raw = raw.landmark; else if (typeof raw.target === 'string') raw = raw.target;
    else { warnings.push(`${label}: reach point needs numeric x, y and z.`); return null; }
  }
  if (typeof raw !== 'string') { warnings.push(`${label}: reach target must be a name or {x,y,z}.`); return null; }
  let text = slug(raw);
  let targetSide = null;
  const sideMatch = text.match(/^(left|right|l|r)_(.+)$/) || text.match(/^(.+)_(left|right|l|r)$/);
  if (sideMatch) {
    const [a, b] = [sideMatch[1], sideMatch[2]];
    const isSide = (token) => ['left', 'right', 'l', 'r'].includes(token);
    targetSide = (isSide(a) ? a : b)[0];
    text = isSide(a) ? b : a;
  }
  const opposite = /^(opposite|other)_/.test(text);
  const same = /^(own|same)_/.test(text);
  text = text.replace(/^(opposite|other|own|same)_/, '');
  text = REACH_ALIASES[text] || text;
  const target = TARGET_BY_ID[text];
  if (!target) { warnings.push(`${label}: unknown reach target "${raw}".`); return null; }
  if (!target.sided) return { landmark: target.id };
  const other = side === 'l' ? 'r' : 'l';
  if (!targetSide) targetSide = opposite ? other : same ? side : (SAME_SIDE_TARGETS.has(target.id) ? side : other);
  if (target.arm && targetSide === side) {
    warnings.push(`${label}: a hand cannot reach its own ${target.id}; using the other arm.`);
    targetSide = other;
  }
  return { landmark: `${target.id}_${targetSide}` };
}

function normalizeMotion(raw, index, warnings, out) {
  const label = `motion ${index + 1}`;
  if (!isObject(raw)) { warnings.push(`${label}: not an object; ignored.`); return; }
  const partRaw = pick(raw, ['part', 'parts', 'joint', 'limb']);

  // Keyframe form: { "at": 1, "head": { "turn": 30 }, "arm_r": { "forward": 90 } }
  if (partRaw === undefined) {
    let found = false;
    for (const [key, value] of Object.entries(raw)) {
      if (TIMING_KEYS.has(key) || META_KEYS.has(key)) continue;
      if (parsePart(key) && isObject(value)) {
        found = true;
        const timing = Object.fromEntries(Object.entries(raw).filter(([name]) => TIMING_KEYS.has(name) || name === 'contact' || name === 'gap'));
        normalizeMotion({ ...timing, ...value, part: key }, index, warnings, out);
      } else if (parsePart(key) && key !== 'face' && (typeof value === 'string' || typeof value === 'number')) {
        // { "hand_r": "nose" } shorthand for a reach, { "face": "happy" } handled below.
        if (parsePart(key).part === 'hand') { found = true; normalizeMotion({ ...raw, [key]: undefined, part: key, reach: value }, index, warnings, out); }
      }
    }
    const expression = pick(raw, ['face', 'expression']);
    if (typeof expression === 'string') { found = true; pushFace(expression, raw, label, warnings, out); }
    if (!found) warnings.push(`${label}: no "part"; ignored.`);
    return;
  }

  if (Array.isArray(partRaw)) {
    for (const part of partRaw) normalizeMotion({ ...raw, part, parts: undefined }, index, warnings, out);
    return;
  }
  if (slug(partRaw) === 'face') { pushFace(pick(raw, ['expression', 'face', 'value', 'set']), raw, label, warnings, out); return; }
  let parsed = parsePart(partRaw);
  if (!parsed) { warnings.push(`${label}: unknown part "${partRaw}"; ignored.`); return; }
  if (typeof raw.side === 'string' && parsed.side === 'both') {
    const side = slug(raw.side)[0];
    if (side === 'l' || side === 'r') parsed = { ...parsed, side };
  }
  const timing = parseTiming(raw, warnings, label);

  if (parsed.part === 'all') {
    out.push({ kind: 'release', scope: 'all', at: timing.at, back: timing.back });
    return;
  }
  const sides = parsed.side === 'both' ? ['l', 'r'] : [parsed.side];
  if (raw.release === true || raw.rest === true) {
    for (const side of sides) out.push({ kind: 'release', scope: side ? `${parsed.part}_${side}` : parsed.part, at: timing.at, back: timing.back });
    return;
  }

  let produced = 0;
  // Eyes: gaze words and blink.
  if (parsed.part === 'eyes') {
    const look = pick(raw, ['look', 'gaze', 'direction']);
    if (typeof look === 'string') {
      const word = GAZE_WORDS[slug(look).replace(/_/g, '-')] || GAZE_WORDS[slug(look)];
      if (word) {
        out.push({ kind: 'move', channel: 'eyes.x', target: word[0], ...timing, hold: timing.hold ?? DEFAULT_HOLD.move });
        out.push({ kind: 'move', channel: 'eyes.y', target: word[1], ...timing, hold: timing.hold ?? DEFAULT_HOLD.move });
        produced += 1;
      } else warnings.push(`${label}: unknown gaze direction "${look}".`);
    }
    if (raw.blink) { out.push({ kind: 'blink', at: timing.at, repeat: timing.repeat }); produced += 1; }
  }

  // Hand reach (IK).
  const reach = parsed.part === 'hand' ? pick(raw, ['reach', 'touch', 'to', 'target', 'goto']) : undefined;
  if (reach !== undefined) {
    for (const side of sides) {
      const target = resolveReachTarget(reach, side, warnings, label);
      if (!target) continue;
      let contact = null;
      if (raw.contact !== undefined) {
        const name = { finger: 'tip', fingertip: 'tip', point: 'tip', flat: 'palm', hand: 'palm' }[slug(raw.contact)] || slug(raw.contact);
        if (CONTACTS.includes(name)) contact = name; else warnings.push(`${label}: unknown contact "${raw.contact}".`);
      }
      const gap = clamp(toNumber(raw.gap) || 0, 0, 0.2);
      out.push({ kind: 'reach', side, target, contact, gap, at: timing.at, dur: timing.dur, hold: timing.hold ?? DEFAULT_HOLD.reach, back: timing.back });
      produced += 1;
    }
  } else if (parsed.part !== 'hand' && pick(raw, ['reach', 'touch']) !== undefined) {
    warnings.push(`${label}: only hands can "reach"; ignored.`);
  }

  // Joint DOFs.
  const aliases = DOF_ALIASES[parsed.part] || {};
  const dofs = PARTS[parsed.part] || [];
  for (const [key, value] of Object.entries(raw)) {
    if (value === undefined || value === null) continue;
    const name = slug(key);
    if (TIMING_KEYS.has(name) || META_KEYS.has(name) || ['reach', 'touch', 'to', 'target', 'goto', 'look', 'gaze', 'direction', 'blink'].includes(name)) continue;
    let dof = dofs.includes(name) ? name : aliases[name];
    let number;
    if (parsed.part === 'hand' && name === 'open') { dof = 'curl'; number = 1 - clamp(toNumber(value === true ? 1 : value), 0, 1); }
    if (parsed.part === 'hips' && (name === 'drop' || name === 'crouch' || name === 'down')) { dof = 'y'; number = -Math.abs(toNumber(value)); }
    if (!dof) { warnings.push(`${label}: "${parsed.part}" has no "${key}"; ignored.`); continue; }
    for (const side of sides) {
      const channel = side ? `${parsed.part}_${side}.${dof}` : `${parsed.part}.${dof}`;
      const spec = CHANNELS[CHANNEL_INDEX[channel]];
      if (!spec) { warnings.push(`${label}: no channel "${channel}".`); continue; }
      let target = number;
      if (target === undefined) {
        target = toNumber(value);
        if (!Number.isFinite(target) && typeof value === 'string') {
          const word = DIRECTION_VALUES[`${parsed.part}.${dof}`]?.[slug(value)];
          if (word !== undefined) target = word;
        }
      }
      if (!Number.isFinite(target)) { warnings.push(`${label}: ${channel} needs a number, got ${JSON.stringify(value)}.`); continue; }
      if (target < spec.min || target > spec.max) {
        warnings.push(`${label}: ${channel} ${target} is outside ${spec.min}..${spec.max}; clamped.`);
        target = clamp(target, spec.min, spec.max);
      }
      out.push({ kind: 'move', channel, target, ...timing, hold: timing.hold ?? DEFAULT_HOLD.move });
      produced += 1;
    }
  }
  if (!produced) warnings.push(`${label}: nothing to do for "${partRaw}".`);
}

function pushFace(expression, raw, label, warnings, out) {
  const name = typeof expression === 'string' ? slug(expression) : '';
  const mapped = { happy: 'happy', smile: 'happy', smiling: 'happy', joy: 'happy', sad: 'skeptical', confused: 'curious', thinking: 'focused', thoughtful: 'focused', shocked: 'surprised', surprise: 'surprised', mad: 'angry', annoyed: 'angry', doubt: 'skeptical', doubtful: 'skeptical', calm: 'neutral', none: 'neutral' }[name] || name;
  if (!EXPRESSIONS.includes(mapped)) { warnings.push(`${label}: unknown expression "${expression}".`); return; }
  const timing = parseTiming(raw, warnings, label);
  out.push({ kind: 'face', expression: mapped, at: timing.at, hold: timing.hold ?? DEFAULT_HOLD.face });
}

let defaultActNormalizer = normalizeActs;
/**
 * Which normaliser reads the "act" key of a beat from now on (the avatar's desktop acts by default). The studio
 * installs core/stage-protocol.js's, so a beat from the model, the editor or a test all read acts the same way.
 */
export function useActNormalizer(fn = normalizeActs) { defaultActNormalizer = typeof fn === 'function' ? fn : normalizeActs; }

/** Normalise one beat. Returns { say, face, wait, reset, motions, acts, warnings }. */
export function normalizeBeat(raw, { acts: actNormalizer = defaultActNormalizer } = {}) {
  const warnings = [];
  if (typeof raw === 'string') raw = { say: raw };
  if (!isObject(raw)) return { say: '', face: null, wait: 0, reset: false, motions: [], acts: [], warnings: ['beat is not an object; ignored.'] };
  const beat = { say: '', face: null, wait: 0, reset: false, motions: [], acts: [], warnings };

  const say = pick(raw, BEAT_KEYS.say);
  if (typeof say === 'string') beat.say = say.replace(/\s+/g, ' ').trim().slice(0, LIMITS.sayLength);
  else if (say !== undefined) warnings.push('"say" must be a string; ignored.');

  const face = pick(raw, BEAT_KEYS.face);
  if (typeof face === 'string') {
    const collected = [];
    pushFace(face, {}, 'face', warnings, collected);
    if (collected.length) beat.face = collected[0].expression;
  }
  const wait = toNumber(pick(raw, BEAT_KEYS.wait));
  if (Number.isFinite(wait)) beat.wait = clamp(wait, 0, LIMITS.wait);
  beat.reset = pick(raw, BEAT_KEYS.reset) === true;

  let motions = pick(raw, BEAT_KEYS.motions);
  if (motions === undefined && (raw.part !== undefined || Object.keys(raw).some((key) => parsePart(key) && isObject(raw[key])))) {
    motions = [raw];                                   // the beat object itself is a single motion
  }
  if (isObject(motions)) motions = [motions];
  if (Array.isArray(motions)) {
    motions.slice(0, LIMITS.motionsPerBeat).forEach((motion, index) => normalizeMotion(motion, index, warnings, beat.motions));
    if (motions.length > LIMITS.motionsPerBeat) warnings.push(`only the first ${LIMITS.motionsPerBeat} motions were used.`);
  } else if (motions !== undefined) warnings.push('"motions" must be an array; ignored.');
  if (beat.motions.length > LIMITS.motionsPerBeat * 2) beat.motions.length = LIMITS.motionsPerBeat * 2;
  // What he does on the desktop while (and after) he says it.
  beat.acts = actNormalizer(pick(raw, BEAT_KEYS.act), warnings);
  return beat;
}

/**
 * Normalise anything the model may send into a list of beats:
 * a beat, { beats: [...] }, an array of beats, a tool-call wrapper
 * ({ name, arguments }), or a bare string.
 */
export function normalizePerformance(raw, options = {}) {
  let value = raw;
  for (let depth = 0; depth < 3 && isObject(value); depth += 1) {
    const inner = pick(value, ['arguments', 'parameters', 'args', 'input']);
    if (inner !== undefined && (value.name !== undefined || value.function !== undefined || value.tool !== undefined)) value = inner;
    else if (isObject(value.function) && value.function.arguments !== undefined) value = value.function.arguments;
    else break;
  }
  if (isObject(value)) {
    const beats = pick(value, ['beats', 'performance', 'sequence', 'steps']);
    if (Array.isArray(beats)) value = beats;
  }
  const list = Array.isArray(value) ? value : [value];
  const beats = [];
  for (const item of list.slice(0, LIMITS.beats)) {
    const beat = normalizeBeat(item, options);
    if (beat.say || beat.motions.length || beat.acts.length || beat.face || beat.reset || beat.wait > 0) beats.push(beat);
    else if (beat.warnings.length) beats.push(beat);
  }
  return beats;
}

/** True if an object looks like puppet payload (used to tell payload JSON from prose). */
export function looksLikePerformance(value) {
  if (Array.isArray(value)) return value.some(looksLikePerformance);
  if (!isObject(value)) return false;
  const keys = Object.keys(value);
  const known = [...BEAT_KEYS.say, ...BEAT_KEYS.motions, ...BEAT_KEYS.face, ...BEAT_KEYS.act, 'beats', 'part', 'arguments', 'parameters', 'reset', 'wait'];
  return keys.some((key) => known.includes(key) || parsePart(key));
}

export { PROTOCOL_VERSION, REACH_TARGET_IDS, EXPRESSIONS };

/** The alias tables, read-only (e.g. to write training targets in canonical form). */
export const ALIASES = Object.freeze({
  parts: Object.freeze({ ...PART_ALIASES }),
  dofs: Object.freeze(Object.fromEntries(Object.entries(DOF_ALIASES).map(([part, table]) => [part, Object.freeze({ ...table })]))),
  reach: Object.freeze({ ...REACH_ALIASES }),
});

/**
 * A normalised beat back into the authoring form a script keeps: { say, face?, wait?, reset?, motions?, act? }.
 * Normalising the result again gives the same beat (tests/protocol.test.js). `authorAct` turns each normalised act back
 * into what a person would write (core/stage-protocol.js).
 */
export function beatToAuthoring(beat, authorAct = (act) => act) {
  const out = { say: beat.say || '' };
  if (beat.face) out.face = beat.face;
  if (beat.wait > 0) out.wait = beat.wait;
  if (beat.reset) out.reset = true;
  if (beat.motions?.length) out.motions = structuredClone(beat.motions);
  if (beat.acts?.length) out.act = beat.acts.map((act) => authorAct(act));
  return out;
}
