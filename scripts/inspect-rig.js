#!/usr/bin/env node
// Prints what the puppet derives from the rig: bone contract, limb lengths,
// collision capsules, touch landmarks and their reachability. Uses the same
// FBXLoader and the same puppet code as the app.
//
//   node scripts/inspect-rig.js [path/to/rig.fbx] [--json]
//   node scripts/inspect-rig.js --character hoodie-zombie [--json]
//
// With --character the rig is a member of the cast (core/characters.js), loaded and brought to
// the reference rig's conventions exactly as the app does it; the report then also says what
// the file contained and what was changed in memory (`conformed`).
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as THREE from 'three';
import { loadFbx } from './lib/load-fbx-node.js';
import { loadCharacterNode } from './lib/load-character-node.js';
import { BONE_NAMES } from '../renderer/puppet/rig.js';
import { PuppetController } from '../renderer/puppet/puppet.js';
import { CHANNELS, REACH_TARGET_IDS } from '../core/puppet-spec.js';
import { characterById, bodyOptions, CHARACTER_IDS } from '../core/characters.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const characterId = args.includes('--character') ? args[args.indexOf('--character') + 1] : null;
const character = characterId ? characterById(characterId) : null;
if (characterId && !character) { console.error(`Unknown character "${characterId}". The cast: ${CHARACTER_IDS.join(', ')}.`); process.exit(1); }
const file = character ? path.join(root, character.file) : args.find((arg, index) => !arg.startsWith('--') && args[index - 1] !== '--character') || path.join(root, 'assets', 'cornelius.fbx');
const asJson = args.includes('--json');
const fix = (value, digits = 4) => Number(value.toFixed(digits));
const vec = (v) => [fix(v.x), fix(v.y), fix(v.z)];

const loaded = character ? await loadCharacterNode(character) : null;
const model = loaded ? loaded.root : await loadFbx(file);
let mesh = null; let bones = 0; let meshes = 0;
model.traverse((node) => { if (node.isBone) bones += 1; if (node.isMesh) meshes += 1; if (node.isSkinnedMesh && !mesh) mesh = node; });
const materials = [].concat(mesh?.material || []).map((material) => ({ type: material.type, hasMap: Boolean(material.map) }));
const puppet = new PuppetController(model, character ? bodyOptions(character) : {});
const { rig, body } = puppet;

const report = {
  file: path.relative(process.cwd(), file),
  ...(loaded ? { character: character.id, source: loaded.report.before, conformed: loaded.report.changes, repairedTextures: loaded.repairedTextures, materialFixes: loaded.materialFixes, landmarkNotes: body.landmarkNotes } : {}),
  bones: { total: bones, mapped: Object.keys(BONE_NAMES).length, names: Object.values(BONE_NAMES) },
  mesh: { meshes, vertices: mesh.geometry.attributes.position.count, attributes: Object.keys(mesh.geometry.attributes), skinBones: mesh.skeleton.bones.length, materials },
  body: { height: fix(body.height), floorY: fix(body.floorY) },
  lengths: Object.fromEntries(Object.entries(rig.lengths).map(([key, value]) => [key, fix(value)])),
  channels: CHANNELS.length,
  relaxedPose: Object.fromEntries(CHANNELS.filter((channel) => puppet.rest[channel.index] !== 0).map((channel) => [channel.id, fix(puppet.rest[channel.index], 3)])),
  capsules: body.capsules.map((capsule) => ({ id: capsule.id, group: capsule.group, a: vec(capsule.a), b: vec(capsule.b), radius: fix(capsule.radius) })),
  hands: Object.fromEntries(['l', 'r'].map((side) => [side, { thickness: fix(body.hands[side].thickness), tipRadius: fix(body.hands[side].tipRadius) }])),
  landmarks: {},
};

// Reachability: send each hand to every landmark and see where it ends up.
const step = (seconds) => { for (let i = 0; i < Math.round(seconds * 30); i += 1) puppet.update(1 / 30, puppet.now + 1 / 30); };
step(0.5);
const point = new THREE.Vector3(); const normal = new THREE.Vector3();
for (const id of REACH_TARGET_IDS) {
  const entry = { reach: {} };
  for (const side of ['l', 'r']) {
    if (body.armLandmarks[id]?.side === side) continue;
    puppet.releaseAll(puppet.now, 0.3); step(0.8);
    puppet.scheduleReach({ side, target: { landmark: id }, start: puppet.now, dur: 0.7, hold: 'keep', owner: 'inspect' });
    step(1.4);
    const status = puppet.arms[side].status;
    entry.reach[side] = { touched: status.reached, missBy: fix(status.error), inRange: status.inRange };
    if (!entry.point) { body.resolveLandmark(id, rig.wp[rig.index[`arm_${side}`]], point, normal); entry.point = vec(point); entry.normal = vec(normal); }
  }
  report.landmarks[id] = entry;
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2));
} else {
  console.log(`Rig: ${report.file}${character ? `  (${character.label})` : ''}`);
  if (loaded) {
    const { source, conformed } = report;
    console.log(`  file  ${source.bones.inAsset} bones, ${source.mesh.triangles} triangles, ${source.restPose.kind} (arms ${source.restPose.armsBelowHorizontalDeg.join(' / ')} deg below horizontal), body ${fix(source.body.height, 3)} units tall on y = ${fix(source.body.floorY, 3)}, armature ${source.armature.node ? `"${source.armature.node}" scale ${fix(source.armature.scale, 3)} rotated ${fix(source.armature.rotationDeg, 1)} deg` : 'none'}, UnitScaleFactor ${source.unitScaleFactor}, fingers ${source.fingers.l} / ${source.fingers.r}`);
    console.log(`  conformed in memory: ${conformed ? [conformed.baked ? `baked scale x${fix(conformed.baked.scale, 6)}, y ${conformed.baked.shiftY >= 0 ? '+' : ''}${fix(conformed.baked.shiftY, 4)}, armature x${fix(conformed.baked.armatureScale, 3)} / ${fix(conformed.baked.armatureRotationDeg, 1)} deg` : 'nothing baked', conformed.reparentedHips ? 'hips moved under the root' : null, conformed.virtualBones.length ? `${conformed.virtualBones.length} virtual finger bones added` : null].filter(Boolean).join('; ') : 'nothing (the reference rig)'}`);
    console.log(`  textures repaired: ${report.repairedTextures.map((item) => `${item.stored} (${item.mime}, ${item.bytes} bytes)`).join(', ') || 'none'}; material factors applied: ${report.materialFixes.map((item) => `${item.name} specular x${item.specularFactor}`).join(', ') || 'none'}`);
  }
  console.log(`  bones ${report.bones.total} (all ${report.bones.mapped} expected bones present, hierarchy verified)`);
  console.log(`  mesh  ${report.mesh.vertices} vertices, attributes [${report.mesh.attributes}], ${report.mesh.skinBones} skin bones, materials ${JSON.stringify(report.mesh.materials)}`);
  console.log(`  body  height ${report.body.height}, floor y ${report.body.floorY}`);
  console.log(`  limb lengths ${JSON.stringify(report.lengths)}`);
  console.log(`  relaxed pose ${JSON.stringify(report.relaxedPose)}`);
  console.log('Collision capsules (model space, rest pose):');
  for (const capsule of report.capsules) console.log(`  ${capsule.id.padEnd(12)} r=${capsule.radius.toFixed(4)} a=${JSON.stringify(capsule.a)} b=${JSON.stringify(capsule.b)}`);
  if (loaded) {
    const notes = Object.entries(report.landmarkNotes);
    console.log(`  reach targets not found on the skin where expected: ${notes.length ? notes.map(([id, how]) => `${id} (${how === 'bridged' ? 'the mesh is open there: bridged from the skin beside the hole' : how === 'capsule' ? 'no skin: on the collision capsule' : 'no skin: placed by proportions'})`).join(', ') : 'none'}`);
  }
  console.log('Reach targets (touched = contact point within 5 mm of the target in a 1.0-tall body):');
  for (const [id, entry] of Object.entries(report.landmarks)) {
    const sides = Object.entries(entry.reach).map(([side, r]) => `${side}: ${r.touched ? 'touched' : `short by ${r.missBy.toFixed(3)}${r.inRange ? '' : ' (out of arm range)'}`}`).join('   ');
    console.log(`  ${id.padEnd(13)} ${sides}`);
  }
}
