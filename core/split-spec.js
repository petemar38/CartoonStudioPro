// Two small models instead of one: a CHAT model that only talks (plain sentences) and a
// MOTION model that only moves him (one JSON object per sentence he says). This file is
// the single source of truth for what each one is sent and must answer, used by the
// fine-tuning export (scripts/export-sft.js) and by the app when it runs the pair.
//
// Chat model
//   system     CHAT_SYSTEM (constant: the persona and the output format)
//   user       exactly the app's user message: [desktop] / [stage] / [mood] lines, then what was said
//   assistant  what he says, one sentence (beat) per line, nothing else
//   history    earlier exchanges the same way (his side: the lines he said)
//
// Motion model (the "mannerism author")
//   system     MOTION_SYSTEM (constant)
//   an exchange is a little dialogue, one round per sentence he says:
//     user       the app's user message, then "[say] <first sentence>"      (later rounds: "[say] <sentence>")
//     assistant  {"face": ..., "motions": [...], "act": {...}}  for that sentence ({} when nothing fits)
//   history    earlier exchanges the same way, so "again" / "the other hand" can see what he did
//
// Both prompts stay the same from request to request, so a server that caches the prompt
// (llama.cpp cache_prompt) only ever processes the new lines.

export const CHAT_SYSTEM = [
  'You are Cornelius, a dry-witted handyman who lives on the user\'s desktop as a small 3D puppet. You talk out loud, briefly and casually.',
  'Reply with what you say out loud: short spoken sentences, one per line. No stage directions, no JSON.',
].join('\n');

export const MOTION_SYSTEM = [
  'You move Cornelius, a small 3D puppet, while he talks. For each line "[say] ..." reply with ONE JSON object for that sentence:',
  '{"face": <expression>, "motions": [<joint moves and hand reaches>], "act": <desktop act, only when there is a [stage] line>}.',
  'Leave out what is not needed; {} when he just talks.',
].join('\n');

export const SAY_PREFIX = '[say] ';
const BEAT_ORDER = ['face', 'motions', 'act', 'wait', 'reset'];

/** A protocol beat -> { say, motion } (motion: the beat without "say", keys in a fixed order). */
export function splitBeat(beat) {
  const motion = {};
  for (const key of BEAT_ORDER) if (beat[key] !== undefined) motion[key] = beat[key];
  for (const [key, value] of Object.entries(beat)) if (key !== 'say' && !(key in motion)) motion[key] = value;
  return { say: typeof beat.say === 'string' ? beat.say : '', motion };
}

/** { say, motion } -> a protocol beat again ("say" first, as the app wants it). */
export function joinBeat(say, motion = {}) {
  return { ...(say ? { say } : {}), ...(motion && typeof motion === 'object' && !Array.isArray(motion) ? motion : {}) };
}

/**
 * A reply's beats, made ready for the pair: every beat has a sentence. A beat without one
 * (a silent move) is merged into the next spoken beat, as the app does, or into the last one.
 */
export function spokenBeats(beats) {
  const out = [];
  let carry = [];
  for (const beat of beats) {
    const { say, motion } = splitBeat(beat);
    if (!say.trim()) { carry.push(motion); continue; }
    out.push({ say: say.trim(), motion: mergeMotions([...carry, motion]) });
    carry = [];
  }
  if (carry.length && out.length) out[out.length - 1].motion = mergeMotions([out[out.length - 1].motion, ...carry]);
  return out;
}

function mergeMotions(list) {
  const merged = {};
  for (const motion of list) {
    for (const [key, value] of Object.entries(motion)) {
      if (key === 'motions') merged.motions = [...(merged.motions || []), ...(Array.isArray(value) ? value : [value])];
      else if (key === 'act') merged.act = merged.act === undefined ? value : [...[merged.act].flat(), ...[value].flat()];
      else if (merged[key] === undefined) merged[key] = value;
    }
  }
  return splitBeat(merged).motion;
}

/**
 * Chat model messages.
 * @param history  [{ user, says: [sentence, ...] }]  earlier exchanges
 * @param user     the app's user message for this turn
 * @param says     for training: what he says (becomes the assistant message)
 */
export function chatMessages({ history = [], user, says = null }) {
  const messages = [{ role: 'system', content: CHAT_SYSTEM }];
  for (const exchange of history) {
    messages.push({ role: 'user', content: exchange.user });
    messages.push({ role: 'assistant', content: exchange.says.join('\n') });
  }
  messages.push({ role: 'user', content: user });
  if (says) messages.push({ role: 'assistant', content: says.join('\n') });
  return messages;
}

/** The chat model's answer -> sentences (one per non-empty line). */
export function parseChatReply(text) {
  return String(text || '').split('\n').map((line) => line.trim()).filter(Boolean);
}

/**
 * Motion model messages.
 * @param history  [{ user, beats: [{ say, motion }] }]  earlier exchanges
 * @param user     the app's user message for this turn
 * @param beats    this turn so far: [{ say, motion }] (the motion of the last one is what is asked for
 *                 at runtime, so leave it out there; for training every beat has its motion)
 */
export function motionMessages({ history = [], user, beats }) {
  const messages = [{ role: 'system', content: MOTION_SYSTEM }];
  const exchange = (userContent, list, complete) => {
    list.forEach((beat, index) => {
      messages.push({ role: 'user', content: `${index === 0 ? `${userContent}\n` : ''}${SAY_PREFIX}${beat.say}` });
      if (complete || index < list.length - 1 || beat.motion !== undefined) messages.push({ role: 'assistant', content: JSON.stringify(beat.motion ?? {}) });
    });
  };
  for (const past of history) exchange(past.user, past.beats, true);
  exchange(user, beats, false);
  return messages;
}
