// The script writer: the director's panel, turned from "perform this now" into "write this down".
//
// A direction goes to the language model exactly as a live question does (same protocol, same [set] line), but the beats
// that come back are not performed: they are added to the script, where the user can read them, change them, and
// bake them. Nothing is spoken or moved until the script is baked, so a take costs one model call and can be reworked
// by hand before any speech is generated.
//
// The model sees a [script] line with the last few beats and where Cornelius stands at the end of them, so a second
// direction carries the scene on rather than starting over.
import { ConversationEngine } from '../core/conversation.js';
import { SCRIPT_WRITER_PROMPT } from '../core/tool-spec.js';
import { beatToAuthoring } from '../core/protocol.js';
import { authorAct } from '../core/stage-protocol.js';

const CONTEXT_BEATS = 6;

/** Stands in for the performance director: it only gathers the beats the model sends. */
class Collector {
  constructor() { this.beats = []; }
  enqueue(beat) { this.beats.push(beat); }
  hint() {}
  retract() { this.beats.length = 0; }     // the stream decided what it had taken for a beat was prose: start the take again
  cancel() { this.beats.length = 0; }
  async finish() {}
  reset() { this.beats.length = 0; }
}

/** "[script] 3 beats. b2: "Let me sit." [sit chair1]  b3: ..." — the tail of the script in one line. */
export function describeScript(script, { limit = CONTEXT_BEATS } = {}) {
  const beats = script.list();
  if (!beats.length) return '[script] empty so far.';
  const tail = beats.slice(-limit).map((beat) => {
    const acts = [].concat(beat.act ?? []).map((act) => {
      if (typeof act === 'string') return act;
      const to = act.to === undefined ? '' : ` ${Array.isArray(act.to) ? `[${act.to.join(', ')}]` : act.to}`;
      return `${act.do}${to}`;
    });
    const say = String(beat.say || '').replace(/\s+/g, ' ').trim();
    return `${beat.id}: ${say ? `"${say.length > 80 ? `${say.slice(0, 77)}...` : say}"` : '(no words)'}${acts.length ? ` [${acts.join('; ')}]` : ''}`;
  });
  return `[script] ${beats.length} beat${beats.length === 1 ? '' : 's'}${beats.length > limit ? `, the last ${limit}` : ''}. ${tail.join('  ')}`;
}

export class ScriptWriter {
  /**
   * @param options { config, transport, script, getSet, getWhere?, onEvent? }
   *   script    a studio Script (studio/script.js)
   *   getSet    () -> the "[set] ..." line or null
   *   getWhere  () -> a short phrase about where he stands at the end of the script (optional)
   */
  constructor({ config = {}, transport, script, getSet = () => null, getWhere = () => null, onEvent = null }) {
    this.script = script;
    this.getWhere = getWhere;
    this.collector = new Collector();
    this.engine = new ConversationEngine({
      config: { ...config, toolMode: config.toolMode ?? 'inline', historyTurns: 0, systemPrompt: [config.systemPrompt, SCRIPT_WRITER_PROMPT].filter(Boolean).join('\n\n') },
      transport,
      director: this.collector,
      getSet,
      getStage: () => null,
      getMood: () => null,
      onEvent,
    });
    // The [script] line rides in front of the direction (the engine has no slot of its own for it).
    this.#describe = () => [describeScript(this.script), this.getWhere()].filter(Boolean).join(' ');
  }

  #describe;

  get busy() { return this.engine.busy; }
  setConfig(config) { this.engine.setConfig(config); }
  cancel() { this.engine.cancel(); }

  /**
   * Ask the model for the next beats and add them to the script.
   * @param text   the direction
   * @param after  id of the beat to insert after; the end of the script by default
   * @returns { ok, added: [ids], warnings, error? }
   */
  async write(text, { after = null } = {}) {
    const direction = String(text || '').trim();
    if (!direction) return { ok: false, error: 'empty', added: [], warnings: [] };
    this.collector.reset();
    const input = `${this.#describe()}\nDirection: ${direction}`;
    const result = await this.engine.ask({ text: input });
    const beats = [...this.collector.beats];
    this.collector.reset();
    if (!result?.ok && !beats.length) return { ok: false, error: result?.error || (result?.cancelled ? 'cancelled' : 'no beats'), cancelled: Boolean(result?.cancelled), added: [], warnings: [] };
    const warnings = beats.flatMap((beat) => beat.warnings || []);
    let index = after ? this.script.indexOf(after) + 1 : this.script.beats.length;
    if (after && index === 0) index = this.script.beats.length;
    const original = beats.map((beat) => JSON.stringify(Object.fromEntries(Object.entries(beatToAuthoring(beat, authorAct)).filter(([, v]) => v !== '' && !(Array.isArray(v) && !v.length))))).join('\n');
    const added = [];
    const made = { direction, context: input, model: this.engine.config.model, original };     // kept on the first beat, so an edited script can become training data (studio/sft-export.js)
    for (const beat of beats) {
      const raw = beatToAuthoring(beat, authorAct);
      if (!raw.say && !raw.motions && !raw.act && !raw.face && !raw.wait && !raw.reset) continue;
      if (!added.length) raw.written = made;
      const stamped = this.script.add(raw, index);
      added.push(stamped);
      index += 1;
    }
    return { ok: added.length > 0, added, warnings, spokenText: result?.spokenText, error: added.length ? undefined : 'the model sent no beats' };
  }
}
