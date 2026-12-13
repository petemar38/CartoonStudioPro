// Which optional assets are present. The public repository carries the Cornelius
// rig only: the two zombie rigs and the three Mixamo clips stay out of it (see
// assets/README.md). Tests that need them skip, saying why, when they are absent.
import { existsSync } from 'node:fs';
import path from 'node:path';
import { ROOT } from './rig.js';
import { CHARACTERS } from '../../core/characters.js';

export const MOCAP_FILES = Object.freeze(['Breathing Idle.fbx', 'Reacting.fbx', 'Walking.fbx']);
export const HAS_MOCAP = MOCAP_FILES.every((file) => existsSync(path.join(ROOT, 'assets', 'mocap', file)));
export const HAS_ZOMBIES = CHARACTERS.filter((character) => !character.reference).every((character) => existsSync(path.join(ROOT, character.file)));
export const SKIP_MOCAP = HAS_MOCAP ? false : 'assets/mocap/ clips not present (see assets/README.md)';
export const SKIP_ZOMBIES = HAS_ZOMBIES ? false : 'zombie rigs not present in assets/characters/ (see assets/README.md)';
export const SKIP_ZOMBIES_OR_MOCAP = SKIP_ZOMBIES || SKIP_MOCAP;
