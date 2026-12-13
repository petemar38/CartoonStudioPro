// Shared helpers for tests that put a member of the cast (core/characters.js)
// through the same loader, conforming step and puppet code as the app.
import path from 'node:path';
import { createHash } from 'node:crypto';
import { resolveObjectURL } from 'node:buffer';
import * as THREE from 'three';
import { loadFbx } from '../../scripts/lib/load-fbx-node.js';
import { ROOT, simulate } from './rig.js';

export const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
/** sha256 of the bytes of a typed array (a geometry attribute's storage). */
export const hashArray = (array) => sha256(Buffer.from(array.buffer, array.byteOffset, array.byteLength));

/**
 * A stand-in for the little of the DOM three's loaders use, which remembers what every image was
 * asked to show: the URL, and - for object URLs - the type and the bytes behind it at that moment.
 * Install before the first load in a test file. Returns the list it appends to.
 */
export function recordImageRequests() {
  const requests = [];
  const makeImage = () => {
    const listeners = {};
    const image = { width: 1, height: 1, style: {}, addEventListener(type, callback) { listeners[type] = callback; }, removeEventListener(type) { delete listeners[type]; } };
    let source = '';
    Object.defineProperty(image, 'src', {
      get() { return source; },
      set(value) {
        source = String(value);
        const blob = source.startsWith('blob:') ? resolveObjectURL(source) : null;
        requests.push({ url: source, type: blob?.type || null, bytes: blob ? blob.arrayBuffer().then((buffer) => Buffer.from(buffer)) : null });
        queueMicrotask(() => listeners.load?.call(image, {}));
      },
    });
    return image;
  };
  if (typeof globalThis.window === 'undefined') globalThis.window = { URL: globalThis.URL };
  globalThis.document = {
    __corneliusShim: true,
    createElementNS: (_namespace, name) => (name === 'img' ? makeImage() : { style: {} }),
    createElement: (name) => (name === 'img' ? makeImage() : { style: {}, getContext: () => null }),
  };
  return requests;
}

/** The character's file as three's FBXLoader alone delivers it: no repair, no conforming. */
export function loadPlain(character) {
  return loadFbx(path.join(ROOT, character.file));
}

export function skinnedMeshOf(root) {
  let mesh = null;
  root.traverse((node) => { if (node.isSkinnedMesh && !mesh) mesh = node; });
  return mesh;
}

/** Everything let go and settled in the relaxed pose (to reuse one puppet for several runs). */
export function settle(puppet, seconds = 2.5) {
  puppet.releaseAll(puppet.now, 0.3);
  simulate(puppet, seconds);
}

/**
 * Where the skeleton's current pose puts every `step`-th vertex of the mesh, in the root's space
 * (CPU skinning with three's own SkinnedMesh.applyBoneTransform).
 * @returns { index: Int32Array, points: THREE.Vector3[] }
 */
export function skinSample(model, step = 97) {
  const mesh = skinnedMeshOf(model);
  model.updateMatrixWorld(true);
  mesh.skeleton.update();
  const inverseRoot = new THREE.Matrix4().copy(model.matrixWorld).invert();
  const position = mesh.geometry.attributes.position;
  const index = []; const points = [];
  for (let i = 0; i < position.count; i += step) {
    const v = new THREE.Vector3().fromBufferAttribute(position, i);
    mesh.applyBoneTransform(i, v);
    points.push(v.applyMatrix4(mesh.matrixWorld).applyMatrix4(inverseRoot));
    index.push(i);
  }
  return { index: Int32Array.from(index), points };
}

export { THREE };
