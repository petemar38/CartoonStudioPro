// The Set block of the side panel: light sliders, the camera list with "go / use view / cut here / remove",
// and a switch for following the cuts. It edits the production's set; the stage is updated by `follow`.
import { defaultSet } from './set.js';

export class SetPanel {
  /** @param options { root: {lights, cameras, add, reset, note}, production, view, actor } */
  constructor({ lights, cameras, add, reset, note, backdrop, v3File, production, view, actor }) {
    Object.assign(this, { lights, cameras, note, production, view, actor });
    backdrop.set.addEventListener('click', () => { const url = backdrop.url.value.trim(); this.say(production.setBackdrop({ image: url, name: url.split('/').pop() }) ? `Backdrop ${url}.` : 'A backdrop needs a path (/...) or an http(s) address.'); });
    backdrop.clear.addEventListener('click', () => { production.setBackdrop(null); backdrop.url.value = ''; this.say('No backdrop.'); });
    v3File.addEventListener('change', async () => {
      const file = v3File.files[0]; if (!file) return;
      try { const report = production.importV3(JSON.parse(await file.text())); this.say(`Imported: ${report.imported.join('; ') || 'nothing'}.${report.skipped.length ? ` Left out: ${report.skipped.join('; ')}.` : ''}`); const cam = production.set.cameras.find((c) => c.name === 'v3 view'); if (cam) view.applyCamera(cam); backdrop.url.value = production.set.backdrop?.image || ''; }
      catch (error) { this.say(`Could not import: ${error.message}`); }
      v3File.value = '';
    });
    add.addEventListener('click', () => { const camera = production.addCamera(view.cameraSpec()); this.say(`Saved ${camera.name}.`); });
    reset.addEventListener('click', () => { for (const light of defaultSet().lights) production.setLight(light.id, light); this.say('Lights reset.'); });
    production.onChange((what) => { if (what === 'set' || what === 'project') this.render(); });
    this.render();
  }

  say(text) { this.note.textContent = text; }

  /** Time a "cut here" lands on: the playhead of the baked track, else the start. */
  cutTime() { return this.actor.playback?.time ?? 0; }

  render() {
    const { set } = this.production;
    this.lights.replaceChildren(...set.lights.map((light) => {
      const row = document.createElement('div');
      row.className = 'set-row';
      row.innerHTML = '<span></span><input type="range" min="0" max="5" step="0.05"><output></output><input type="color">';
      const [name, range, out, color] = row.children;
      name.textContent = light.name;
      range.value = light.intensity; out.textContent = light.intensity.toFixed(1); color.value = light.color;
      range.setAttribute('aria-label', `${light.name} intensity`); color.setAttribute('aria-label', `${light.name} colour`);
      range.addEventListener('input', () => { out.textContent = Number(range.value).toFixed(1); this.production.setLight(light.id, { intensity: Number(range.value) }); });
      color.addEventListener('input', () => this.production.setLight(light.id, { color: color.value }));
      return row;
    }));
    this.cameras.replaceChildren(...set.cameras.map((camera) => {
      const row = document.createElement('div');
      row.className = 'cam-row';
      row.dataset.camera = camera.id;
      row.innerHTML = '<span class="cam-name"></span><button type="button" data-do="go">Go</button><button type="button" data-do="use" title="Replace this camera with the current view">Use view</button><button type="button" data-do="cut" title="Cut to this camera at the playhead">Cut here</button><button type="button" data-do="del" aria-label="Remove camera">×</button>';
      row.querySelector('.cam-name').textContent = camera.name;
      row.addEventListener('click', (event) => {
        const action = event.target.closest('button')?.dataset.do;
        if (action === 'go') this.view.applyCamera(camera);
        else if (action === 'use') { this.production.updateCamera(camera.id, this.view.cameraSpec()); this.say(`${camera.name} now uses the current view.`); }
        else if (action === 'cut') { const time = this.cutTime(); this.production.addCut(time, camera.id); this.say(`Cut to ${camera.name} at ${time.toFixed(2)} s.`); }
        else if (action === 'del') this.production.removeCamera(camera.id);
      });
      return row;
    }));
  }
}

/**
 * Keeps the stage in step with the set: lights follow edits, and while a baked track is showing (scrubbing or playing)
 * the camera follows the cuts. Before the first cut, and when `enabled()` is false, the viewport is left to the user.
 */
export function followSet({ production, view, actor, enabled = () => true }) {
  const lights = () => view.applyLights(production.set.lights);
  const camera = (reason) => {
    if (reason === 'seek' || reason === 'load' || reason === 'clear') view.cutId = null;      // a jump puts the cut camera back even if the user orbited
    if (!enabled() || !actor.playback) return;
    const cam = production.cameraAt(actor.playback.time);
    if (cam && view.cutId !== cam.id + JSON.stringify(cam)) { view.cutId = cam.id + JSON.stringify(cam); view.applyCamera(cam); }
    if (!cam) view.cutId = null;
  };
  production.onChange((what) => { if (what === 'set' || what === 'project') { lights(); view.cutId = null; camera(); } });
  actor.onPlayback((reason) => camera(reason));
  lights();
}
