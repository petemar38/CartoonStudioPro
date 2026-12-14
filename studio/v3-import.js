// Reads the set out of a Studio v3 project file (`format: "cornelius_project"`): the camera, stage cameras with their
// cut spans, the lighting, the image plate (backdrop) and the props. It does not read what v4 does not keep: clips,
// waypoints, trims, seam blends, contact pins, the audio studio, or the speech (re-speak the lines in a v4 script).
//
// Pure: takes the parsed JSON, returns a set (studio/set.js) and a report of what came across and what did not.
import { defaultSet, normalizeSet, addCamera, addCut, setLight } from './set.js';
import { PROP_TYPES, addProp } from './props.js';

const vec = (v) => (v && Number.isFinite(Number(v.x)) ? [Number(v.x), Number(v.y) || 0, Number(v.z) || 0] : Array.isArray(v) && v.length === 3 ? v.map(Number) : null);
const deg = (radiansOrDegrees) => { const n = Number(radiansOrDegrees) || 0; return Math.abs(n) <= Math.PI * 2 + 0.01 ? (n * 180) / Math.PI : n; };   // v3 stores mesh.rotation in radians

/** Which catalog type a v3 prop looks like, from its stock type, catalog id or name. */
export function propTypeFor(prop) {
  const text = `${prop.stockType || ''} ${prop.catalogId || ''} ${prop.name || ''}`.toLowerCase();
  const table = [['tv', /\b(tv|television|monitor|screen)\b/], ['chair', /chair|stool|seat/], ['table', /table|desk/], ['lamp', /lamp|light/], ['ball', /ball|sphere/], ['crate', /crate|box|cube/]];
  return table.find(([, pattern]) => pattern.test(text))?.[0] || null;
}

/** @returns { ok: true, set, report: { imported: string[], skipped: string[] } } | { ok: false, error } */
export function importV3Set(json) {
  if (!json || typeof json !== 'object' || json.format !== 'cornelius_project') return { ok: false, error: 'This is not a Studio v3 project (format "cornelius_project").' };
  const set = defaultSet();
  const imported = []; const skipped = [];
  const fps = Number(json.timeline?.fps) > 0 ? Number(json.timeline.fps) : 30;

  const lighting = json.calibration?.lighting;
  if (lighting && Number.isFinite(Number(lighting.azimuth))) {
    const az = (Number(lighting.azimuth) * Math.PI) / 180; const el = (Number(lighting.elevation) || 45) * Math.PI / 180; const r = 3.2;
    setLight(set, 'key', { position: [Math.sin(az) * Math.cos(el) * r, Math.sin(el) * r, Math.cos(az) * Math.cos(el) * r], ...(Number.isFinite(Number(lighting.keyIntensity)) ? { intensity: Number(lighting.keyIntensity) } : {}) });
    setLight(set, 'ambient', { ...(Number.isFinite(Number(lighting.ambientIntensity)) ? { intensity: Number(lighting.ambientIntensity) } : {}), ...(lighting.ambientColor ? { color: lighting.ambientColor } : {}) });
    imported.push('lighting (key direction and strength, ambient)');
    if (Array.isArray(lighting.stageLights) && lighting.stageLights.length) skipped.push(`${lighting.stageLights.length} extra stage light(s)`);
  }

  const position = vec(json.camera?.position); const target = vec(json.camera?.target);
  if (position && target) { addCamera(set, { name: 'v3 view', position, target, fov: 35 }); imported.push('the v3 viewport camera, as "v3 view"'); }

  let cuts = 0;
  for (const cam of Array.isArray(json.stageCameras) ? json.stageCameras : []) {
    const p = vec(cam?.position); const t = vec(cam?.target);
    if (!p || !t) { skipped.push(`stage camera ${cam?.name || cam?.id || '?'} (no position)`); continue; }
    const made = addCamera(set, { name: cam.name || cam.id, position: p, target: t, fov: Number(cam.fov) || 45 });
    for (const span of Array.isArray(cam.spans) ? cam.spans : []) if (span && span.enabled !== false && Number.isFinite(Number(span.startFrame))) { addCut(set, Number(span.startFrame) / fps, made.id); cuts += 1; }
  }
  const cameras = (json.stageCameras || []).length;
  if (cameras) imported.push(`${cameras} stage camera(s) and ${cuts} cut(s)`);

  for (const prop of Array.isArray(json.props) ? json.props : []) {
    const type = propTypeFor(prop);
    const p = vec(prop.position);
    if (!type || !p || !PROP_TYPES.includes(type)) { skipped.push(`prop ${prop?.name || prop?.id || '?'} (no matching prop in the catalog)`); continue; }
    const s = vec(prop.scale);
    addProp(set, type, { name: prop.name, position: [p[0], 0, p[2]], yaw: deg(prop.rotation?.y), scale: s ? s[0] : 1 });
  }
  const placed = set.props.length;
  if (placed) imported.push(`${placed} prop(s)`);

  if (typeof json.imagePlateUrl === 'string' && json.imagePlateUrl) { set.backdrop = { image: json.imagePlateUrl, name: json.imagePlateFilename || 'Backdrop' }; imported.push(`backdrop "${set.backdrop.name}" (${json.imagePlateUrl})`); }

  const dropped = [['clipBlocks', 'clip blocks'], ['waypoints', 'waypoints'], ['speechEvents', 'speech events (write them as beats instead)']].filter(([key]) => Array.isArray(json[key]) && json[key].length);
  for (const [key, label] of dropped) skipped.push(`${json[key].length} ${label}`);

  return { ok: true, set: normalizeSet(set), report: { imported, skipped } };
}

/** A small v3-shaped project for the debug menu and the tests: the pieces of `pt4_pilot` that carry over, plus a chair and a TV. */
export const V3_SAMPLE = Object.freeze({
  format: 'cornelius_project', version: '1.0', timeline: { fps: 12 },
  camera: { position: { x: 0, y: 1.2, z: 3.8 }, target: { x: 0, y: 0.9, z: 0 } },
  calibration: { lighting: { azimuth: 35, elevation: 55, keyIntensity: 1.8, ambientIntensity: 1.3, ambientColor: '#ffffff', stageLights: [] } },
  stageCameras: [{ id: 'cam_a', name: 'Close', fov: 30, position: { x: 0.3, y: 1.2, z: 1.6 }, target: { x: 0, y: 1, z: 0 }, spans: [{ id: 's1', startFrame: 24, endFrame: 60, enabled: true }] }],
  props: [
    { id: 'p1', name: 'Armchair', stockType: 'chair', position: { x: 0.8, y: 0, z: -0.4 }, rotation: { x: 0, y: -Math.PI / 2, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
    { id: 'p2', name: 'Wall TV', stockType: 'tv', position: { x: -1.2, y: 0, z: -1 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1.2, y: 1.2, z: 1.2 } },
    { id: 'p3', name: 'Mystery statue', position: { x: 0, y: 0, z: 1 } },
  ],
  imagePlateUrl: '/studiov4/studio/favicon.svg', imagePlateFilename: 'Lab',      // v3's own is /assets/scenes/lab.jpg; this one exists in v4
  clipBlocks: [{}, {}], waypoints: [{}], speechEvents: [{}],
});
