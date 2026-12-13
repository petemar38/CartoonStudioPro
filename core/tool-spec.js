// What the LLM is told about the puppet: the `perform` tool definition
// (OpenAI function-calling format) and a compact prompt cheat-sheet. Both are
// generated from core/puppet-spec.js so they cannot drift from the validator.
import { PARTS, PAIRED_PARTS, CHANNELS, REACH_TARGETS, EXPRESSIONS, EASES } from './puppet-spec.js';
import { ACT_VERBS } from './desktop-spec.js';

export const TOOL_NAME = 'perform';

const sidedParts = new Set(Object.values(PAIRED_PARTS));
const partNames = Object.keys(PARTS).flatMap((part) => (sidedParts.has(part) ? [`${part}_l`, `${part}_r`] : [part]));
const reachNames = REACH_TARGETS.map((target) => (target.sided ? `${target.id}_l/_r` : target.id));

function rangeOf(part, dof) {
  const id = sidedParts.has(part) ? `${part}_l.${dof}` : `${part}.${dof}`;
  const channel = CHANNELS.find((entry) => entry.id === id);
  return channel ? `${channel.min}..${channel.max}` : '';
}

/** The `act` parameter: what he does on the desktop (only offered while he is out on it). */
function actSchema() {
  return {
    type: 'object',
    description: 'Something to do on the desktop; see the [stage] line for where you are and the windows.',
    properties: {
      do: { type: 'string', enum: [...ACT_VERBS] },
      window: { description: 'A window: its number in [stage], or part of its title.', anyOf: [{ type: 'integer' }, { type: 'string' }] },
      by: { type: 'number', description: 'Pixels; positive is right, negative left.' },
      to: { description: '"left", "center", "right" or a pixel x.', anyOf: [{ type: 'string' }, { type: 'number' }] },
      side: { type: 'string', enum: ['left', 'right'] },
      at: { type: 'string', enum: ['left', 'center', 'right'], description: 'Where along the top of the window' },
      speed: { type: 'number' },
    },
    required: ['do'],
  };
}

/**
 * OpenAI-style tool definition for the `perform` function.
 * @param options.desktop  true while Cornelius is out on the desktop: adds the `act` parameter
 */
export function buildToolDefinition({ desktop = false } = {}) {
  const number = { type: 'number' };
  const dofProperties = {};
  for (const [part, dofs] of Object.entries(PARTS)) for (const dof of dofs) dofProperties[dof] ||= { ...number };
  return {
    type: 'function',
    function: {
      name: TOOL_NAME,
      description: desktop ? 'Make Cornelius speak one sentence, move his body and act on the desktop. Call once per sentence.' : 'Make Cornelius speak one sentence and move his body. Call once per sentence.',
      parameters: {
        type: 'object',
        properties: {
          say: { type: 'string', description: 'The sentence to speak aloud.' },
          face: { type: 'string', enum: [...EXPRESSIONS] },
          motions: {
            type: 'array',
            description: 'Joint movements and hand reaches that accompany the sentence.',
            items: {
              type: 'object',
              properties: {
                part: { type: 'string', enum: [...partNames, ...Object.keys(PAIRED_PARTS), 'face', 'all'] },
                ...dofProperties,
                reach: { description: 'hand_l / hand_r / hands only: a body target name or {x,y,z}.', anyOf: [{ type: 'string' }, { type: 'object' }] },
                on: { type: 'string', description: 'Word of "say" the movement should land on.' },
                at: { type: 'number', description: 'Seconds after the sentence starts.' },
                dur: { type: 'number', description: 'Travel time in seconds.' },
                hold: { description: 'Seconds to hold, "beat" (until the sentence ends) or "keep".', anyOf: [{ type: 'number' }, { type: 'string', enum: ['beat', 'keep'] }] },
                repeat: { type: 'integer' },
                alt: { type: 'boolean', description: 'With repeat: swing to the opposite side each time.' },
                ease: { type: 'string', enum: [...EASES] },
              },
              required: ['part'],
            },
          },
          wait: { type: 'number', description: 'Extra pause in seconds after the sentence.' },
          ...(desktop ? { act: actSchema() } : {}),
        },
      },
    },
  };
}

/** Human/LLM-readable summary of every part, DOF range and reach target. */
export function describeVocabulary() {
  const lines = [];
  for (const [part, dofs] of Object.entries(PARTS)) {
    const name = sidedParts.has(part) ? `${part}_l / ${part}_r` : part;
    lines.push(`${name}: ${dofs.map((dof) => `${dof} ${rangeOf(part, dof)}`).join(', ')}`);
  }
  return lines;
}

const EXAMPLES = [
  { say: "I don't know, man.", face: 'skeptical', motions: [{ part: 'shoulders', raise: 25, on: 'know' }, { part: 'elbows', bend: 70, on: 'know' }, { part: 'wrists', twist: 70, on: 'know' }, { part: 'head', tilt: 12, on: 'know' }] },
  { say: 'Hmm, let me think.', face: 'focused', motions: [{ part: 'hand_r', reach: 'chin', hold: 'beat' }, { part: 'eyes', look: 'up-left', hold: 'beat' }] },
  { say: 'No way.', motions: [{ part: 'hands', reach: 'ribs', hold: 'keep' }, { part: 'head', turn: 25, repeat: 3, alt: true, dur: 0.22 }] },
];

const DESKTOP_EXAMPLES = [
  { say: 'Out of my way.', act: { do: 'push', window: 1, by: 300 } },
  { say: 'Nice view from up here.', face: 'happy', act: { do: 'sit', window: 1 } },
];

/** Prompt section for the desktop: what "act" can do. Added while Cornelius is out on the desktop. */
export function buildDesktopPrompt() {
  return [
    'You are out on the user\'s desktop. The [stage] line gives its size in pixels (x grows to the right), where you are, the windows by number, and "last act: ..." if what you tried last did not work.',
    'Add "act" to a beat to do something there: {"do": <verb>, ...}.',
    '- walk: "to": "left" | "center" | "right" | a pixel x | a window; or "by": pixels (+ is right)',
    '- push / pull: "window", "by": pixels (+ moves it right, - left). The window moves with you.',
    '- climb: "window" (up its side, onto its top). jump: "window" (onto it), or no window (on the spot)',
    '- sit: "window" (on its title bar, feet swinging). stand. down (back to the floor)',
    '- behind: "window" (walk behind it, out of sight). front (come back out). home (where you started)',
    'Name a window by its number or part of its title. One act per beat; the next beat starts when it is done. Windows marked maximized or fixed cannot be moved or sat on.',
    ...DESKTOP_EXAMPLES.map((example) => JSON.stringify(example)),
  ].join('\n');
}

/** Prompt line for the "[mood] ..." context line (sent while the mood network runs and config.mood.inPrompt is on). */
export const MOOD_PROMPT = 'A [mood] line says how you feel right now (core of it: energy, how pleased you are, boredom). Let it color what you say and how you move - shorter and slower when sleepy or tired, curt when put out or grumpy, warmer and livelier when cheerful, fidgety and keen for something to do when bored - without naming the mood. Still do what you are asked.';

/**
 * Prompt section that teaches the protocol.
 * @param mode 'native' (model calls the tool) | 'inline' (model writes one JSON object per line)
 * @param options.desktop  true while Cornelius is out on the desktop: adds the section on "act"
 * @param options.mood     true when the user message carries a "[mood] ..." line
 */
export function buildProtocolPrompt(mode = 'native', { desktop = false, mood = false } = {}) {
  const how = mode === 'inline'
    ? 'Reply ONLY with JSON objects, one per sentence, one per line: {"say": "...", "face": "...", "motions": [...]}.'
    : `For every sentence call the ${TOOL_NAME} tool: ${TOOL_NAME}({"say": "...", "face": "...", "motions": [...]}). One call per sentence.`;
  return [
    'You control a 3D puppet. You speak through it and move its joints.',
    how,
    'A motion is {"part": <part>, <dof>: <degrees>, ...timing}. Left/right are the puppet\'s own; plural parts (shoulders, arms, elbows, wrists, hands, legs, knees, feet) move both sides.',
    'Parts and ranges (degrees):',
    ...describeVocabulary().map((line) => `- ${line}`),
    `Hands can also reach a target by inverse kinematics: {"part":"hand_r","reach":"nose"}. Targets: ${reachNames.join(', ')}. Fold the arms with {"part":"hands","reach":"ribs"}; bring the palms together with {"part":"hands","reach":"hand"}.`,
    `Faces: ${EXPRESSIONS.join(', ')}.`,
    'Timing: "on":"word" lands the movement on that word of "say"; "at": seconds after the sentence starts; "dur": travel seconds; "hold": seconds, "beat" (until the sentence ends) or "keep"; "repeat": n with "alt": true to swing back and forth. {"part":"all"} relaxes everything.',
    'Examples:',
    ...EXAMPLES.map((example) => JSON.stringify(example)),
    'Keep sentences short and spoken-style. Use 0-4 motions per sentence.',
    ...(mood ? [MOOD_PROMPT] : []),
    ...(desktop ? ['', buildDesktopPrompt()] : []),
  ].join('\n');
}

export const PROTOCOL_EXAMPLES = Object.freeze(EXAMPLES);
export const DESKTOP_PROTOCOL_EXAMPLES = Object.freeze(DESKTOP_EXAMPLES);
