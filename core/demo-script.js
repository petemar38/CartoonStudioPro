// Scripted "LLM replies" for the offline demo and the mock LLM server.
//
// Each scene is exactly what a model would send: puppet beats (with timed and
// word-synced motions) and optional reasoning, in one of the supported wire
// formats. Nothing here is special-cased by the app; the demo pushes these
// through the same stream parser, director and puppet as a live model.
// The scenes in which he acts on the desktop are in core/desktop-demo.js.
import { DESKTOP_SCENES } from './desktop-demo.js';

export const DEMO_SCENES = Object.freeze([
  {
    id: 'hello',
    title: 'Wave hello (timed sequence)',
    prompt: 'Say hi.',
    reply: {
      reasoning: 'A greeting. Wave with the right hand while speaking, then relax.',
      reasoningStyle: 'field',
      beatStyle: 'tool_calls',
      beats: [
        {
          say: 'Hello! I am Cornelius.',
          face: 'happy',
          motions: [
            // Raise the right arm to the side with the forearm pointing up...
            { part: 'arm_r', out: 80, forward: 10, twist: -80, at: 0, dur: 0.45, hold: 'beat' },
            { part: 'elbow_r', bend: 95, at: 0, dur: 0.45, hold: 'beat' },
            { part: 'hand_r', curl: 0, at: 0, hold: 'beat' },
            // ...then rock the forearm left and right: a timed sequence of keyframes.
            { part: 'arm_r', twist: -100, at: 0.5, dur: 0.2, hold: 'beat' },
            { part: 'arm_r', twist: -60, at: 0.72, dur: 0.2, hold: 'beat' },
            { part: 'arm_r', twist: -100, at: 0.94, dur: 0.2, hold: 'beat' },
            { part: 'arm_r', twist: -60, at: 1.16, dur: 0.2, hold: 'beat' },
            { part: 'arm_r', twist: -80, at: 1.38, dur: 0.2, hold: 'beat' },
            { part: 'head', tilt: -8, at: 0.2, hold: 'beat' },
          ],
        },
        {
          say: 'I can move every joint on my own now.',
          motions: [
            { part: 'arms', out: 55, forward: 20, on: 'every', hold: 0.5 },
            { part: 'elbows', bend: 50, on: 'every', hold: 0.5 },
            { part: 'wrists', twist: 80, on: 'every', hold: 0.5 },
            { part: 'torso', turn: 12, on: 'own', hold: 0.4 },
          ],
        },
      ],
    },
  },
  {
    id: 'shrug',
    title: 'Shrug on a word (word sync)',
    prompt: 'What is the airspeed of an unladen swallow?',
    reply: {
      reasoning: 'I do not know this. Shrug exactly on "know", palms up, tilt the head.',
      reasoningStyle: 'tags',
      beatStyle: 'lfm',
      beats: [
        {
          say: "I don't know, man.",
          face: 'skeptical',
          motions: [
            { part: 'shoulders', raise: 26, on: 'know', hold: 0.7 },
            { part: 'arms', out: 32, on: 'know', hold: 0.7 },
            { part: 'elbows', bend: 80, on: 'know', hold: 0.7 },
            { part: 'wrists', twist: 85, on: 'know', hold: 0.7 },
            { part: 'hands', curl: 0.05, on: 'know', hold: 0.7 },
            { part: 'head', tilt: 12, on: 'know', hold: 0.7 },
          ],
        },
      ],
    },
  },
  {
    id: 'nose',
    title: 'Touch the nose (hand IK)',
    prompt: 'Can you touch your nose?',
    reply: {
      beatStyle: 'tool_calls',
      beats: [
        {
          say: 'Sure. Right on the nose.',
          face: 'focused',
          motions: [
            { part: 'hand_r', reach: 'nose', on: 'nose', dur: 0.8, hold: 1.2 },
            { part: 'eyes', look: 'down', on: 'nose', hold: 1.0 },
          ],
        },
      ],
    },
  },
  {
    id: 'think',
    title: 'Chin in hand, then an idea (IK + sequence)',
    prompt: 'Any ideas?',
    reply: {
      reasoning: 'Pretend to think: hand to chin, look up, then point up on "idea".',
      reasoningStyle: 'field',
      beatStyle: 'tool_beats',
      beats: [
        {
          say: 'Hmm, let me think about that.',
          face: 'focused',
          motions: [
            { part: 'hand_r', reach: 'chin', at: 0, dur: 0.7, hold: 'beat' },
            { part: 'hand_l', reach: 'elbow_r', at: 0.15, dur: 0.7, hold: 'beat' },
            { part: 'eyes', look: 'up-left', at: 0.3, hold: 'beat' },
            { part: 'head', tilt: 8, nod: -6, at: 0.3, hold: 'beat' },
          ],
        },
        {
          say: 'Oh! I have an idea.',
          face: 'surprised',
          motions: [
            { part: 'arm_r', forward: 120, out: 15, on: 'idea', dur: 0.4, hold: 0.8, ease: 'bounce' },
            { part: 'elbow_r', bend: 40, on: 'idea', dur: 0.4, hold: 0.8 },
            { part: 'hand_r', curl: 0, on: 'idea', hold: 0.8 },
            { part: 'torso', bend: -6, on: 'idea', hold: 0.8 },
          ],
        },
      ],
    },
  },
  {
    id: 'cross',
    title: 'Fold the arms and shake the head (IK + collision)',
    prompt: 'Will you work on Sunday?',
    reply: {
      beatStyle: 'jsonl',
      beats: [
        {
          say: 'No way. Not happening.',
          face: 'angry',
          motions: [
            { part: 'hands', reach: 'ribs', at: 0, dur: 0.8, hold: 'beat' },
            { part: 'head', turn: 24, on: 'Not', repeat: 4, alt: true, dur: 0.2 },
            { part: 'torso', bend: -5, at: 0.3, hold: 'beat' },
          ],
        },
      ],
    },
  },
  {
    id: 'bow',
    title: 'Whole-body moves (hips, knees, planted feet)',
    prompt: 'Take a bow.',
    reply: {
      beatStyle: 'hermes',
      beats: [
        {
          say: 'Thank you, thank you.',
          face: 'happy',
          motions: [
            { part: 'hand_r', reach: 'heart', at: 0, dur: 0.6, hold: 'beat' },
            { part: 'torso', bend: 38, at: 0.25, dur: 0.6, hold: 0.5 },
            { part: 'hips', bend: 12, y: -0.03, at: 0.25, dur: 0.6, hold: 0.5 },
            { part: 'head', nod: 15, at: 0.25, hold: 0.5 },
          ],
        },
        { motions: [{ part: 'hips', y: -0.07, at: 0, dur: 0.35, hold: 0.15 }, { part: 'arms', out: 40, at: 0, hold: 0.3 }], wait: 1.0 },
        { say: 'That is the whole show.', motions: [{ part: 'all', at: 0 }] },
      ],
    },
  },
]);

export const DEMO_SCENE_IDS = Object.freeze(DEMO_SCENES.map((scene) => scene.id));

/** A scene by id: the puppet scenes above or the desktop scenes. */
export function demoScene(id) {
  return DEMO_SCENES.find((scene) => scene.id === id) || DESKTOP_SCENES.find((scene) => scene.id === id) || null;
}

/** The scene whose prompt best matches the user's text (mock server convenience). */
export function matchDemoScene(text, counter = 0) {
  // (The context lines the app adds - "[desktop] ...", "[stage] ..." - are not what the user said.)
  const value = String(text || '').split('\n').filter((line) => !/^\[(desktop|stage|set|script|mood)\]/.test(line)).join('\n').toLowerCase();
  const tagged = value.match(/scene[:=]\s*([a-z_-]+)/);
  if (tagged && demoScene(tagged[1])) return demoScene(tagged[1]);
  const keywords = {
    'desk-push': /\b(push|shove)\b/, 'desk-climb': /\b(climb|sit)\b/, 'desk-jump': /\b(jump|hop)\b/, 'desk-hide': /\b(hide|behind)\b/, 'desk-pull': /\b(pull|drag)\b/,
    hello: /\b(hi|hello|hey|wave)\b/, shrug: /\b(know|swallow|shrug)\b/, nose: /\bnose\b/, think: /\b(think|idea)\b/, cross: /\b(sunday|cross|arms|no way)\b/, bow: /\b(bow|thank)\b/,
  };
  for (const [id, pattern] of Object.entries(keywords)) if (pattern.test(value)) return demoScene(id);
  return DEMO_SCENES[counter % DEMO_SCENES.length];
}

/**
 * A scene answering a question about the studio's set, from its "[set] ..." line (studio/set-context.js): the mock model
 * reads it as a real one would. `text` is the user's message including the context lines. Returns null when the line is
 * missing or the user names nothing on it.
 */
export function setScene(text) {
  const lines = String(text || '').split('\n');
  const line = lines.find((item) => item.startsWith('[set]'));
  if (!line) return null;
  const said = lines.filter((item) => !/^\[(desktop|stage|set|script|mood)\]/.test(item)).join(' ').toLowerCase();
  const you = line.match(/you: x=(-?[\d.]+) z=(-?[\d.]+)/);
  const me = you ? [Number(you[1]), Number(you[2])] : [0, 0];
  const items = [...line.matchAll(/(?:^|; )(\w+?\d+) (\w+) at (-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ id: m[1], type: m[2], x: Number(m[3]), z: Number(m[4]) }));
  const marks = [...line.matchAll(/(mark\d+) "([^"]+)" at (-?[\d.]+),(-?[\d.]+)/g)].map((m) => ({ id: m[1], type: m[2].toLowerCase(), x: Number(m[3]), z: Number(m[4]) }));
  const found = [...items, ...marks].find((item) => said.includes(item.id) || said.includes(item.type));
  if (!found) return null;
  // A direction with a verb in it is carried out (walk, sit, pick up, put down, look); anything else is a question about where it is.
  const verbs = [[/\b(sit|seat)\b/, 'sit', `Right, I will sit on the ${found.type}.`], [/\b(pick|grab|take|fetch)\b/, 'grab', `The ${found.type}. I will take that.`],
    [/\b(put|place|set down|drop)\b/, 'release', `Down it goes, on the ${found.type}.`], [/\b(look|watch|stare|glance)\b/, 'look', `Let me have a look at the ${found.type}.`],
    [/\b(walk|go|head|approach|come|over to)\b/, 'walk', `I will go over to the ${found.type}.`]];
  const verb = verbs.find(([pattern]) => pattern.test(said));
  if (verb) {
    return {
      id: 'set-act', title: `${verb[1]} ${found.id} (reads the [set] line)`, prompt: `${verb[1]} the ${found.type}`,
      reply: { reasoning: `The direction says to ${verb[1]} ${found.id}.`, reasoningStyle: 'field', beatStyle: 'tool_beats', beats: [{ say: verb[2], face: 'happy', act: { do: verb[1], to: found.id } }] },
    };
  }
  const dx = found.x - me[0]; const dz = found.z - me[1];
  const metres = Math.hypot(dx, dz);
  const side = Math.abs(dx) < 0.25 ? '' : dx > 0 ? 'to my right' : 'to my left';
  const depth = Math.abs(dz) < 0.25 ? '' : dz > 0 ? 'toward you' : 'back';
  const where = [side, depth].filter(Boolean).join(' and ') || 'right next to me';
  const name = `The ${found.type}`;
  return {
    id: 'set-ask', title: 'Where is it? (reads the [set] line)', prompt: 'Where is the chair?',
    reply: {
      reasoning: `The [set] line lists ${found.id} at ${found.x},${found.z}.`, reasoningStyle: 'field', beatStyle: 'tool_beats',
      beats: [{ say: `${name} is ${where}, about ${metres < 1.5 ? 'a metre' : `${Math.round(metres)} metres`} off.`, face: 'neutral', motions: [{ part: 'head', turn: dx > 0.25 ? 25 : dx < -0.25 ? -25 : 0, on: 'the', hold: 'beat' }] }],
    },
  };
}
