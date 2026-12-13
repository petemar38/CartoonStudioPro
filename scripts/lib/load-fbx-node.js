// Loads an FBX in plain Node with the *same* three.js FBXLoader the renderer
// uses, so offline tools and tests see exactly what Electron will see.
// Textures are not decoded (no DOM); geometry, skinning and clips are intact.
import { readFile } from 'node:fs/promises';
import path from 'node:path';

/** The little of the DOM that three's loaders touch when they meet a texture. Safe to call more than once. */
export function installDomShim() {
  if (globalThis.document?.__corneliusShim || typeof globalThis.document?.createElementNS === 'function') return;
  const makeImage = () => {
    const listeners = {};
    const image = {
      width: 1, height: 1, style: {},
      addEventListener(type, callback) { listeners[type] = callback; },
      removeEventListener(type) { delete listeners[type]; },
    };
    Object.defineProperty(image, 'src', {
      set() { queueMicrotask(() => listeners.load?.call(image, {})); },
      get() { return ''; },
    });
    return image;
  };
  // FBXLoader turns embedded textures into blob URLs through window.URL.
  if (typeof globalThis.window === 'undefined') globalThis.window = { URL: globalThis.URL };
  globalThis.document = {
    __corneliusShim: true,
    createElementNS: (_namespace, name) => (name === 'img' ? makeImage() : { style: {} }),
    createElement: (name) => (name === 'img' ? makeImage() : { style: {}, getContext: () => null }),
  };
}

export async function loadFbx(filePath) {
  installDomShim();
  const { FBXLoader } = await import('three/addons/loaders/FBXLoader.js');
  const buffer = await readFile(filePath);
  const arrayBuffer = buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  const warn = console.warn;
  console.warn = () => {};
  try {
    return new FBXLoader().parse(arrayBuffer, path.dirname(filePath) + path.sep);
  } finally {
    console.warn = warn;
  }
}
