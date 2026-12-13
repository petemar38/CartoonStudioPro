// The cast: every character the app can show, and what each one is able to do.
// Pure data (no three.js, no DOM), so the renderer, the tools and the tests agree.
//
// The first entry is the reference: its skeleton (names, hierarchy, scale; see
// renderer/puppet/rig.js) is the contract every other character is brought to
// when it is loaded (renderer/characters/conform.js). The files in assets/ are
// the supplied ones, byte for byte.
//
//   face   'decal'  the face is drawn on the head at run time (renderer/face.js): expressions,
//                   lip-sync visemes, blinks, gaze, optional glasses
//          'none'   the face is part of the character's texture and does not move: speech and
//                   expressions show in the body only; "glasses" has nothing to sit on

/**
 * Where the features of a face that is not drawn at run time are taken to be (renderer/puppet/
 * body-regions.js). The tip of the nose is found on the head's skin: the point furthest forward
 * on the centre line, between `noseSearch[0]` and `noseSearch[1]`. The other features are placed
 * from it. All heights are in head heights: head joint (0) to the crown of the head's skin (1);
 * `cheekOut` is a fraction of the head's half width. The offsets are ordinary proportions of a
 * human face, checked against the two supplied zombie rigs; a character with another kind of
 * head gives its own `faceProportions`. The point a hand is sent to is wherever the head's skin
 * is at that height, seen from the front.
 */
export const DEFAULT_FACE_PROPORTIONS = Object.freeze({
  noseSearch: Object.freeze([-0.05, 0.45]),      // above the head joint, below the hair line
  mouth: -0.23, chin: -0.38, cheek: 0.05, cheekOut: 0.5, forehead: 0.42,      // from the tip of the nose
});

export const CHARACTERS = Object.freeze([
  Object.freeze({
    id: 'cornelius',
    label: 'Cornelius',
    file: 'assets/cornelius.fbx',
    reference: true,
    face: 'decal',
  }),
  Object.freeze({
    id: 'hoodie-zombie',
    label: 'Hoodie Zombie',
    file: 'assets/characters/01_hoodie_zombie_rigged.fbx',
    reference: false,
    face: 'none',
  }),
  Object.freeze({
    id: 'office-zombie',
    label: 'Office Zombie',
    file: 'assets/characters/02_office_zombie_rigged.fbx',
    reference: false,
    face: 'none',
  }),
]);

export const DEFAULT_CHARACTER_ID = CHARACTERS[0].id;
export const CHARACTER_IDS = Object.freeze(CHARACTERS.map((character) => character.id));

/** The character with this id, or null. */
export function characterById(id) {
  return CHARACTERS.find((character) => character.id === id) || null;
}

/** The character to show for a configured / remembered id: that one if it exists, else the default. */
export function resolveCharacter(id) {
  return characterById(String(id ?? '').trim().toLowerCase()) || characterById(DEFAULT_CHARACTER_ID);
}

/**
 * How the puppet reads a character's body (options of PuppetController / BodyModel): the reference
 * rig's skin is split by bone as its solver expects; any other character's is read by region.
 */
export function bodyOptions(character) {
  return { fit: character.reference ? 'reference' : 'regions', face: character.face, faceProportions: character.faceProportions || DEFAULT_FACE_PROPORTIONS };
}

/** What the controls should offer for a character. */
export function characterCapabilities(character) {
  const drawnFace = character?.face === 'decal';
  return Object.freeze({ expressions: drawnFace, lipSync: drawnFace, glasses: drawnFace });
}
