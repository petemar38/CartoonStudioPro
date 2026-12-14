// Body proportions the desktop actor works with, measured from the loaded rig
// and the collision body fitted to its mesh. Nothing here is specific to one
// character; a different rig with the same bone names gets its own numbers.
import * as THREE from 'three';

const _v = new THREE.Vector3();

/**
 * @param puppet PuppetController (rest pose data only; the working pose is not touched)
 * @returns proportions in body heights, see core/desktop-spec.js DEFAULT_METRICS
 */
export function measureBody(puppet) {
  const { rig, body } = puppet;
  const at = (key) => rig.restWorldPos[rig.index[key]];
  const { height, floorY } = body;
  const ankle = { l: at('foot_l'), r: at('foot_r') };
  const mean = (a, b) => (a + b) / 2;
  // Back of the heel: the rearmost skin of the feet, close to the floor.
  const feet = new Set([rig.index.foot_l, rig.index.foot_r]);
  let heel = Infinity;
  for (let i = 0; i < body.vertices.length; i += 1) {
    if (!feet.has(body.dominant[i])) continue;
    const vertex = body.vertices[i];
    if (vertex.y - floorY < 0.04 * height) heel = Math.min(heel, vertex.z);
  }
  const ankleZ = mean(ankle.l.z, ankle.r.z);
  const shoulder = { l: at('arm_l'), r: at('arm_r') };
  // Middle of the palm, measured along the straight arm.
  const palm = mean(...['l', 'r'].map((side) => {
    const hand = rig.index[`hand_${side}`];
    const point = _v.copy(body.hands[side].localPalmPoint).applyQuaternion(rig.restWorldQuat[hand]).add(rig.restWorldPos[hand]);
    return rig.lengths[`upperArm_${side}`] + rig.lengths[`foreArm_${side}`] + point.distanceTo(rig.restWorldPos[hand]);
  }));
  const thigh = mean(body.capsuleById.thigh_l.radius, body.capsuleById.thigh_r.radius);
  const hipHeight = mean(at('upleg_l').y, at('upleg_r').y) - floorY;
  const round = (value) => Number((value / height).toFixed(4));
  return {
    ankleHeight: round(mean(ankle.l.y, ankle.r.y) - floorY),
    ballAhead: round(mean(at('toe_l').z, at('toe_r').z) - ankleZ),
    heelBack: round(Number.isFinite(heel) ? Math.max(0, ankleZ - heel) : 0.03 * height),
    stanceHalfWidth: round((ankle.l.x - ankle.r.x) / 2),
    stanceBack: round(ankleZ),
    hipHeight: round(hipHeight),
    seatHeight: round(hipHeight - thigh),
    shoulderHeight: round(mean(shoulder.l.y, shoulder.r.y) - floorY),
    shoulderHalfWidth: round((shoulder.l.x - shoulder.r.x) / 2),
    armReach: round(palm),
    legLength: round(mean(rig.lengths.thigh_l + rig.lengths.shin_l, rig.lengths.thigh_r + rig.lengths.shin_r)),
  };
}
