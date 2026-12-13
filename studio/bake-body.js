// A body to bake on: the character loaded once, off screen, with its rest pose
// remembered. Every bake gets a fresh ProceduralMotion built on the restored
// rest pose, so one bake never leaks into the next and the one on the stage is
// never touched.
import { ProceduralMotion } from '../renderer/motion.js';
import { loadCharacter } from '../renderer/characters/character-loader.js';
import { bodyOptions } from '../core/characters.js';

export class BakeBody {
  /** @param root a loaded character root in its rest pose; @param options what the actor passes to ProceduralMotion */
  constructor(root, options = {}) {
    this.root = root;
    this.options = options;
    this.rest = [];
    root.traverse((node) => this.rest.push({ node, position: node.position.clone(), quaternion: node.quaternion.clone(), scale: node.scale.clone() }));
  }

  static async load(character, { baseUrl = '', ...loaderOptions } = {}) {
    const loaded = await loadCharacter(character, { baseUrl, pause: () => Promise.resolve(), ...loaderOptions });
    if (!loaded) throw new Error('The character load was superseded.');
    return new BakeBody(loaded.root, bodyOptions(character));
  }

  restore() {
    for (const { node, position, quaternion, scale } of this.rest) {
      node.position.copy(position);
      node.quaternion.copy(quaternion);
      node.scale.copy(scale);
    }
    this.root.updateMatrixWorld(true);
  }

  /** (({ random }) => ProceduralMotion) for bakeScript's makeMotion. */
  makeMotion() {
    return ({ random }) => {
      this.restore();
      return new ProceduralMotion(this.root, { ...this.options, random });
    };
  }
}
