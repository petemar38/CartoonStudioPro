// Props and sockets, as data. A prop is a catalog type placed on the floor; a socket is a named point on it
// (a seat, a place to stand, a handle) that phases 6 and 7 aim acts at: "walk to chair1.entry", "sit chair1.seat".
// Marks are sockets that belong to the floor itself. Nothing here touches three.js.
//
// Units: the character is one unit tall (a cartoon: big head, short legs, hips at 0.43). A chair seat is 0.3 high, a table top 0.62.
// A prop's local frame: +y up, its front faces +z; `yaw` turns it about y (degrees, counter-clockwise seen from above).

/** Catalog entries: coloured primitives, so nothing needs a model file. kind: seat | entry | surface | hand | screen. */
export const PROP_CATALOG = Object.freeze({
  chair: {
    label: 'Chair', color: '#8a6a4a',
    parts: [                                                  // seat surface at 0.3, a little under his standing thigh height (0.37), so he sinks onto it
      { shape: 'box', size: [0.3, 0.04, 0.3], at: [0, 0.28, 0] },
      { shape: 'box', size: [0.3, 0.3, 0.04], at: [0, 0.45, -0.13] },
      ...[[-0.12, -0.12], [0.12, -0.12], [-0.12, 0.12], [0.12, 0.12]].map(([x, z]) => ({ shape: 'box', size: [0.04, 0.28, 0.04], at: [x, 0.14, z] })),
    ],
    sockets: [
      { id: 'seat', kind: 'seat', at: [0, 0.3, 0.02], yaw: 0 },
      { id: 'entry', kind: 'entry', at: [0, 0, 0.5], yaw: 180 },     // stand here, facing the chair
    ],
  },
  table: {
    label: 'Table', color: '#6b5a4a',
    parts: [
      { shape: 'box', size: [0.9, 0.04, 0.5], at: [0, 0.62, 0] },
      ...[[-0.4, -0.2], [0.4, -0.2], [-0.4, 0.2], [0.4, 0.2]].map(([x, z]) => ({ shape: 'box', size: [0.05, 0.6, 0.05], at: [x, 0.3, z] })),
    ],
    sockets: [
      { id: 'top', kind: 'surface', at: [0, 0.64, 0], yaw: 0 },
      { id: 'entry', kind: 'entry', at: [0, 0, 0.55], yaw: 180 },
    ],
  },
  crate: {
    label: 'Crate', color: '#b08850',
    parts: [{ shape: 'box', size: [0.26, 0.26, 0.26], at: [0, 0.13, 0] }],
    sockets: [{ id: 'grip', kind: 'hand', at: [0, 0.2, 0.14], yaw: 0 }, { id: 'entry', kind: 'entry', at: [0, 0, 0.36], yaw: 180 }],
  },
  ball: {
    label: 'Ball', color: '#d94f4f',
    parts: [{ shape: 'sphere', size: [0.14], at: [0, 0.14, 0] }],
    sockets: [{ id: 'grip', kind: 'hand', at: [0, 0.14, 0], yaw: 0 }, { id: 'entry', kind: 'entry', at: [0, 0, 0.24], yaw: 180 }],
  },
  lamp: {
    label: 'Floor lamp', color: '#c9c3b0',
    parts: [
      { shape: 'cylinder', size: [0.1, 0.1, 0.03], at: [0, 0.015, 0] },
      { shape: 'cylinder', size: [0.015, 0.015, 1.05], at: [0, 0.53, 0] },
      { shape: 'cylinder', size: [0.07, 0.13, 0.17], at: [0, 1.12, 0], color: '#f2e2a8' },
    ],
    sockets: [{ id: 'entry', kind: 'entry', at: [0, 0, 0.5], yaw: 180 }],
  },
  tv: {
    label: 'TV', color: '#22262e',
    parts: [
      { shape: 'box', size: [0.8, 0.46, 0.04], at: [0, 0.78, 0] },
      { shape: 'box', size: [0.24, 0.03, 0.15], at: [0, 0.015, 0] },
      { shape: 'box', size: [0.04, 0.5, 0.04], at: [0, 0.25, -0.02] },
      { shape: 'box', size: [0.74, 0.4, 0.01], at: [0, 0.78, 0.025], color: '#2a4a6a', screen: true },     // shows the prop's `image`
    ],
    sockets: [{ id: 'screen', kind: 'screen', at: [0, 0.78, 0.04], yaw: 0 }, { id: 'entry', kind: 'entry', at: [0, 0, 1.1], yaw: 180 }],
  },
});

export const PROP_TYPES = Object.freeze(Object.keys(PROP_CATALOG));

const num = (value, fallback, min = -Infinity, max = Infinity) => (Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback);
const hex = (value, fallback) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback);
const round = (value) => Math.round(value * 1e6) / 1e6;
const FLOOR_LIMIT = 6;

export function normalizeProp(prop) {
  if (!prop || typeof prop !== 'object' || typeof prop.id !== 'string' || !prop.id || !PROP_CATALOG[prop.type]) return null;
  const at = Array.isArray(prop.position) ? prop.position : [0, 0, 0];
  return {
    id: prop.id, type: prop.type, name: String(prop.name || PROP_CATALOG[prop.type].label),
    position: [num(at[0], 0, -FLOOR_LIMIT, FLOOR_LIMIT), 0, num(at[2], 0, -FLOOR_LIMIT, FLOOR_LIMIT)],   // props stand on the floor
    yaw: ((num(prop.yaw, 0) % 360) + 360) % 360,
    scale: num(prop.scale, 1, 0.1, 5),
    color: hex(prop.color, PROP_CATALOG[prop.type].color),
    image: typeof prop.image === 'string' && /^(\/|https?:\/\/)/.test(prop.image) && PROP_CATALOG[prop.type].parts.some((part) => part.screen) ? prop.image : null,   // only props with a screen
  };
}

export function normalizeMark(mark) {
  if (!mark || typeof mark !== 'object' || typeof mark.id !== 'string' || !mark.id) return null;
  const at = Array.isArray(mark.position) ? mark.position : [0, 0, 0];
  return { id: mark.id, name: String(mark.name || mark.id), position: [num(at[0], 0, -FLOOR_LIMIT, FLOOR_LIMIT), 0, num(at[2], 0, -FLOOR_LIMIT, FLOOR_LIMIT)], yaw: ((num(mark.yaw, 0) % 360) + 360) % 360 };
}

/** A path is a named polyline on the floor: { id, name, points: [[x, z], ...] } (two to twelve points). Walks can follow one. */
export function normalizePath(path) {
  if (!path || typeof path !== 'object' || typeof path.id !== 'string' || !path.id || !Array.isArray(path.points)) return null;
  const points = path.points.filter((p) => Array.isArray(p) && Number.isFinite(Number(p[0])) && Number.isFinite(Number(p[1]))).slice(0, 12)
    .map((p) => [num(p[0], 0, -FLOOR_LIMIT, FLOOR_LIMIT), num(p[1], 0, -FLOOR_LIMIT, FLOOR_LIMIT)]);
  return points.length >= 2 ? { id: path.id, name: String(path.name || path.id), points } : null;
}

const freshId = (prefix, taken) => { let n = 1; while (taken.some((item) => item.id === `${prefix}${n}`)) n += 1; return `${prefix}${n}`; };

export function addProp(set, type, { position = [0, 0, 0], yaw = 0, scale = 1, name, color } = {}) {
  if (!PROP_CATALOG[type]) throw new RangeError(`Unknown prop type "${type}". Known: ${PROP_TYPES.join(', ')}.`);
  const prop = normalizeProp({ id: freshId(type, set.props), type, name, position, yaw, scale, color });
  set.props.push(prop);
  return prop;
}

export function updateProp(set, id, patch) {
  const index = set.props.findIndex((prop) => prop.id === id);
  if (index < 0) throw new RangeError(`Unknown prop "${id}".`);
  set.props[index] = normalizeProp({ ...set.props[index], ...patch, id, type: set.props[index].type });
  return set.props[index];
}

export function removeProp(set, id) {
  const before = set.props.length;
  set.props = set.props.filter((prop) => prop.id !== id);
  return set.props.length !== before;
}

export function addMark(set, { name, position = [0, 0, 0], yaw = 0 } = {}) {
  const id = freshId('mark', set.marks);
  const mark = normalizeMark({ id, name: name || `Mark ${id.slice(4)}`, position, yaw });
  set.marks.push(mark);
  return mark;
}

export function updateMark(set, id, patch) {
  const index = set.marks.findIndex((mark) => mark.id === id);
  if (index < 0) throw new RangeError(`Unknown mark "${id}".`);
  set.marks[index] = normalizeMark({ ...set.marks[index], ...patch, id });
  return set.marks[index];
}

export function removeMark(set, id) {
  const before = set.marks.length;
  set.marks = set.marks.filter((mark) => mark.id !== id);
  return set.marks.length !== before;
}

export function addPath(set, { name, points = [[-1, 0.8], [0, -0.4], [1, 0.8]] } = {}) {
  const id = freshId('path', set.paths);
  const path = normalizePath({ id, name: name || `Path ${id.slice(4)}`, points });
  if (!path) throw new RangeError('A path needs at least two points [x, z].');
  set.paths.push(path);
  return path;
}

export function updatePath(set, id, patch) {
  const index = set.paths.findIndex((path) => path.id === id);
  if (index < 0) throw new RangeError(`Unknown path "${id}".`);
  const next = normalizePath({ ...set.paths[index], ...patch, id });
  if (!next) throw new RangeError('A path needs at least two points [x, z].');
  set.paths[index] = next;
  return next;
}

export function removePath(set, id) {
  const before = set.paths.length;
  set.paths = set.paths.filter((path) => path.id !== id);
  return set.paths.length !== before;
}

const rad = (degrees) => (degrees * Math.PI) / 180;

/** A point in a prop's own frame to world: scale, turn by yaw about y, move. Positive yaw turns +z toward +x. */
export function propPoint(prop, local) {
  const s = prop.scale; const a = rad(prop.yaw); const c = Math.cos(a); const sn = Math.sin(a);
  const [x, y, z] = [local[0] * s, local[1] * s, local[2] * s];
  return [round(prop.position[0] + x * c + z * sn), round(prop.position[1] + y), round(prop.position[2] - x * sn + z * c)];
}

/**
 * Everything acts can aim at: `{ id: 'chair1.seat', kind, prop, position, yaw }` for every socket, and
 * `{ id: 'mark1', kind: 'mark', position, yaw }` for every mark. `yaw` is the direction the socket faces, in the same
 * degrees as props (0 faces +z; 90 faces +x).
 */
export function listTargets(set) {
  const targets = [];
  for (const prop of set.props) {
    const top = Math.max(...PROP_CATALOG[prop.type].parts.map((part) => part.at[1] + (part.shape === 'sphere' ? part.size[0] : part.shape === 'cylinder' ? part.size[2] / 2 : part.size[1] / 2)));
    targets.push({ id: `${prop.id}.center`, kind: 'center', prop: prop.id, position: propPoint(prop, [0, top * 0.55, 0]), yaw: prop.yaw });   // what to look at
    for (const socket of PROP_CATALOG[prop.type].sockets) {
      targets.push({ id: `${prop.id}.${socket.id}`, kind: socket.kind, prop: prop.id, position: propPoint(prop, socket.at), yaw: ((prop.yaw + socket.yaw) % 360 + 360) % 360 });
    }
  }
  for (const mark of set.marks) targets.push({ id: mark.id, kind: 'mark', prop: null, position: [...mark.position], yaw: mark.yaw });
  for (const path of set.paths) targets.push({ id: path.id, kind: 'path', prop: null, path: path.points.map((p) => [...p]), position: [path.points.at(-1)[0], 0, path.points.at(-1)[1]], yaw: undefined });
  return targets;
}

/** One target by id ("chair1.seat", "mark2"), or a bare prop id ("chair1") meaning its entry socket, else the prop itself. */
export function findTarget(set, id) {
  const targets = listTargets(set);
  const exact = targets.find((target) => target.id === id);
  if (exact) return exact;
  const prop = set.props.find((item) => item.id === id);
  if (!prop) return null;
  return targets.find((target) => target.id === `${id}.entry`) || { id, kind: 'prop', prop: id, position: [...prop.position], yaw: prop.yaw };
}
