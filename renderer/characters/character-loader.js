// Loads one character of the cast (core/characters.js) and hands back a model
// the rest of the app can treat like the reference rig.
//
//   download      the FBX, exactly as supplied (three's FileLoader, as before)
//   file          what the file says that FBXLoader does not pass on: images it cannot name, highlight
//                 strengths it ignores (fbx-file.js)
//   parse         three's FBXLoader - the same loader for every character
//   conform       bring a non-reference character into the reference rig's conventions (conform.js)
//   textures      wait until every texture has been decoded, so the swap never shows a bare mesh
//
// Each stage runs in a task of its own: `pause()` gives the render loop a frame
// between them, so the character on screen keeps moving while the next one is
// prepared. Parsing a dense FBX is still one long synchronous task of the
// loader's (see the README, "Characters"); nothing here ever runs inside a frame.
import * as THREE from 'three';
import { FBXLoader } from 'three/addons/loaders/FBXLoader.js';
import { readFbxFile, specularFactorOf } from './fbx-file.js';
import { conformToReference, inspectCharacter } from './conform.js';

/** One rendered frame, then the rest of that frame's tasks. */
export const nextFrame = () => new Promise((resolve) => {
  if (typeof requestAnimationFrame === 'function') requestAnimationFrame(() => setTimeout(resolve, 0));
  else setTimeout(resolve, 0);
});

const defaultDownload = (url) => new THREE.FileLoader().setResponseType('arraybuffer').loadAsync(url);
const directoryOf = (url) => String(url).slice(0, String(url).lastIndexOf('/') + 1);

/** The render settings every character's skin gets (unchanged from the single-character app). */
export function prepareForDisplay(root) {
  root.traverse((node) => {
    if (!node.isMesh) return;
    node.frustumCulled = false;
    for (const material of [].concat(node.material)) {
      if (!material) continue;
      if (material.map) {
        material.map.colorSpace = THREE.SRGBColorSpace;
        material.map.anisotropy = 1;
        material.map.generateMipmaps = false;
        material.map.minFilter = THREE.LinearFilter;
      }
      material.needsUpdate = true;
    }
  });
}

/** Free everything a loaded character holds on the GPU and in object URLs. */
export function disposeCharacter(root) {
  const textures = new Set();
  root.traverse((node) => {
    if (!node.isMesh) return;
    node.geometry?.dispose();
    for (const material of [].concat(node.material)) {
      if (!material) continue;
      for (const value of Object.values(material)) if (value?.isTexture) textures.add(value);
      material.dispose();
    }
    node.skeleton?.dispose?.();
  });
  for (const texture of textures) {
    const source = texture.image?.src;
    if (typeof source === 'string' && source.startsWith('blob:')) URL.revokeObjectURL(source);     // FBXLoader never frees the object URLs it makes
    texture.dispose();
  }
}

/**
 * @param character  an entry of core/characters.js: { id, file, reference }
 * @param options {
 *   baseUrl    what `character.file` is relative to (the app's root)
 *   download   (url) => Promise<ArrayBuffer>          default: three's FileLoader
 *   pause      () => Promise                          default: one rendered frame
 *   isCurrent  () => boolean                          false once a newer request has replaced this one: stop early
 *   onStage    (stage, detail) => void                'download' | 'parse' | 'conform' | 'textures' | 'ready', with timings
 * }
 * @returns { root, report, timings, repairedTextures, materialFixes } or null if the request was superseded
 */
export async function loadCharacter(character, { baseUrl = '', download = defaultDownload, pause = nextFrame, isCurrent = () => true, onStage = () => {} } = {}) {
  const url = new URL(character.file, baseUrl || undefined).href;
  const timings = {};
  const clock = () => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const timed = async (stage, work) => {
    onStage(stage, { id: character.id });
    const started = clock();
    const value = await work();
    timings[stage] = clock() - started;
    return value;
  };

  let buffer = await timed('download', () => download(url));
  if (!isCurrent()) return null;

  // Images the loader would drop (no usable file extension): keep their bytes at hand under the right type.
  const repairs = [];
  const { media, materials: fileMaterials } = readFbxFile(buffer);
  for (const item of media) {
    if (item.decodedByLoader || !item.mime) continue;
    const stored = (item.relativeFileName || item.fileName).split('\\').pop();
    repairs.push({ stored, mime: item.mime, bytes: item.bytes.byteLength, url: URL.createObjectURL(new Blob([item.bytes], { type: item.mime })) });
  }
  const unreadable = media.filter((item) => !item.decodedByLoader && !item.mime).map((item) => item.relativeFileName || item.fileName);

  // FBXLoader asks for a dropped image by its stored name, next to the FBX: answer with the bytes from the file itself.
  const manager = new THREE.LoadingManager();
  manager.setURLModifier((requested) => repairs.find((repair) => requested.endsWith(repair.stored))?.url ?? requested);
  let pending = 0; let failed = [];
  let settle = null;
  manager.onStart = () => { pending += 1; };
  manager.onLoad = () => { pending = 0; settle?.(); };
  manager.onError = (failedUrl) => { failed.push(failedUrl); };

  await pause();
  if (!isCurrent()) { for (const repair of repairs) URL.revokeObjectURL(repair.url); return null; }
  const root = await timed('parse', () => new FBXLoader(manager).parse(buffer, directoryOf(url)));
  buffer = null;                                            // the file's bytes are not needed again

  await pause();
  const report = await timed('conform', () => (character.reference ? { before: inspectCharacter(root), after: null, changes: null } : conformToReference(root)));

  await timed('textures', () => new Promise((resolve) => {
    if (pending === 0) { resolve(); return; }
    settle = resolve;
  }));
  for (const repair of repairs) URL.revokeObjectURL(repair.url);     // decoded: the image element keeps the pixels
  // A highlight as strong as the file says, not as strong as its colour alone (see fbx-file.js).
  const materialFixes = [];
  root.traverse((node) => {
    if (!node.isMesh) return;
    for (const material of [].concat(node.material)) {
      const stored = fileMaterials.find((entry) => entry.name === material?.name);
      const factor = stored && material.isMeshPhongMaterial && !material.userData.specularFactorApplied ? specularFactorOf(stored) : null;
      if (factor === null) continue;
      material.specular.multiplyScalar(factor);
      material.userData.specularFactorApplied = factor;
      materialFixes.push({ name: material.name, specularFactor: factor });
    }
  });
  prepareForDisplay(root);
  if (!isCurrent()) { disposeCharacter(root); return null; }

  // Whatever the file says is textured must be textured now.
  const untextured = [];
  root.traverse((node) => {
    if (!node.isMesh) return;
    for (const material of [].concat(node.material)) if (material?.map && !material.map.image) untextured.push(material.name || material.type);
  });
  failed = failed.filter((item) => !item.startsWith('blob:') || untextured.length);
  if (untextured.length) {
    disposeCharacter(root);
    throw new Error(`The texture of ${character.id} could not be loaded (${[...failed, ...unreadable].join(', ') || untextured.join(', ')}).`);
  }
  onStage('ready', { id: character.id, timings });
  return { root, report, timings, repairedTextures: repairs.map(({ stored, mime, bytes }) => ({ stored, mime, bytes })), materialFixes };
}
