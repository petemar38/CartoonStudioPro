// Body model for self-collision avoidance and touch targets.
//
// Collision capsules and named surface landmarks are fitted to the actual
// skinned mesh at start-up (bind pose), so they follow the asset instead of
// hand-entered numbers. Capsules are stored in the local frame of the bone
// they move with; landmarks are surface points + outward normals.
//
// Two ways of reading the skin, chosen per character (core/characters.js):
//   fit 'reference'  the reference rig: a part is the skin its bone moves most (its dominant bone)
//   fit 'regions'    any other character: parts are found where the skeleton says they are
//                    (body-regions.js), because another rig's weights need not be split the same way
//   face 'decal'     face landmarks are where the face is drawn (face-layout.js)
//   face 'none'      face landmarks are on the head's own skin, at the proportions given
import * as THREE from 'three';
import { FACE_LAYOUT, faceSurfacePoint, faceLandmarkPoint } from '../face-layout.js';
import { REACH_TARGET_IDS } from '../../core/puppet-spec.js';
import { DEFAULT_FACE_PROPORTIONS } from '../../core/characters.js';
import { regionCapsulePoints, regionLandmarkBones, meshFaceRay } from './body-regions.js';

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();
const _q = new THREE.Quaternion();

/** A gap in the skin under a landmark ray is bridged from rays this far beside it (body heights), ring by ring. */
const GAP_SEARCH_STEP = 0.01;
const GAP_SEARCH_RINGS = 3;

/** Capsule definitions: which bones' skin they wrap and which axis they follow. */
const CAPSULE_DEFS = [
  { id: 'head', attach: 'head', bones: ['head'], fit: 'sphere', group: 'head' },
  { id: 'neck', attach: 'neck', bones: ['neck'], fit: 'sphere', group: 'torso' },
  { id: 'chest', attach: 'spine2', bones: ['spine2'], fit: 'slab', group: 'torso' },
  { id: 'belly', attach: 'spine', bones: ['spine', 'spine1'], fit: 'slab', group: 'torso' },
  { id: 'pelvis', attach: 'hips', bones: ['hips'], fit: 'slab', group: 'torso' },
  ...['l', 'r'].flatMap((s) => [
    { id: `thigh_${s}`, attach: `upleg_${s}`, bones: [`upleg_${s}`], fit: 'limb', axis: [`upleg_${s}`, `leg_${s}`], percentile: 0.85, group: `leg_${s}` },
    { id: `upperarm_${s}`, attach: `arm_${s}`, bones: [`arm_${s}`], fit: 'limb', axis: [`arm_${s}`, `forearm_${s}`], percentile: 0.8, group: `arm_${s}` },
    { id: `forearm_${s}`, attach: `forearm_${s}`, bones: [`forearm_${s}`], fit: 'limb', axis: [`forearm_${s}`, `hand_${s}`], percentile: 0.8, group: `arm_${s}` },
    { id: `hand_${s}`, attach: `hand_${s}`, bones: [`hand_${s}`, `finger1_${s}`, `finger2_${s}`, `finger3_${s}`], fit: 'limb', axis: [`hand_${s}`, `fingerEnd_${s}`], percentile: 0.7, group: `arm_${s}` },
  ]),
];

/**
 * Static landmarks: a ray is cast at the bind-pose mesh from outside the body.
 * `from` is a ray origin offset and `dir` the ray direction, both in model
 * axes; `anchor` gives the point the ray is aimed through.
 */
const LANDMARK_DEFS = [
  { id: 'nose', attach: 'head', face: 'nose', contact: 'tip', part: 'head' },
  { id: 'mouth', attach: 'head', face: 'mouth', contact: 'tip', part: 'head' },
  { id: 'forehead', attach: 'head', face: 'forehead', contact: 'tip', part: 'head' },
  { id: 'cheek_l', attach: 'head', face: 'cheek_l', contact: 'tip', part: 'head' },
  { id: 'cheek_r', attach: 'head', face: 'cheek_r', contact: 'tip', part: 'head' },
  { id: 'chin', attach: 'head', face: 'chin', contact: 'tip', part: 'head' },
  { id: 'head_top', attach: 'head', anchor: { capsule: 'head', offset: [0, 0, 0.15] }, dir: [0, -1, 0], bones: ['head'], contact: 'palm', part: 'head' },
  { id: 'ear_l', attach: 'head', anchor: { capsule: 'head', offset: [0, -0.25, 0] }, dir: [-1, 0, 0], bones: ['head'], contact: 'palm', part: 'head' },
  { id: 'ear_r', attach: 'head', anchor: { capsule: 'head', offset: [0, -0.25, 0] }, dir: [1, 0, 0], bones: ['head'], contact: 'palm', part: 'head' },
  { id: 'back_of_head', attach: 'head', anchor: { capsule: 'head', offset: [0, 0, 0] }, dir: [0, 0, 1], bones: ['head'], contact: 'palm', part: 'head' },
  { id: 'chest', attach: 'spine2', anchor: { bone: 'spine2', toward: 'neck', t: 0.35 }, dir: [0, 0, -1], bones: ['spine2', 'spine1'], contact: 'palm', part: 'chest' },
  { id: 'heart', attach: 'spine2', anchor: { bone: 'spine2', toward: 'neck', t: 0.35, side: 0.45 }, dir: [0, 0, -1], bones: ['spine2', 'spine1'], contact: 'palm', part: 'chest' },
  { id: 'ribs_l', attach: 'spine2', anchor: { bone: 'spine1', toward: 'spine2', t: 0.6, side: 0.7 }, dir: [-0.5, 0, -0.87], bones: ['spine2', 'spine1', 'spine'], contact: 'palm', part: 'chest' },
  { id: 'ribs_r', attach: 'spine2', anchor: { bone: 'spine1', toward: 'spine2', t: 0.6, side: -0.7 }, dir: [0.5, 0, -0.87], bones: ['spine2', 'spine1', 'spine'], contact: 'palm', part: 'chest' },
  { id: 'belly', attach: 'spine', anchor: { bone: 'spine', toward: 'spine1', t: 0.6 }, dir: [0, 0, -1], bones: ['spine', 'spine1', 'spine2', 'hips'], contact: 'palm', part: 'belly' },
  { id: 'hip_l', attach: 'hips', anchor: { bone: 'hips', toward: 'spine', t: 0.1 }, dir: [-1, 0, 0], bones: ['hips', 'spine', 'upleg_l'], contact: 'palm', part: 'pelvis' },
  { id: 'hip_r', attach: 'hips', anchor: { bone: 'hips', toward: 'spine', t: 0.1 }, dir: [1, 0, 0], bones: ['hips', 'spine', 'upleg_r'], contact: 'palm', part: 'pelvis' },
  { id: 'shoulder_l', attach: 'spine2', anchor: { bone: 'arm_l' }, dir: [-0.25, -0.8, -0.55], bones: ['spine2', 'arm_l', 'clavicle_l'], contact: 'palm', part: 'chest' },
  { id: 'shoulder_r', attach: 'spine2', anchor: { bone: 'arm_r' }, dir: [0.25, -0.8, -0.55], bones: ['spine2', 'arm_r', 'clavicle_r'], contact: 'palm', part: 'chest' },
  { id: 'thigh_l', attach: 'upleg_l', anchor: { bone: 'upleg_l', toward: 'leg_l', t: 0.3 }, dir: [0, 0, -1], bones: ['upleg_l'], contact: 'palm', part: 'thigh_l' },
  { id: 'thigh_r', attach: 'upleg_r', anchor: { bone: 'upleg_r', toward: 'leg_r', t: 0.3 }, dir: [0, 0, -1], bones: ['upleg_r'], contact: 'palm', part: 'thigh_r' },
];

/** Landmarks that ride on an arm capsule; resolved against the live pose. */
const ARM_LANDMARK_DEFS = ['l', 'r'].flatMap((s) => [
  { id: `upperarm_${s}`, capsule: `upperarm_${s}`, t: 0.6, side: s },
  { id: `elbow_${s}`, capsule: `upperarm_${s}`, t: 0.95, side: s },
  { id: `forearm_${s}`, capsule: `forearm_${s}`, t: 0.5, side: s },
  { id: `wrist_${s}`, capsule: `forearm_${s}`, t: 0.95, side: s },
  { id: `hand_${s}`, capsule: `hand_${s}`, t: 0.45, side: s },
]);

export const LANDMARK_IDS = Object.freeze([...LANDMARK_DEFS.map((d) => d.id), ...ARM_LANDMARK_DEFS.map((d) => d.id)]);

/** Not offered to the LLM: where the upper hand rests on the lower forearm in an arm fold. */
const INTERNAL_ARM_LANDMARKS = ['l', 'r'].map((s) => ({ id: `fold_${s}`, capsule: `forearm_${s}`, t: 0.3, side: s }));

/**
 * Not offered to the LLM: the spot on the crown each hand actually goes for
 * when it is sent to "head_top". The very top is out of reach on this
 * character (short arms, large head) and a hand stretching for it ends up
 * hidden behind the head; the crown on the hand's own side, a little to the
 * front, is as high as it gets and reads as a pat on the head from the front.
 */
const CROWN_LANDMARKS = [['l', 1], ['r', -1]].map(([s, sign]) => ({
  id: `head_top_${s}`, attach: 'head', anchor: { capsule: 'head', offset: [0, 0, 0] }, dir: [-0.62 * sign, -0.7, -0.35], bones: ['head'], contact: 'palm', part: 'head',
}));

/**
 * Not offered to the LLM: where the palms meet when both hands are sent to
 * each other (clap, clasp, rub hands). A point in the air in front of the
 * breastbone; each palm faces the centre line from its own side.
 */
const CLASP_LANDMARKS = [['l', 1], ['r', -1]].map(([s, sign]) => ({
  id: `clasp_${s}`, attach: 'spine2', anchor: { bone: 'spine1', toward: 'spine2', t: 0.8 }, dir: [0, 0, -1], bones: ['spine2', 'spine1', 'spine'],
  contact: 'palm', part: `hand_${s === 'l' ? 'r' : 'l'}`, lift: 0.085, normal: [sign, 0, 0],
}));
{
  // The protocol advertises these targets to the LLM; the body must implement exactly that list.
  const missing = REACH_TARGET_IDS.filter((id) => !LANDMARK_IDS.includes(id));
  const extra = LANDMARK_IDS.filter((id) => !REACH_TARGET_IDS.includes(id));
  if (missing.length || extra.length) throw new Error(`Reach targets out of sync with core/puppet-spec.js (missing: ${missing}; extra: ${extra}).`);
}

function percentile(values, p) {
  if (!values.length) return 0;
  const sorted = Float64Array.from(values).sort();
  return sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
}

/** Robust min/max (2nd..98th percentile) of the points along one model axis. */
function extent(points, component) {
  const values = points.map((point) => point[component]);
  return [percentile(values, 0.02), percentile(values, 0.98)];
}

/** Limb: capsule along a bone direction through the skin's centroid. */
function fitLimb(points, direction, p) {
  const centroid = new THREE.Vector3();
  for (const point of points) centroid.add(point);
  centroid.multiplyScalar(1 / points.length);
  const axis = direction.clone().normalize();
  const along = []; const radial = [];
  for (const point of points) {
    _a.subVectors(point, centroid);
    const t = _a.dot(axis);
    along.push(t);
    radial.push(_a.addScaledVector(axis, -t).length());
  }
  const radius = percentile(radial, p);
  let min = percentile(along, 0.02); let max = percentile(along, 0.98);
  const inset = Math.min(radius, (max - min) / 2);
  min += inset; max -= inset;
  return { a: centroid.clone().addScaledVector(axis, min), b: centroid.clone().addScaledVector(axis, max), radius };
}

/** Round part (head, neck): sphere from the robust bounding box. */
function fitSphere(points) {
  const [x0, x1] = extent(points, 'x'); const [y0, y1] = extent(points, 'y'); const [z0, z1] = extent(points, 'z');
  const centre = new THREE.Vector3((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
  return { a: centre, b: centre.clone(), radius: ((x1 - x0) + (y1 - y0) + (z1 - z0)) / 6 };
}

/**
 * Torso slice: the cross-section is wider than it is deep, so wrap it with a
 * left-right capsule whose radius is the half depth (a "stadium").
 */
function fitSlab(points) {
  const [x0, x1] = extent(points, 'x'); const [y0, y1] = extent(points, 'y'); const [z0, z1] = extent(points, 'z');
  const radius = (z1 - z0) / 2;
  const half = Math.max(0, (x1 - x0) / 2 - radius);
  const cx = (x0 + x1) / 2; const cy = (y0 + y1) / 2; const cz = (z0 + z1) / 2;
  return { a: new THREE.Vector3(cx - half, cy, cz), b: new THREE.Vector3(cx + half, cy, cz), radius };
}

/**
 * @param rig      Rig
 * @param mesh     THREE.SkinnedMesh of the character (bind pose attributes are used)
 * @param options  { fit: 'reference' | 'regions', face: 'decal' | 'none', faceProportions } (see the top of this file)
 */
export class BodyModel {
  constructor(rig, mesh, { fit = 'reference', face = 'decal', faceProportions = DEFAULT_FACE_PROPORTIONS } = {}) {
    if (!mesh?.isSkinnedMesh) throw new Error('BodyModel needs the character\'s SkinnedMesh.');
    if (fit !== 'reference' && fit !== 'regions') throw new RangeError(`Unknown body fit "${fit}".`);
    if (face !== 'decal' && face !== 'none') throw new RangeError(`Unknown face kind "${face}".`);
    this.rig = rig;
    this.fit = fit; this.face = face; this.faceProportions = { ...DEFAULT_FACE_PROPORTIONS, ...(faceProportions || {}) };
    const geometry = mesh.geometry;
    const position = geometry.attributes.position;
    const skinIndex = geometry.attributes.skinIndex;
    const skinWeight = geometry.attributes.skinWeight;
    if (!position || !skinIndex || !skinWeight) throw new Error('Character mesh is missing position/skinIndex/skinWeight attributes.');

    const rigIndexByName = new Map(rig.bones.map((bone, i) => [bone.name, i]));
    const skeletonToRig = mesh.skeleton.bones.map((bone) => rigIndexByName.get(bone.name) ?? -1);
    const index = geometry.index;
    const triangleCount = (index ? index.count : position.count) / 3;
    const vertexAt = (n) => (index ? index.getX(n) : n);

    // Bind-pose vertices in model space, and each vertex's dominant bone.
    this.vertexCount = position.count;
    const vertices = new Array(position.count);
    const dominant = new Int16Array(position.count);
    let minY = Infinity; let maxY = -Infinity;
    for (let i = 0; i < position.count; i += 1) {
      const v = new THREE.Vector3().fromBufferAttribute(position, i).applyMatrix4(mesh.bindMatrix);
      vertices[i] = v;
      minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y);
      let best = 0; let weight = -1;
      for (let k = 0; k < 4; k += 1) {
        const w = skinWeight.getComponent(i, k);
        if (w > weight) { weight = w; best = skinIndex.getComponent(i, k); }
      }
      dominant[i] = skeletonToRig[best];
    }
    this.floorY = minY;
    this.height = maxY - minY;
    this.vertices = vertices;
    this.dominant = dominant;
    this.triangles = { count: triangleCount, vertexAt };
    // How far any point of a triangle can lie from the triangle's first corner (squared): the longest
    // such edge in the mesh. raycast() uses it to pass over triangles that are nowhere near the ray.
    let reachSq = 0;
    for (let t = 0; t < triangleCount; t += 1) {
      const a = vertices[vertexAt(t * 3)];
      reachSq = Math.max(reachSq, a.distanceToSquared(vertices[vertexAt(t * 3 + 1)]), a.distanceToSquared(vertices[vertexAt(t * 3 + 2)]));
    }
    this.triangleReachSq = reachSq * (1 + 1e-9);

    this.capsules = [];
    this.capsuleById = {};
    for (const def of CAPSULE_DEFS) {
      let points;
      if (this.fit === 'regions') points = regionCapsulePoints(this, def);
      else {
        const wanted = new Set(def.bones.map((key) => rig.index[key]));
        points = [];
        for (let i = 0; i < vertices.length; i += 1) if (wanted.has(dominant[i])) points.push(vertices[i]);
      }
      if (points.length < 8) throw new Error(`Not enough skinned vertices to fit the "${def.id}" collision capsule.`);
      let fit;
      if (def.fit === 'sphere') fit = fitSphere(points);
      else if (def.fit === 'slab') fit = fitSlab(points);
      else fit = fitLimb(points, new THREE.Vector3().subVectors(rig.restWorldPos[rig.index[def.axis[1]]], rig.restWorldPos[rig.index[def.axis[0]]]), def.percentile);
      const bone = rig.index[def.attach];
      const capsule = {
        id: def.id, group: def.group, bone, radius: fit.radius,
        localA: this.#restToLocal(bone, fit.a), localB: this.#restToLocal(bone, fit.b),
        a: fit.a.clone(), b: fit.b.clone(),
      };
      this.capsules.push(capsule);
      this.capsuleById[def.id] = capsule;
    }

    // Hand geometry used to place contacts: palm thickness and palm centre.
    this.hands = {};
    for (const side of ['l', 'r']) this.hands[side] = this.#measureHand(side);

    this.landmarks = {};
    /** Landmarks that are not where a ray met the skin: 'bridged' (over a gap in the mesh), 'capsule' / 'proportions' (no skin there). */
    this.landmarkNotes = {};
    for (const def of LANDMARK_DEFS) {
      const hit = !def.face ? this.#castLandmark(def) : this.face === 'decal' ? this.#faceLandmark(def) : this.#meshFaceLandmark(def);
      if (!hit) continue;
      const bone = rig.index[def.attach];
      this.landmarks[def.id] = {
        id: def.id, bone, contact: def.contact, part: def.part,
        localPoint: this.#restToLocal(bone, hit.point),
        localNormal: hit.normal.clone().applyQuaternion(_q.copy(rig.restWorldQuat[bone]).invert()).normalize(),
      };
    }
    for (const def of CROWN_LANDMARKS) {
      const hit = this.#castLandmark(def);
      if (!hit) continue;
      const bone = rig.index[def.attach];
      this.landmarks[def.id] = {
        id: def.id, bone, contact: def.contact, part: def.part, internal: true,
        localPoint: this.#restToLocal(bone, hit.point),
        localNormal: hit.normal.clone().applyQuaternion(_q.copy(rig.restWorldQuat[bone]).invert()).normalize(),
      };
    }
    for (const def of CLASP_LANDMARKS) {
      const hit = this.#castLandmark(def);
      if (!hit) continue;
      const bone = rig.index[def.attach];
      const point = hit.point.clone().addScaledVector(hit.normal, def.lift * this.height);
      point.x = rig.restWorldPos[bone].x;                      // on the centre line
      this.landmarks[def.id] = {
        id: def.id, bone, contact: def.contact, part: def.part, internal: true,
        localPoint: this.#restToLocal(bone, point),
        localNormal: new THREE.Vector3().fromArray(def.normal).applyQuaternion(_q.copy(rig.restWorldQuat[bone]).invert()).normalize(),
      };
    }
    this.armLandmarks = Object.fromEntries([...ARM_LANDMARK_DEFS, ...INTERNAL_ARM_LANDMARKS].map((def) => [def.id, def]));
  }

  #restToLocal(bone, point) {
    const { rig } = this;
    return point.clone().sub(rig.restWorldPos[bone]).applyQuaternion(_q.copy(rig.restWorldQuat[bone]).invert());
  }

  #measureHand(side) {
    const { rig } = this;
    const hand = rig.index[`hand_${side}`];
    const wrist = rig.restWorldPos[hand];
    const tip = rig.restWorldPos[rig.index[`fingerEnd_${side}`]];
    const direction = new THREE.Vector3().subVectors(tip, wrist).normalize();
    const palm = new THREE.Vector3(0, -1, 0).addScaledVector(direction, direction.y).normalize(); // palms face down in the T-pose
    const bones = new Set([hand, rig.index[`finger1_${side}`], rig.index[`finger2_${side}`], rig.index[`finger3_${side}`]]);
    const depths = [];
    for (let i = 0; i < this.vertices.length; i += 1) {
      if (!bones.has(this.dominant[i])) continue;
      depths.push(_a.subVectors(this.vertices[i], wrist).dot(palm));
    }
    const palmDepth = Math.max(0.004, percentile(depths, 0.9));
    const backDepth = Math.max(0.004, -percentile(depths, 0.1));
    const length = wrist.distanceTo(tip);
    const centre = wrist.clone().addScaledVector(direction, 0.42 * length).addScaledVector(palm, palmDepth);
    const inverse = _q.copy(rig.restWorldQuat[hand]).invert().clone();
    return {
      palmDepth, backDepth, thickness: palmDepth + backDepth,
      localPalmPoint: centre.sub(wrist).applyQuaternion(inverse),
      localPalmNormal: palm.clone().applyQuaternion(inverse),
      localDirection: direction.clone().applyQuaternion(inverse),
      localTip: tip.clone().sub(wrist).applyQuaternion(inverse),
      tipRadius: Math.max(0.006, (palmDepth + backDepth) * 0.35),
    };
  }

  /** First hit of a ray with the bind-pose mesh, limited to triangles skinned to `bones`. */
  raycast(origin, direction, bones = null) {
    const ray = new THREE.Ray(origin, direction.clone().normalize());
    const allowed = bones ? new Set(bones.map((key) => this.rig.index[key])) : null;
    const { count, vertexAt } = this.triangles;
    const { origin: o, direction: d } = ray;
    const reachSq = this.triangleReachSq;
    let best = null;
    for (let t = 0; t < count; t += 1) {
      const i0 = vertexAt(t * 3);
      if (allowed && !allowed.has(this.dominant[i0])) continue;
      const a = this.vertices[i0];
      // A triangle whose first corner is further from the ray's line than any triangle reaches cannot be
      // hit. (Exact: it only saves the intersection test, which matters on meshes of several hundred thousand triangles.)
      const ax = a.x - o.x; const ay = a.y - o.y; const az = a.z - o.z;
      const along = ax * d.x + ay * d.y + az * d.z;
      if (ax * ax + ay * ay + az * az - along * along > reachSq) continue;
      const b = this.vertices[vertexAt(t * 3 + 1)]; const c = this.vertices[vertexAt(t * 3 + 2)];
      if (!ray.intersectTriangle(a, b, c, false, _c)) continue;
      const distance = _a.subVectors(_c, ray.origin).dot(ray.direction);
      if (best && distance >= best.distance) continue;
      const normal = new THREE.Vector3().crossVectors(_a.subVectors(b, a), _b.subVectors(c, a)).normalize();
      if (normal.dot(ray.direction) > 0) normal.negate();
      best = { distance, point: _c.clone(), normal };
    }
    return best;
  }

  #castLandmark(def) {
    const { rig } = this;
    const anchor = new THREE.Vector3();
    if (def.anchor.capsule) {
      const capsule = this.capsuleById[def.anchor.capsule];
      anchor.addVectors(capsule.a, capsule.b).multiplyScalar(0.5);
      anchor.x += def.anchor.offset[0] * capsule.radius; anchor.y += def.anchor.offset[1] * capsule.radius; anchor.z += def.anchor.offset[2] * capsule.radius;
    } else {
      anchor.copy(rig.restWorldPos[rig.index[def.anchor.bone]]);
      if (def.anchor.toward) anchor.lerp(rig.restWorldPos[rig.index[def.anchor.toward]], def.anchor.t);
      if (def.anchor.side) anchor.x += def.anchor.side * this.capsuleById.chest.radius;
    }
    const direction = new THREE.Vector3().fromArray(def.dir).normalize();
    const reach = 2 * this.height;                              // from the ray's origin to its anchor inside the body
    const origin = anchor.clone().addScaledVector(direction, -reach);
    let hit;
    if (this.fit === 'regions') {
      hit = this.#castSkin(def.id, origin, direction, regionLandmarkBones(def), reach);
      if (!hit) {
        // No skin on the way in, nor beside it (a part hidden under clothing): the surface of the
        // collision capsule the landmark belongs to stands in, so every target exists.
        const capsule = (/^(head|chest|belly|pelvis|thigh_[lr])$/.test(def.part) && this.capsuleById[def.part]) || this.capsuleById[def.anchor.capsule] || this.capsuleById.chest;
        hit = { distance: 0, point: anchor.clone().addScaledVector(direction, -capsule.radius), normal: new THREE.Vector3(), fallback: true };
        this.landmarkNotes[def.id] = 'capsule';
      }
    } else {
      hit = this.raycast(origin, direction, def.bones);
      if (!hit) return null;
    }
    // Single triangles of this mesh (hair, tool belt) are too noisy to press a
    // palm against; the approach direction is the usable contact normal.
    hit.normal.copy(direction).negate();
    return hit;
  }

  /**
   * A face that is part of the skin (no decal): the landmark is where a ray from straight in
   * front meets the head, at the height the proportions give for that feature.
   */
  #meshFaceLandmark(def) {
    const { origin, direction, fallback } = meshFaceRay(this, def.face, this.faceProportions);
    // A face lies in front of the head joint: skin met further in is not it.
    const joint = this.rig.restWorldPos[this.rig.index.head];
    const hit = this.#castSkin(def.id, origin, direction, ['head', 'neck'], Math.max(0, _a.subVectors(joint, origin).dot(direction)));
    if (!hit) this.landmarkNotes[def.id] = 'proportions';
    const forward = direction.clone().negate();
    return { point: hit ? hit.point : fallback, normal: forward };
  }

  /**
   * Where a landmark ray meets the skin on its way in, for meshes that are not watertight.
   * Skin met beyond `reach` is the far side of the body seen through a gap (a tear in scanned
   * clothing, an open seam) and is not the surface that was asked for. The gap is then bridged
   * from the rays right beside it: the point is put on the original ray, at the depth the
   * nearest ring of neighbours agrees on (their median). Recorded in `landmarkNotes`.
   * @returns { distance, point, normal } or null if there is no skin there at all
   */
  #castSkin(id, origin, direction, bones, reach) {
    const direct = this.raycast(origin, direction, bones);
    if (direct && direct.distance <= reach) return direct;
    const u = new THREE.Vector3(1, 0, 0);
    if (Math.abs(direction.x) > 0.9) u.set(0, 1, 0);
    u.addScaledVector(direction, -u.dot(direction)).normalize();
    const v = new THREE.Vector3().crossVectors(direction, u);
    const shifted = new THREE.Vector3();
    for (let ring = 1; ring <= GAP_SEARCH_RINGS; ring += 1) {
      const radius = ring * GAP_SEARCH_STEP * this.height;
      const depths = [];
      for (let k = 0; k < 8; k += 1) {
        const angle = k * Math.PI / 4;
        shifted.copy(origin).addScaledVector(u, radius * Math.cos(angle)).addScaledVector(v, radius * Math.sin(angle));
        const hit = this.raycast(shifted, direction, bones);
        if (hit && hit.distance <= reach) depths.push(hit.distance);
      }
      if (!depths.length) continue;
      const distance = percentile(depths, 0.5);
      this.landmarkNotes[id] = 'bridged';
      return { distance, point: origin.clone().addScaledVector(direction, distance), normal: direction.clone().negate() };
    }
    return null;
  }

  #faceLandmark(def) {
    const { rig } = this;
    const head = rig.index.head;
    const local = faceLandmarkPoint(def.face);
    const toModel = (p) => p.clone().applyQuaternion(rig.restWorldQuat[head]).add(rig.restWorldPos[head]);
    const decal = toModel(local);
    const forward = new THREE.Vector3(0, 0, 1).applyQuaternion(rig.restWorldQuat[head]);
    // The drawn face is a decal floating in front of the head mesh. Touch
    // whichever surface the viewer actually sees (the one further forward).
    const hit = this.raycast(decal.clone().addScaledVector(forward, 2 * this.height), forward.clone().negate(), ['head']);
    const decalDepth = decal.dot(forward);
    if (hit && hit.point.dot(forward) > decalDepth) return { point: hit.point, normal: forward.clone() };
    const normal = faceSurfacePoint.normal(local.x).applyQuaternion(rig.restWorldQuat[head]).normalize();
    return { point: decal, normal };
  }

  /** Refresh model-space capsule end points for the rig's current pose. */
  updateCapsules() {
    const { rig } = this;
    for (const capsule of this.capsules) {
      rig.localToWorld(capsule.bone, capsule.localA, capsule.a);
      rig.localToWorld(capsule.bone, capsule.localB, capsule.b);
    }
  }

  /**
   * Model-space contact point + outward normal of a landmark for the current
   * pose. `fromPoint` is where the reaching hand comes from; arm landmarks use
   * it to pick the facing side of the limb.
   */
  resolveLandmark(id, fromPoint, outPoint = new THREE.Vector3(), outNormal = new THREE.Vector3()) {
    const { rig } = this;
    const fixed = this.landmarks[id];
    if (fixed) {
      rig.localToWorld(fixed.bone, fixed.localPoint, outPoint);
      outNormal.copy(fixed.localNormal).applyQuaternion(rig.wq[fixed.bone]);
      return fixed;
    }
    const def = this.armLandmarks[id];
    if (!def) return null;
    const capsule = this.capsuleById[def.capsule];
    rig.localToWorld(capsule.bone, capsule.localA, _a);
    rig.localToWorld(capsule.bone, capsule.localB, _b);
    const axis = _c.subVectors(_b, _a).normalize();
    outPoint.lerpVectors(_a, _b, def.t);
    // Face the surface toward the approaching hand, biased to the front of the body.
    const chest = rig.wq[rig.index.spine2];
    outNormal.subVectors(fromPoint, outPoint).normalize().multiplyScalar(0.6);
    outNormal.add(_b.set(0, 0, 1).applyQuaternion(chest));
    outNormal.addScaledVector(axis, -outNormal.dot(axis));
    if (outNormal.lengthSq() < 1e-8) outNormal.set(0, 0, 1).applyQuaternion(chest);
    outNormal.normalize();
    outPoint.addScaledVector(outNormal, capsule.radius);
    return { id, contact: 'palm', part: def.capsule, bone: capsule.bone, dynamic: true, group: `arm_${def.side}` };
  }
}

export { FACE_LAYOUT };
