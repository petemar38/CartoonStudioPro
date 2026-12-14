// The "act" key of a beat in the studio: what Cornelius does on the stage floor.
//
//   { "say": "Over here.", "act": { "do": "walk", "to": "chair1" } }
//   { "act": [ { "do": "walk", "to": "mark1" }, { "do": "turn", "to": "viewer" } ] }
//   { "act": "walk center" }          { "act": { "walk": [1.2, 0.5] } }
//
// Where: a prop or socket id from the [set] line ("chair1", "chair1.entry", "table1.top"), a mark ("mark2"), a path
// ("path1"), a place (center, left, right, front, back), or a point [x, z] in metres on the floor.
// Like the rest of the protocol this forgives how a small model writes things and says what it changed in `warnings`.
// (core/desktop-protocol.js is the same idea for the avatar's desktop and stays as it is.)

export const STAGE_ACTS = Object.freeze({
  walk: { about: 'walk to a place, a prop, a mark or along a path', params: ['to', 'face', 'speed'] },
  turn: { about: 'turn on the spot to face something', params: ['to'] },
  sit: { about: 'sit down on a seat (walks there first)', params: ['to'] },
  stand: { about: 'get up from where you are sitting', params: [] },
  look: { about: 'look at a prop, a mark, a place, the viewer, or back ahead', params: ['to'] },
  grab: { about: 'pick up a prop that has a hand socket (walks there first)', params: ['to'] },
  release: { about: 'put down what you carry: on a surface, a mark, a point, or just ahead of you', params: ['to'] },
  stop: { about: 'stop where you are', params: [] },
});
export const STAGE_VERBS = Object.freeze(Object.keys(STAGE_ACTS));
export const STAGE_ALIASES = Object.freeze({
  go: 'walk', goto: 'walk', go_to: 'walk', walk_to: 'walk', move: 'walk', move_to: 'walk', stroll: 'walk', run: 'walk', head: 'walk', approach: 'walk',
  sit_down: 'sit', sit_on: 'sit', take_a_seat: 'sit', stand_up: 'stand', get_up: 'stand', rise: 'stand',
  pick_up: 'grab', pickup: 'grab', take: 'grab', hold: 'grab', put_down: 'release', putdown: 'release', drop: 'release', set_down: 'release', let_go: 'release',
  glance: 'look', gaze: 'look', watch: 'look', look_at: 'look',
  face: 'turn', turn_to: 'turn', turn_toward: 'turn', turn_towards: 'turn', halt: 'stop', wait: 'stop',
});
export const STAGE_PLACES = Object.freeze({ center: [0, 0], centre: [0, 0], middle: [0, 0], left: [-1.2, 0], right: [1.2, 0], front: [0, 1.2], back: [0, -1.2] });
export const STAGE_LIMITS = Object.freeze({ perBeat: 4, queue: 12, floor: 6, speed: [0.4, 1.8], seconds: 60 });

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const slug = (v) => String(v).trim().toLowerCase().replace(/[\s-]+/g, '_');
const num = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));

export function stageVerb(word) {
  if (typeof word !== 'string') return null;
  const name = slug(word);
  return STAGE_VERBS.includes(name) ? name : STAGE_ALIASES[name] || null;
}

/** Read a "where": a point, a place word, or a name. Returns { point } | { place } | { id } | null. */
function readWhere(value) {
  if (value === undefined || value === null) return null;
  if (Array.isArray(value) && value.length >= 2 && value.slice(0, 2).every((n) => Number.isFinite(num(n)))) return { point: [num(value[0]), num(value[1])] };
  if (isObject(value)) {
    if (Number.isFinite(num(value.x)) && Number.isFinite(num(value.z ?? value.y))) return { point: [num(value.x), num(value.z ?? value.y)] };
    return readWhere(value.id ?? value.name ?? value.target ?? value.prop ?? value.mark ?? value.place ?? null);
  }
  if (typeof value === 'string') {
    const text = value.trim();
    if (!text) return null;
    if (slug(text) in STAGE_PLACES) return { place: slug(text) };
    const pair = text.match(/^\(?\s*(-?\d+(?:\.\d+)?)\s*[, ]\s*(-?\d+(?:\.\d+)?)\s*\)?$/);
    if (pair) return { point: [Number(pair[1]), Number(pair[2])] };
    return { id: text.toLowerCase().replace(/\s+/g, '') };
  }
  return null;
}

/** The facing for the end of a walk or a turn: degrees, 'keep', 'viewer', or a name to face. */
function readFacing(value) {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string' && ['keep', 'same', 'travel', 'heading'].includes(slug(value))) return 'keep';
  if (typeof value === 'string' && ['viewer', 'camera', 'front', 'audience', 'us'].includes(slug(value))) return 'viewer';
  if (Number.isFinite(num(value))) return ((num(value) % 360) + 360) % 360;
  const where = readWhere(value);
  return where ? { toward: where } : undefined;
}

function normalizeAct(raw, label, warnings, known) {
  let source = raw;
  if (typeof source === 'string') {
    const words = source.trim().split(/\s+/);
    source = { do: words[0], to: words.length > 1 ? words.slice(1).join(' ') : undefined };
  }
  if (!isObject(source)) { warnings.push(`${label}: not an act; ignored.`); return null; }
  if (source.do === undefined && source.act === undefined && source.action === undefined && source.verb === undefined) {
    const key = Object.keys(source).find((name) => stageVerb(name));
    if (key) {
      const verb = stageVerb(key); const value = source[key];
      source = isObject(value) ? { ...value, do: verb } : value === true || value === null || value === '' ? { do: verb } : { do: verb, to: value };
    }
  }
  const word = source.do ?? source.act ?? source.action ?? source.verb;
  const verb = stageVerb(word);
  if (!verb) { warnings.push(`${label}: unknown act ${JSON.stringify(word ?? null)}; ignored.`); return null; }
  const act = { do: verb };
  if (verb === 'stop' || verb === 'stand') return act;

  const to = readWhere(source.to ?? source.target ?? source.at ?? source.toward ?? source.where ?? source.place ?? source.mark ?? source.prop ?? source.path ?? source.position);
  if (verb === 'turn' && to === null) {
    const facing = readFacing(source.face ?? source.yaw ?? source.angle ?? source.degrees ?? source.direction ?? source.to);
    if (facing === undefined) { warnings.push(`${label}: "turn" needs something to face (a prop, a mark, "viewer") or a direction in degrees.`); return null; }
    act.to = facing === 'viewer' ? { viewer: true } : typeof facing === 'number' ? { yaw: facing } : facing.toward ? facing.toward : null;
    if (!act.to) { warnings.push(`${label}: could not read what to turn toward.`); return null; }
  } else if (to === null && verb === 'release') {
    return act;
  } else if (verb === 'look' && to?.id && ['ahead', 'forward', 'off', 'none', 'straight'].includes(to.id)) {
    act.to = { ahead: true };
  } else if (to === null) {
    const facing = verb === 'turn' ? readFacing(source.to) : undefined;
    if (verb === 'turn' && typeof facing === 'number') act.to = { yaw: facing };
    else { warnings.push(`${label}: "${verb}" needs a "to" (a prop, a mark, a place or [x, z]).`); return null; }
  } else if ((verb === 'turn' || verb === 'look') && to.id && ['viewer', 'camera', 'audience', 'us'].includes(to.id)) act.to = { viewer: true };
  else act.to = to;

  if (act.to?.point) {
    const [x, z] = act.to.point;
    const cx = clamp(x, -STAGE_LIMITS.floor, STAGE_LIMITS.floor); const cz = clamp(z, -STAGE_LIMITS.floor, STAGE_LIMITS.floor);
    if (cx !== x || cz !== z) { warnings.push(`${label}: [${x}, ${z}] is off the floor; moved to [${cx}, ${cz}].`); act.to = { point: [cx, cz] }; }
  }
  if (act.to?.id && known && !known(act.to.id)) warnings.push(`${label}: "${act.to.id}" is not on the stage right now; it will be skipped unless it is added before the act runs.`);

  if (verb === 'walk') {
    const face = readFacing(source.face ?? source.facing ?? source.then);
    if (face !== undefined) act.face = face;
    const speed = source.speed ?? source.pace;
    const named = { slow: 0.6, slowly: 0.6, normal: 1, fast: 1.5, quick: 1.5, quickly: 1.5, run: 1.8 }[typeof speed === 'string' ? slug(speed) : ''];
    const value = named ?? num(speed);
    if (speed !== undefined) { if (Number.isFinite(value)) act.speed = clamp(value, ...STAGE_LIMITS.speed); else warnings.push(`${label}: speed needs a number.`); }
    if (typeof word === 'string' && slug(word) === 'run' && act.speed === undefined) act.speed = 1.6;
  }
  return act;
}

/**
 * Normalise the value of a beat's "act" key into a list of acts: { do: 'walk'|'turn'|'stop', to?, face?, speed? }.
 * `to` is { id } | { place } | { point: [x, z] } | { yaw } | { viewer: true }.
 * @param known optional (id) -> boolean, used only to warn about a name that is not on the stage
 */
export function normalizeStageActs(raw, warnings = [], known = null) {
  if (raw === undefined || raw === null || raw === false) return [];
  const list = Array.isArray(raw) ? raw : [raw];
  const acts = [];
  list.slice(0, STAGE_LIMITS.perBeat).forEach((entry, index) => {
    const act = normalizeAct(entry, list.length > 1 ? `act ${index + 1}` : 'act', warnings, known);
    if (act) acts.push(act);
  });
  if (list.length > STAGE_LIMITS.perBeat) warnings.push(`only the first ${STAGE_LIMITS.perBeat} acts of a beat are used.`);
  return acts;
}

/** A "where" in the form a person would write it: the inverse of what normalizeStageActs reads. */
function authorWhere(to) {
  if (!to) return undefined;
  if (to.id) return to.id;
  if (to.point) return [...to.point];
  if (to.place) return to.place;
  if (to.viewer) return 'viewer';
  if (to.ahead) return 'ahead';
  if (to.yaw !== undefined) return to.yaw;
  return undefined;
}

/** One normalised act back into the authoring form a script keeps ({ do: 'walk', to: 'chair1' }); normalising it again gives the same act. */
export function authorAct(act) {
  const out = { do: act.do };
  const to = authorWhere(act.to);
  if (to !== undefined) out.to = to;
  if (act.face !== undefined) out.face = typeof act.face === 'object' && act.face?.toward ? authorWhere(act.face.toward) : act.face;
  if (act.speed !== undefined) out.speed = act.speed;
  return out;
}
