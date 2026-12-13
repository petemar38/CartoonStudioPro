// Single source of truth for what the puppet can do: joint channels with their
// limits, hand reach targets, expressions and easing names. Pure data (no
// three.js, no DOM) so the protocol validator, the tool schema sent to the LLM,
// the renderer and the tests all agree.

const SIDES = ['l', 'r'];

/**
 * [id, min, max, unit]. Units: 'deg' degrees, 'unit' 0..1 style amounts,
 * 'height' fractions of the character's height.
 *
 * Signs are anatomical and mirrored left/right. For centre-line parts a
 * positive turn/lean/tilt is toward the character's own left.
 * Limits are anatomical ranges checked to contain everything observed in the
 * supplied Mixamo clips (tests/mocap.test.js).
 */
const CHANNEL_DEFS = [
  ['body.turn', -180, 180, 'deg', 'whole body, about the vertical axis'],
  ['hips.turn', -35, 35, 'deg', 'pelvis twist (feet stay planted)'],
  ['hips.bend', -20, 30, 'deg', 'pelvis tips forward'],
  ['hips.lean', -20, 20, 'deg', 'pelvis tips sideways'],
  ['hips.x', -0.08, 0.08, 'height', 'hips shift toward his left'],
  ['hips.y', -0.16, 0.03, 'height', 'hips height; negative crouches (knees bend by themselves)'],
  ['hips.z', -0.08, 0.08, 'height', 'hips shift forward'],
  ['torso.turn', -40, 40, 'deg', 'spine twist'],
  ['torso.bend', -25, 50, 'deg', 'spine bends forward (negative arches back)'],
  ['torso.lean', -30, 30, 'deg', 'spine bends sideways'],
  ['neck.turn', -30, 30, 'deg', 'extra neck-only rotation'],
  ['neck.nod', -25, 25, 'deg', 'extra neck-only pitch'],
  ['neck.tilt', -20, 20, 'deg', 'extra neck-only tilt'],
  ['head.turn', -80, 80, 'deg', 'look left (+) / right (-)'],
  ['head.nod', -45, 50, 'deg', 'look down (+) / up (-)'],
  ['head.tilt', -40, 40, 'deg', 'ear toward left shoulder (+)'],
  ...SIDES.flatMap((s) => [
    [`shoulder_${s}.raise`, -12, 30, 'deg', 'shrug up'],
    [`shoulder_${s}.forward`, -20, 25, 'deg', 'shoulder rolls forward'],
    [`arm_${s}.forward`, -60, 180, 'deg', 'upper arm swings forward/up (0 = hanging, 90 = pointing ahead, 180 = straight up)'],
    [`arm_${s}.out`, -40, 175, 'deg', 'upper arm lifts sideways (90 = T-pose); negative crosses the body'],
    [`arm_${s}.twist`, -100, 90, 'deg', 'upper arm rotates inward (+) / outward (-); with the arm out to the side and the elbow bent, -80 points the forearm up'],
    [`elbow_${s}.bend`, 0, 145, 'deg', 'elbow flexion'],
    [`wrist_${s}.bend`, -70, 75, 'deg', 'wrist flexes toward the palm (+)'],
    [`wrist_${s}.side`, -40, 40, 'deg', 'wrist tips toward the thumb (+)'],
    [`wrist_${s}.twist`, -100, 100, 'deg', 'forearm roll: palm up (+) / palm down (-)'],
    [`hand_${s}.curl`, -0.1, 1, 'unit', 'fingers: 0 open, 1 fist'],
    [`leg_${s}.forward`, -35, 110, 'deg', 'thigh swings forward'],
    [`leg_${s}.out`, -20, 70, 'deg', 'thigh lifts sideways'],
    [`leg_${s}.twist`, -45, 45, 'deg', 'thigh rotates inward (+)'],
    [`knee_${s}.bend`, 0, 135, 'deg', 'knee flexion'],
    [`foot_${s}.bend`, -40, 30, 'deg', 'toes up (+) / down (-)'],
    [`foot_${s}.turn`, -35, 35, 'deg', 'toes outward (+)'],
  ]),
  ['eyes.x', -1, 1, 'unit', 'gaze toward his left (+)'],
  ['eyes.y', -1, 1, 'unit', 'gaze up (+)'],
  ['eyes.closed', 0, 1, 'unit', 'eyelids: 1 = shut'],
];

export const CHANNELS = Object.freeze(CHANNEL_DEFS.map(([id, min, max, unit, about], index) => Object.freeze({ id, index, min, max, unit, about })));
export const CHANNEL_INDEX = Object.freeze(Object.fromEntries(CHANNELS.map((channel) => [channel.id, channel.index])));
export const CHANNEL_COUNT = CHANNELS.length;

/** Parts the LLM can address and the DOFs each one has. */
export const PARTS = Object.freeze((() => {
  const parts = {};
  for (const channel of CHANNELS) {
    const [name, dof] = channel.id.split('.');
    const part = name.replace(/_[lr]$/, '');
    if (!(parts[part] ||= []).includes(dof)) parts[part].push(dof);
  }
  return Object.fromEntries(Object.entries(parts).map(([part, dofs]) => [part, Object.freeze(dofs)]));
})());

/** Parts that exist on both sides; the plural form addresses both at once. */
export const PAIRED_PARTS = Object.freeze({
  shoulders: 'shoulder', arms: 'arm', elbows: 'elbow', wrists: 'wrist', hands: 'hand', legs: 'leg', knees: 'knee', feet: 'foot',
});

/** Where a hand can be sent. `sided` targets exist as <name>_l and <name>_r. */
export const REACH_TARGETS = Object.freeze([
  { id: 'nose', contact: 'tip' }, { id: 'mouth', contact: 'tip' }, { id: 'chin', contact: 'tip' }, { id: 'forehead', contact: 'tip' },
  { id: 'cheek', sided: true, contact: 'tip' }, { id: 'ear', sided: true, contact: 'palm' },
  { id: 'head_top', contact: 'palm' }, { id: 'back_of_head', contact: 'palm' },
  { id: 'chest', contact: 'palm' }, { id: 'heart', contact: 'palm' }, { id: 'belly', contact: 'palm' },
  { id: 'ribs', sided: true, contact: 'palm' }, { id: 'shoulder', sided: true, contact: 'palm' }, { id: 'hip', sided: true, contact: 'palm' },
  { id: 'thigh', sided: true, contact: 'palm' },
  { id: 'upperarm', sided: true, contact: 'palm', arm: true }, { id: 'elbow', sided: true, contact: 'palm', arm: true },
  { id: 'forearm', sided: true, contact: 'palm', arm: true }, { id: 'wrist', sided: true, contact: 'palm', arm: true },
  { id: 'hand', sided: true, contact: 'palm', arm: true },
]);

export const REACH_TARGET_IDS = Object.freeze(REACH_TARGETS.flatMap((target) => (target.sided ? [`${target.id}_l`, `${target.id}_r`] : [target.id])));

export const EXPRESSIONS = Object.freeze(['neutral', 'curious', 'surprised', 'skeptical', 'focused', 'happy', 'angry']);
export const EASES = Object.freeze(['smooth', 'linear', 'snap', 'bounce']);
export const CONTACTS = Object.freeze(['tip', 'palm']);
export const PROTOCOL_VERSION = 1;
