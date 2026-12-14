// The Props block of the side panel: add props and marks, edit x / z / turn in numbers, remove. Dragging on the
// floor is in prop-view.js. Both go through the production, so they land in the project.
import { PROP_CATALOG, PROP_TYPES } from './props.js';

export class PropPanel {
  constructor({ type, add, addMark, addPath, sockets, list, note, production, layer }) {
    Object.assign(this, { list, note, production, layer });
    type.replaceChildren(...PROP_TYPES.map((name) => Object.assign(document.createElement('option'), { value: name, textContent: PROP_CATALOG[name].label })));
    add.addEventListener('click', () => { const prop = production.addProp(type.value, { position: [Math.random() * 1.6 - 0.8, 0, -0.6 - Math.random() * 0.8] }); this.select(prop.id); });
    addMark.addEventListener('click', () => { const mark = production.addMark({ position: [Math.random() * 1.6 - 0.8, 0, 0.6 + Math.random() * 0.6] }); note.textContent = `Added ${mark.name}.`; });
    addPath.addEventListener('click', () => { const path = production.addPath({ points: [[-1.2 + Math.random() * 0.4, 0.8], [0, -0.5 - Math.random() * 0.4], [1.2 - Math.random() * 0.4, 0.8]] }); note.textContent = `Added ${path.name}: drag its dots; green is the start, gold the end.`; });
    sockets.addEventListener('change', () => layer.toggleSockets(production.set, sockets.checked));
    production.onChange((what) => { if (what === 'set' || what === 'project') { layer.sync(production.set); this.render(); } });
    layer.sync(production.set);
    this.render();
  }

  select(id) { this.layer.select(id, this.production.set); this.render(); }

  row(item, kind) {
    const row = document.createElement('div');
    row.className = `prop-row${item.id === this.layer.selected ? ' selected' : ''}`;
    row.dataset[kind] = item.id;
    row.innerHTML = '<span class="prop-name"></span><input type="number" step="0.1" data-f="x" aria-label="x"><input type="number" step="0.1" data-f="z" aria-label="z"><input type="number" step="15" data-f="yaw" aria-label="turn"><button type="button" aria-label="Remove">×</button>';
    row.querySelector('.prop-name').textContent = `${item.name} (${item.id})`;
    row.querySelector('[data-f=x]').value = item.position[0].toFixed(2);
    row.querySelector('[data-f=z]').value = item.position[2].toFixed(2);
    row.querySelector('[data-f=yaw]').value = Math.round(item.yaw);
    const update = (patch) => (kind === 'prop' ? this.production.updateProp(item.id, patch) : this.production.updateMark(item.id, patch));
    row.querySelector('.prop-name').addEventListener('click', () => { if (kind === 'prop') this.select(item.id); });
    row.addEventListener('change', (event) => {
      const field = event.target.dataset?.f; if (!field) return;
      const value = Number(event.target.value);
      update(field === 'yaw' ? { yaw: value } : { position: field === 'x' ? [value, 0, item.position[2]] : [item.position[0], 0, value] });
    });
    row.querySelector('button').addEventListener('click', () => (kind === 'prop' ? this.production.removeProp(item.id) : this.production.removeMark(item.id)));
    return row;
  }

  pathRow(path) {
    const row = document.createElement('div');
    row.className = 'prop-row path-row';
    row.dataset.path = path.id;
    row.innerHTML = '<span class="prop-name"></span><button type="button" data-do="more" title="Add a point at the end">+ point</button><button type="button" data-do="less" title="Remove the last point">- point</button><span></span><button type="button" aria-label="Remove">×</button>';
    row.querySelector('.prop-name').textContent = `${path.name} (${path.id}, ${path.points.length} points)`;
    row.addEventListener('click', (event) => {
      const action = event.target.closest('button')?.dataset.do;
      const last = path.points.at(-1);
      if (action === 'more') this.production.updatePath(path.id, { points: [...path.points, [Math.min(6, last[0] + 0.6), last[1]]].slice(0, 12) });
      else if (action === 'less' && path.points.length > 2) this.production.updatePath(path.id, { points: path.points.slice(0, -1) });
      else if (event.target.closest('button[aria-label=Remove]')) this.production.removePath(path.id);
    });
    return row;
  }

  render() {
    const { props, marks } = this.production.set;
    const { paths } = this.production.set;
    this.list.replaceChildren(...props.map((prop) => this.row(prop, 'prop')), ...marks.map((mark) => this.row(mark, 'mark')), ...paths.map((path) => this.pathRow(path)));
  }
}
