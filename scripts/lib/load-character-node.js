// Loads a member of the cast (core/characters.js) in plain Node through the
// renderer's own character loader: the same FBXLoader, the same repair of
// embedded textures, the same conforming to the reference rig. Offline tools
// and tests therefore see exactly the model the app puts on screen.
// Textures are not decoded (no DOM); everything else is intact.
import path from 'node:path';
import { readFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installDomShim } from './load-fbx-node.js';
import { characterById } from '../../core/characters.js';

const APP_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');

/**
 * @param character  an entry of core/characters.js, or its id
 * @returns what renderer/characters/character-loader.js loadCharacter() returns:
 *          { root, report, timings, repairedTextures, materialFixes }
 */
export async function loadCharacterNode(character, { root = APP_ROOT } = {}) {
  const entry = typeof character === 'string' ? characterById(character) : character;
  if (!entry) throw new RangeError(`Unknown character "${character}".`);
  installDomShim();
  const { loadCharacter } = await import('../../renderer/characters/character-loader.js');
  const warn = console.warn;
  console.warn = () => {};          // FBXLoader says what it could not read; the loader deals with it
  try {
    return await loadCharacter(entry, {
      baseUrl: pathToFileURL(root + path.sep).href,
      download: async (url) => { const bytes = await readFile(fileURLToPath(url)); return bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength); },
      pause: () => Promise.resolve(),
    });
  } finally {
    console.warn = warn;
  }
}
