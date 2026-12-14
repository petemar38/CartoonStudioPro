// The set: everything on the stage that is not the character. Plain data, no three.js, so it is
// saved in the project, read back, and tested without a browser.
//
//   lights   a hemisphere "ambient" plus directional key / fill / rim, each editable
//   cameras  named viewpoints { id, name, position, target, fov }
//   cuts     [{ time, camera }]: from `time` on, that camera is the one on screen
//
//   props    catalog things on the floor (studio/props.js), each with sockets acts can aim at
//   marks    named spots on the floor
//   paths    named polylines on the floor that a walk can follow
//
//   backdrop a picture behind the stage, or null

import { normalizeProp, normalizeMark, normalizePath } from './props.js';

const vec3 = (value, fallback) => (Array.isArray(value) && value.length === 3 && value.every((n) => Number.isFinite(Number(n))) ? value.map(Number) : [...fallback]);
const number = (value, fallback, min = -Infinity, max = Infinity) => (Number.isFinite(Number(value)) ? Math.min(max, Math.max(min, Number(value))) : fallback);
const color = (value, fallback) => (typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value) ? value.toLowerCase() : fallback);

/** Studio lighting for three's physically based units (r155+). */
export const DEFAULT_LIGHTS = Object.freeze([
  { id: 'ambient', kind: 'hemisphere', name: 'Ambient', color: '#dfe8ff', ground: '#2a2f3a', intensity: 1.6 },
  { id: 'key', kind: 'directional', name: 'Key', color: '#fff1dc', intensity: 2.4, position: [-1.6, 2.6, 2.4] },
  { id: 'fill', kind: 'directional', name: 'Fill', color: '#b9d7ff', intensity: 0.8, position: [2.2, 1.2, 1.6] },
  { id: 'rim', kind: 'directional', name: 'Rim', color: '#ffffff', intensity: 1.1, position: [0.5, 2.2, -2.8] },
]);

/** The views the debug menu offers, as named cameras a set starts with. */
export const DEFAULT_CAMERAS = Object.freeze([
  { id: 'front', name: 'Front', position: [0, 0.65, 2.6], target: [0, 0.6, 0], fov: 35 },
  { id: 'three', name: 'Three-quarter', position: [1.35, 0.95, 2.2], target: [0, 0.62, 0], fov: 35 },
  { id: 'face', name: 'Face close-up', position: [0.15, 0.9, 1.3], target: [0, 0.85, 0], fov: 35 },
  { id: 'wide', name: 'Wide', position: [0, 1.7, 5.2], target: [0, 0.5, 0], fov: 35 },
]);

export function defaultSet() {
  return {
    lights: DEFAULT_LIGHTS.map((light) => ({ ...light, ...(light.position ? { position: [...light.position] } : {}) })),
    cameras: DEFAULT_CAMERAS.map((camera) => ({ ...camera, position: [...camera.position], target: [...camera.target] })),
    cuts: [],
    props: [],
    marks: [],
    paths: [],
    backdrop: null,
  };
}

function normalizeLight(light) {
  if (!light || typeof light !== 'object' || typeof light.id !== 'string') return null;
  const base = DEFAULT_LIGHTS.find((item) => item.id === light.id);
  const kind = light.kind === 'hemisphere' || light.kind === 'directional' ? light.kind : base?.kind;
  if (!kind) return null;
  const out = { id: light.id, kind, name: String(light.name || base?.name || light.id), color: color(light.color, base?.color || '#ffffff'), intensity: number(light.intensity, base?.intensity ?? 1, 0, 20) };
  if (kind === 'hemisphere') out.ground = color(light.ground, base?.ground || '#2a2f3a');
  else out.position = vec3(light.position, base?.position || [0, 2, 2]);
  return out;
}

function normalizeCamera(camera) {
  if (!camera || typeof camera !== 'object' || typeof camera.id !== 'string' || !camera.id) return null;
  return { id: camera.id, name: String(camera.name || camera.id), position: vec3(camera.position, [0, 0.65, 2.6]), target: vec3(camera.target, [0, 0.6, 0]), fov: number(camera.fov, 35, 5, 120) };
}

/** Make any JSON into a valid set: unknown or broken parts fall back to the defaults, cuts to unknown cameras are dropped. */
export function normalizeSet(json) {
  const set = defaultSet();
  if (!json || typeof json !== 'object') return set;
  if (Array.isArray(json.lights)) {
    const lights = json.lights.map(normalizeLight).filter(Boolean);
    set.lights = set.lights.map((light) => lights.find((item) => item.id === light.id) || light)
      .concat(lights.filter((light) => !set.lights.some((base) => base.id === light.id)));
  }
  if (Array.isArray(json.cameras)) {
    const cameras = json.cameras.map(normalizeCamera).filter(Boolean);
    const seen = new Set();
    set.cameras = cameras.filter((camera) => !seen.has(camera.id) && seen.add(camera.id));
  }
  if (Array.isArray(json.cuts)) set.cuts = cleanCuts(json.cuts, set.cameras);
  set.props = uniqueById((Array.isArray(json.props) ? json.props : []).map(normalizeProp).filter(Boolean));
  set.paths = uniqueById((Array.isArray(json.paths) ? json.paths : []).map(normalizePath).filter(Boolean));
  set.backdrop = normalizeBackdrop(json.backdrop);
  set.marks = uniqueById((Array.isArray(json.marks) ? json.marks : []).map(normalizeMark).filter(Boolean));
  return set;
}

/** A backdrop is a flat picture behind the stage: { image: url, name }. Only paths and http(s) urls are kept. */
function normalizeBackdrop(backdrop) {
  if (!backdrop || typeof backdrop.image !== 'string' || !/^(\/|https?:\/\/)/.test(backdrop.image)) return null;
  return { image: backdrop.image, name: String(backdrop.name || 'Backdrop') };
}

export function setBackdrop(set, backdrop) { set.backdrop = normalizeBackdrop(backdrop); return set.backdrop; }

const uniqueById = (items) => { const seen = new Set(); return items.filter((item) => !seen.has(item.id) && seen.add(item.id)); };

function cleanCuts(cuts, cameras) {
  const ids = new Set(cameras.map((camera) => camera.id));
  const byTime = new Map();                                   // one cut per instant: the later one wins
  for (const cut of cuts) {
    if (!cut || !Number.isFinite(Number(cut.time)) || !ids.has(cut.camera)) continue;
    const time = Math.max(0, Number(cut.time));
    byTime.set(Math.round(time * 1e6), { time, camera: cut.camera });
  }
  return [...byTime.values()].sort((a, b) => a.time - b.time);
}

/** The camera on screen at `time`: the last cut at or before it, or null before the first cut (the viewport's own view). */
export function cameraAt(set, time) {
  let id = null;
  for (const cut of set.cuts) { if (cut.time <= time + 1e-9) id = cut.camera; else break; }
  return id ? set.cameras.find((camera) => camera.id === id) || null : null;
}

// ---- edits (each returns what it made or changed; the caller notifies) ---------------------------

export function setLight(set, id, patch) {
  const light = set.lights.find((item) => item.id === id);
  if (!light) throw new RangeError(`Unknown light "${id}".`);
  const next = normalizeLight({ ...light, ...patch, id });
  Object.assign(light, next);
  return light;
}

export function addCamera(set, { name, position, target, fov = 35 }) {
  let n = set.cameras.length + 1;
  while (set.cameras.some((camera) => camera.id === `cam${n}`)) n += 1;
  const camera = normalizeCamera({ id: `cam${n}`, name: name || `Camera ${n}`, position, target, fov });
  set.cameras.push(camera);
  return camera;
}

export function updateCamera(set, id, patch) {
  const index = set.cameras.findIndex((camera) => camera.id === id);
  if (index < 0) throw new RangeError(`Unknown camera "${id}".`);
  set.cameras[index] = normalizeCamera({ ...set.cameras[index], ...patch, id });
  return set.cameras[index];
}

export function removeCamera(set, id) {
  const before = set.cameras.length;
  set.cameras = set.cameras.filter((camera) => camera.id !== id);
  set.cuts = set.cuts.filter((cut) => cut.camera !== id);
  return set.cameras.length !== before;
}

/** Cut to `camera` at `time`. A cut already at that instant is replaced. */
export function addCut(set, time, camera) {
  if (!set.cameras.some((item) => item.id === camera)) throw new RangeError(`Unknown camera "${camera}".`);
  set.cuts = cleanCuts([...set.cuts, { time, camera }], set.cameras);
  return set.cuts.find((cut) => Math.abs(cut.time - Math.max(0, time)) < 1e-9);
}

export function removeCut(set, time) {
  const before = set.cuts.length;
  set.cuts = set.cuts.filter((cut) => Math.abs(cut.time - time) > 1e-6);
  return set.cuts.length !== before;
}

export function cloneSet(set) { return JSON.parse(JSON.stringify(set)); }
