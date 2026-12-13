// The Audio panel: the mixer (master, speech, sfx, music), the stock sounds the
// server offers (v3's /api/audio/stock), and the clips on the audio lane.
// Clips are added at the playhead (sound effects) or at 0 (music); drag them on
// the timeline to move them.
const el = (tag, className, text) => { const node = document.createElement(tag); if (className) node.className = className; if (text !== undefined) node.textContent = text; return node; };

export class AudioPanel {
  /**
   * @param options { elements: { on, mixer, stock, clips, note }, production, playback (AudioPlayback), sync (AudioSync), actor, fetchImpl }
   */
  constructor({ elements, production, playback, sync, actor, fetchImpl = (...args) => globalThis.fetch(...args) }) {
    Object.assign(this, { elements, production, playback, sync, actor, fetchImpl });
    this.buildMixer();
    elements.on.addEventListener('change', () => sync.setEnabled(elements.on.checked));
    production.onChange((what) => { if (['audio', 'project'].includes(what)) this.renderClips(); });
    this.renderClips();
    this.loadStock();
  }

  buildMixer() {
    const { mixer } = this.playback;
    const rows = [['Master', mixer.master], ['Speech', mixer.buses.speech], ['Sound fx', mixer.buses.sfx], ['Music', mixer.buses.music]];
    this.elements.mixer.replaceChildren(...rows.flatMap(([label, bus]) => {
      const name = el('label', '', label);
      const slider = document.createElement('input');
      slider.type = 'range'; slider.min = '0'; slider.max = '1.5'; slider.step = '0.05'; slider.value = String(bus.volume);
      slider.setAttribute('aria-label', `${label} volume`);
      slider.addEventListener('input', () => { bus.volume = Number(slider.value); this.playback.applyMixer(); });
      return [name, slider];
    }));
  }

  async loadStock() {
    try {
      const response = await this.fetchImpl('/api/audio/stock');
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const { stock } = await response.json();
      this.stock = stock.filter((item) => item.category === 'sfx' || item.category === 'bgm');
      this.elements.stock.replaceChildren(...this.stock.map((item) => {
        const row = el('div', 'stock-item');
        const add = el('button', '', item.category === 'bgm' ? '+ Music at 0' : '+ At playhead');
        add.type = 'button';
        add.addEventListener('click', () => this.add(item));
        row.append(el('span', '', `${item.name} (${item.duration}s)`), add);
        return row;
      }));
      this.elements.note.textContent = '';
    } catch (error) {
      this.elements.note.textContent = `No stock sounds (${error.message}). Speech still plays.`;
    }
  }

  add(item) {
    const music = item.category === 'bgm';
    return this.production.addAudio({ lane: music ? 'music' : 'sfx', url: item.url, name: item.name, duration: item.duration, start: music ? 0 : (this.actor.playback?.time ?? 0), gain: 1 });
  }

  renderClips() {
    this.elements.clips.replaceChildren(...this.production.audio.map((clip) => {
      const row = el('div', 'clip');
      const remove = el('button', '', '✕'); remove.type = 'button'; remove.title = 'Remove from the lane';
      remove.addEventListener('click', () => this.production.removeAudio(clip.id));
      row.append(el('span', '', `${clip.lane} · ${clip.name || clip.url} · ${clip.start.toFixed(2)} s`), remove);
      return row;
    }));
  }
}
