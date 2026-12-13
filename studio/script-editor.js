// Script editor: the beat list as editable rows next to the timeline.
//
// Each row is one beat: say, face, wait, and the motions as JSON. Editing a
// row updates the script; the script's revision marks the bake stale, and the
// editor asks for a re-bake a moment after the last keystroke (only the
// changed sentence is re-synthesised: the speech cache does the rest), so the
// lane re-times word-anchored gestures as you type.
import { EXPRESSIONS } from '../core/puppet-spec.js';

/** Parse the motions box. @returns { ok: true, value: [] } or { ok: false, error } */
export function parseMotions(text) {
  const source = String(text || '').trim();
  if (!source) return { ok: true, value: [] };
  try {
    const value = JSON.parse(source);
    if (!Array.isArray(value)) return { ok: false, error: 'Motions must be a JSON array, e.g. [{ "part": "head", "nod": 15 }].' };
    if (value.some((item) => !item || typeof item !== 'object' || Array.isArray(item))) return { ok: false, error: 'Every motion must be an object.' };
    return { ok: true, value };
  } catch (error) {
    return { ok: false, error: error.message.replace(/^JSON\.parse: /, '') };
  }
}

/** The patch a row's fields make on a beat (empty fields remove the key). */
export function beatPatch({ say, face, wait, motions }) {
  const parsed = parseMotions(motions);
  if (!parsed.ok) return { ok: false, error: parsed.error };
  const seconds = Number(wait);
  return {
    ok: true,
    patch: {
      say: say ? say : undefined,
      face: face ? face : undefined,
      wait: Number.isFinite(seconds) && seconds > 0 ? seconds : undefined,
      motions: parsed.value.length ? parsed.value : undefined,
    },
  };
}

const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };

export class ScriptEditor {
  /**
   * @param options { root, production, onRebake?(): Promise, onSelect?(id), importBench?(): beats[] | null, delay = 450 }
   */
  constructor({ root, production, onRebake = null, onSelect = null, importBench = null, delay = 450 }) {
    Object.assign(this, { root, production, onRebake, onSelect, importBench, delay });
    this.selected = null;
    this.editing = false;               // true while this editor is the one changing the script
    this.timer = null;
    this.auto = true;
    this.build();
    production.script.onChange((change) => {
      if (this.editing && change.type === 'update') return;     // the row already shows what was typed
      this.render();
    });
    this.render();
  }

  build() {
    this.root.replaceChildren();
    const bar = el('div', 'se-bar');
    this.addButton = el('button', '', '+ Beat'); this.addButton.type = 'button';
    this.benchButton = el('button', '', 'From test bench'); this.benchButton.type = 'button'; this.benchButton.title = 'Replace the script with the beats in the test bench';
    this.copyButton = el('button', '', 'Copy JSON'); this.copyButton.type = 'button';
    const label = el('label', 'check');
    this.autoBox = document.createElement('input'); this.autoBox.type = 'checkbox'; this.autoBox.checked = true;
    label.append(this.autoBox, ' Re-bake as I type');
    bar.append(this.addButton, this.benchButton, this.copyButton, label);
    this.list = el('div', 'se-list');
    this.note = el('p', 'note');
    this.root.append(bar, this.list, this.note);

    this.addButton.addEventListener('click', () => { const id = this.production.script.add({ say: '' }); this.select(id); this.list.querySelector(`[data-beat="${id}"] textarea`)?.focus(); });
    this.benchButton.addEventListener('click', () => { const beats = this.importBench?.(); if (beats) { this.production.script.replaceAll(beats); this.queueBake(0); } });
    this.copyButton.addEventListener('click', () => navigator.clipboard?.writeText(JSON.stringify(this.production.script.list(), null, 1)));
    this.autoBox.addEventListener('change', () => { this.auto = this.autoBox.checked; });
  }

  select(id, { fromTimeline = false } = {}) {
    this.selected = id;
    for (const row of this.list.children) row.classList.toggle('selected', row.dataset.beat === id);
    if (!fromTimeline) this.onSelect?.(id);
    else this.list.querySelector(`[data-beat="${id}"]`)?.scrollIntoView?.({ block: 'nearest' });
  }

  /** Ask for a re-bake after the last edit. */
  queueBake(delay = this.delay) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => { if (this.auto || delay === 0) this.onRebake?.(); }, delay);
  }

  render() {
    const beats = this.production.script.list();
    this.list.replaceChildren(...beats.map((beat, index) => this.row(beat, index, beats.length)));
    this.note.textContent = beats.length ? '' : 'The script is empty. Add a beat, or load the sample from the Debug menu.';
  }

  row(beat, index, count) {
    const row = el('div', `se-row${beat.id === this.selected ? ' selected' : ''}`);
    row.dataset.beat = beat.id;
    const head = el('div', 'se-head');
    const name = el('span', 'se-id', `${index + 1}`);
    const face = el('select'); face.title = 'Expression';
    for (const value of ['', ...EXPRESSIONS]) { const option = el('option', '', value || '(face)'); option.value = value; face.appendChild(option); }
    face.value = beat.face || '';
    const wait = el('input'); wait.type = 'number'; wait.min = '0'; wait.step = '0.1'; wait.placeholder = 'wait s'; wait.title = 'Pause after the beat, in seconds'; wait.value = beat.wait ?? '';
    const buttons = el('span', 'se-buttons');
    const button = (text, title, handler, disabled = false) => { const b = el('button', '', text); b.type = 'button'; b.title = title; b.disabled = disabled; b.addEventListener('click', handler); buttons.appendChild(b); };
    button('↑', 'Move up', () => { this.production.script.move(beat.id, index - 1); this.queueBake(0); }, index === 0);
    button('↓', 'Move down', () => { this.production.script.move(beat.id, index + 1); this.queueBake(0); }, index === count - 1);
    button('✕', 'Delete this beat', () => { this.production.script.remove(beat.id); this.queueBake(0); });
    head.append(name, face, wait, buttons);

    const say = el('textarea', 'se-say'); say.rows = 2; say.placeholder = 'What he says (leave empty for a silent beat)'; say.value = beat.say || '';
    const details = el('details');
    details.open = Boolean(beat.motions?.length);
    const summary = el('summary', '', `motions (${beat.motions?.length || 0})`);
    const motions = el('textarea', 'se-motions'); motions.rows = 5; motions.spellcheck = false; motions.value = beat.motions?.length ? JSON.stringify(beat.motions, null, 1) : '';
    const error = el('small', 'se-error');
    details.append(summary, motions, error);
    row.append(head, say, details);

    const commit = () => {
      const result = beatPatch({ say: say.value.trim(), face: face.value, wait: wait.value, motions: motions.value });
      error.textContent = result.ok ? '' : result.error;
      motions.classList.toggle('invalid', !result.ok);
      if (!result.ok) return;
      summary.textContent = `motions (${result.patch.motions?.length || 0})`;
      this.editing = true;
      try { this.production.script.update(beat.id, result.patch); } finally { this.editing = false; }
      this.queueBake();
    };
    for (const field of [say, face, wait, motions]) field.addEventListener('input', commit);
    row.addEventListener('focusin', () => { if (this.selected !== beat.id) this.select(beat.id); });
    return row;
  }
}
