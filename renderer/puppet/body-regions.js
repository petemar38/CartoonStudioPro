// Where the parts of a body are, read from the skeleton rather than from how the
// skin weights happen to be split.
//
// The reference rig's collision body (body.js) takes "the chest" to be the skin
// its Spine2 bone moves most, and so on. That holds for that asset. Another rig
// may weight the front of the chest to the clavicles, the top of the upper arm
// to the shoulder, the hip sides to the thighs - the capsules fitted that way
// come out a centimetre thin or collapse to a point, and landmark rays aimed at
// "skin of Spine2" find the character's back. For those characters (fit
// 'regions') the trunk is cut into bands between the joints, limbs take the
// skin that lies along them, and landmark rays may land on any skin of the
// region they belong to.
//
// Used once, when a character's body is fitted (never per frame); synchronous.
import * as THREE from 'three';

const ARM_CHAIN = (side) => [`arm_${side}`, `forearm_${side}`, `hand_${side}`, `finger1_${side}`, `finger2_${side}`, `finger3_${side}`, `fingerEnd_${side}`];
const LOWER_LEG = (side) => [`leg_${side}`, `foot_${side}`, `toe_${side}`, `toeEnd_${side}`];
/** Skin a landmark on the trunk or the legs may lie on: anything but the arms (which hang beside the body in an A-pose) and the head. */
const TRUNK_AND_LEGS = Object.freeze(['hips', 'spine', 'spine1', 'spine2', 'neck', 'clavicle_l', 'clavicle_r', 'upleg_l', 'upleg_r', 'leg_l', 'leg_r', 'foot_l', 'foot_r', 'toe_l', 'toe_r']);
const HEAD_AND_NECK = Object.freeze(['head', 'neck']);
/** Share of the upper arm, from the shoulder joint, that is left to the torso (the armpit and the shoulder cap). */
const UPPER_ARM_START = 0.15;
/** Skin further than this from the upper arm's axis, in upper-arm lengths, is not the arm. */
const UPPER_ARM_REACH = 0.6;
/**
 * A capsule is a robust box around a part; it does not need every vertex of a scanned mesh.
 * Meshes with more vertices than this are read through an evenly spaced sample of about this size.
 */
const FIT_SAMPLE = 60000;

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/** Joint heights, widths and bone groups of a body; measured once and kept on it. */
function measure(body) {
  if (body.regions) return body.regions;
  const { rig, vertices, dominant } = body;
  const at = (key) => rig.restWorldPos[rig.index[key]];
  const set = (keys) => new Set(keys.map((key) => rig.index[key]));
  const centre = at('hips').x;
  const head = rig.index.head;
  // Every `stride`-th vertex: what the capsules are fitted to (all of them for a mesh of ordinary density).
  const stride = Math.max(1, Math.floor(vertices.length / FIT_SAMPLE));
  const xs = []; const ys = []; const zs = [];
  for (let i = 0; i < vertices.length; i += stride) if (dominant[i] === head) { xs.push(vertices[i].x); ys.push(vertices[i].y); zs.push(vertices[i].z); }
  body.regions = {
    centre,
    stride,
    arms: set([...ARM_CHAIN('l'), ...ARM_CHAIN('r')]),
    lowerLegs: set([...LOWER_LEG('l'), ...LOWER_LEG('r')]),
    upperLegs: set(['upleg_l', 'upleg_r']),
    head: set(['head', 'headEnd']),
    shoulderHalfWidth: (Math.abs(at('arm_l').x - centre) + Math.abs(at('arm_r').x - centre)) / 2,
    y: { spine: at('spine').y, spine2: at('spine2').y, neck: at('neck').y, head: at('head').y, hip: (at('upleg_l').y + at('upleg_r').y) / 2 },
    thigh: (rig.lengths.thigh_l + rig.lengths.thigh_r) / 2,
    // The head's skin: where its sides, its crown and its front are.
    skull: xs.length >= 8
      ? { x0: percentile(xs, 0.02), x1: percentile(xs, 0.98), top: percentile(ys, 0.98), front: percentile(zs, 0.98) }
      : { x0: at('head').x - 0.05 * body.height, x1: at('head').x + 0.05 * body.height, top: at('headEnd').y, front: at('head').z + 0.05 * body.height },
    nose: null,
  };
  return body.regions;
}

/** Slices the centre line of the face is cut into to find the nose (per head height searched). */
const PROFILE_SLICES = 24;
/** Share of the head's half width, either side of the centre line, that counts as the centre line. */
const PROFILE_BAND = 0.12;

/**
 * Height of the tip of the nose: on the centre line of the head's skin, the slice whose front is
 * furthest forward, between the two heights `search` gives (head heights above the head joint).
 * Null if there is no skin there to look at.
 */
function noseHeight(body, search) {
  const region = measure(body);
  const key = search.join(':');
  if (region.nose?.key === key) return region.nose.y;
  const { rig, vertices, dominant } = body;
  const { skull } = region;
  const joint = rig.restWorldPos[rig.index.head];
  const height = skull.top - joint.y;
  const middle = (skull.x0 + skull.x1) / 2; const band = PROFILE_BAND * (skull.x1 - skull.x0) / 2;
  const from = joint.y + search[0] * height; const span = (search[1] - search[0]) * height;
  const front = new Float64Array(PROFILE_SLICES).fill(-Infinity);
  const wanted = new Set([rig.index.head, rig.index.neck]);
  for (let i = 0; i < vertices.length; i += 1) {
    if (!wanted.has(dominant[i])) continue;
    const v = vertices[i];
    if (Math.abs(v.x - middle) > band) continue;
    const slice = Math.floor(((v.y - from) / span) * PROFILE_SLICES);
    if (slice >= 0 && slice < PROFILE_SLICES && v.z > front[slice]) front[slice] = v.z;
  }
  let best = -1;
  for (let slice = 0; slice < PROFILE_SLICES; slice += 1) if (front[slice] > (best < 0 ? -Infinity : front[best])) best = slice;
  region.nose = { key, y: best < 0 ? null : from + ((best + 0.5) / PROFILE_SLICES) * span };
  return region.nose.y;
}

/**
 * The skin a collision capsule is fitted to, for a body whose weights are not split like the reference's.
 * @param body  BodyModel (rig, vertices and dominant bones already set)
 * @param def   an entry of body.js CAPSULE_DEFS
 * @returns THREE.Vector3[] (bind-pose points in model space)
 */
export function regionCapsulePoints(body, def) {
  const { rig, vertices, dominant } = body;
  const region = measure(body);
  const points = [];
  const collect = (accept) => { for (let i = 0; i < vertices.length; i += region.stride) if (accept(vertices[i], dominant[i])) points.push(vertices[i]); return points; };
  const dominatedBy = (keys) => { const wanted = new Set(keys.map((key) => rig.index[key])); return collect((_, bone) => wanted.has(bone)); };
  const trunk = (bone) => !region.arms.has(bone) && !region.lowerLegs.has(bone) && !region.upperLegs.has(bone) && !region.head.has(bone);
  const { y, centre, shoulderHalfWidth } = region;

  switch (def.id) {
    case 'chest':                 // between the shoulder joints, from the top of the spine to the base of the neck
      return collect((v, bone) => trunk(bone) && v.y >= y.spine2 && v.y <= y.neck && Math.abs(v.x - centre) <= shoulderHalfWidth);
    case 'belly':
      return collect((v, bone) => trunk(bone) && v.y >= y.spine && v.y < y.spine2 && Math.abs(v.x - centre) <= 1.25 * shoulderHalfWidth);
    case 'pelvis':                // down to the crotch, hip sides included whichever bone they follow
      return collect((v, bone) => (trunk(bone) || region.upperLegs.has(bone)) && v.y >= y.hip - 0.25 * region.thigh && v.y < y.spine);
    case 'neck':
      dominatedBy(def.bones);
      return points.length >= 8 ? points : collect((v, bone) => trunk(bone) && v.y >= y.neck && v.y <= y.head);
    default:
      break;
  }
  const upperArm = /^upperarm_([lr])$/.exec(def.id);
  if (upperArm) {
    // The skin along the upper arm, whether it follows the arm bone or the shoulder bone.
    const side = upperArm[1];
    const shoulder = rig.restWorldPos[rig.index[`arm_${side}`]];
    const axis = new THREE.Vector3().subVectors(rig.restWorldPos[rig.index[`forearm_${side}`]], shoulder);
    const length = axis.length();
    axis.multiplyScalar(1 / length);
    const wanted = new Set([rig.index[`arm_${side}`], rig.index[`clavicle_${side}`]]);
    const offset = new THREE.Vector3();
    return collect((v, bone) => {
      if (!wanted.has(bone)) return false;
      const t = offset.subVectors(v, shoulder).dot(axis);
      return t >= UPPER_ARM_START * length && t <= length && offset.addScaledVector(axis, -t).length() <= UPPER_ARM_REACH * length;
    });
  }
  return dominatedBy(def.bones);     // head, thighs, forearms, hands: as for the reference
}

/** The bones whose skin a landmark ray may land on (see TRUNK_AND_LEGS). */
export function regionLandmarkBones(def) {
  if (def.part === 'head') return HEAD_AND_NECK;
  const shoulder = /^shoulder_([lr])$/.exec(def.id);
  return shoulder ? [...TRUNK_AND_LEGS, `arm_${shoulder[1]}`] : TRUNK_AND_LEGS;
}

/**
 * The ray that finds a facial feature on a head whose face is part of its skin.
 * @param feature      'nose' | 'mouth' | 'chin' | 'forehead' | 'cheek_l' | 'cheek_r'
 * @param proportions  core/characters.js DEFAULT_FACE_PROPORTIONS
 * @returns { origin, direction, fallback } in model space; `fallback` is used if the ray meets no skin
 */
export function meshFaceRay(body, feature, proportions) {
  const { rig } = body;
  const { skull } = measure(body);
  const joint = rig.restWorldPos[rig.index.head];
  const height = skull.top - joint.y;
  const [name, side] = feature.split('_');
  if (name !== 'nose' && !(name in proportions)) throw new Error(`Unknown face landmark "${feature}".`);
  // (If the centre line shows no skin at all, the nose is taken to be a quarter of the way up the head.)
  const nose = noseHeight(body, proportions.noseSearch) ?? joint.y + 0.25 * height;
  const middle = (skull.x0 + skull.x1) / 2;
  // (The character's left is +X.)
  const x = name === 'cheek' ? middle + (side === 'l' ? 1 : -1) * proportions.cheekOut * (skull.x1 - skull.x0) / 2 : middle;
  const yAt = name === 'nose' ? nose : nose + proportions[name] * height;
  return {
    origin: new THREE.Vector3(x, yAt, skull.front + 2 * body.height),
    direction: new THREE.Vector3(0, 0, -1),
    fallback: new THREE.Vector3(x, yAt, skull.front),
  };
}
