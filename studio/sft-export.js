// Edited scripts as fine-tuning data, in the avatar's "merged" format (cornelius-avatar scripts/export-sft.js):
//   { messages: [system, user, assistant], meta }
// where the user message is exactly what the script writer sent (the [script] and [set] lines and the direction) and the
// assistant message is the beats as they stand now, one JSON object per line, after the user's edits. A direction the model
// answered well and the user left alone teaches the same thing as one they corrected, so every written take is exported;
// `meta.edited` says which were changed by hand.
//
// A take is the run of beats from one that carries `written` (see studio/script-writer.js) up to the next that does.
// Beats typed by hand have no direction and are not exported.
import { SCRIPT_WRITER_PROMPT } from '../core/tool-spec.js';

const AUTHORING_KEYS = ['say', 'face', 'wait', 'reset', 'motions', 'act'];

/** A beat as one JSON line: only the keys the protocol knows, in a fixed order. */
export function beatLine(beat) {
  const out = {};
  for (const key of AUTHORING_KEYS) if (beat[key] !== undefined && beat[key] !== '' && !(Array.isArray(beat[key]) && !beat[key].length)) out[key] = beat[key];
  return JSON.stringify(out);
}

/** Group a script's beats into takes: [{ written, beats }]. */
export function takes(beats) {
  const out = [];
  for (const beat of beats) {
    if (beat.written) out.push({ written: beat.written, beats: [beat] });
    else if (out.length) out.at(-1).beats.push(beat);
  }
  return out;
}

/**
 * @param beats   script.list()
 * @param options { persona, project }
 * @returns array of { messages, meta }
 */
export function sftExamples(beats, { persona = '', project = '' } = {}) {
  return takes(beats).map(({ written, beats: run }) => {
    const target = run.map(beatLine).join('\n');
    const original = written.original ?? null;
    return {
      messages: [
        { role: 'system', content: [persona, SCRIPT_WRITER_PROMPT].filter(Boolean).join('\n\n') },
        { role: 'user', content: written.context },
        { role: 'assistant', content: target },
      ],
      meta: { source: 'studio', project, direction: written.direction, model: written.model, beats: run.length, edited: original !== null && original !== target },
    };
  }).filter((example) => example.messages[2].content);
}

/** JSON Lines text for a download. */
export function sftJsonl(beats, options) {
  return sftExamples(beats, options).map((example) => `${JSON.stringify(example)}\n`).join('');
}
