// Single source of truth for what Cornelius can do on the desktop: the verbs
// the model may send in "act", their parameters and limits, the poses each
// stance relaxes to, and the tuning of his locomotion. Pure data (no three.js,
// no DOM) so the validator, the tool schema, the actor and the tests agree.

/**
 * Verbs of the "act" key. `needs` lists what the verb requires:
 * 'window' = a window to act on (named by the model, or picked for it).
 */
export const ACTS = Object.freeze({
  walk: { about: 'walk along the floor', params: ['to', 'by', 'window', 'side', 'speed'] },
  push: { about: 'push a window sideways', needs: 'window', params: ['window', 'by', 'to', 'speed'] },
  pull: { about: 'pull a window sideways', needs: 'window', params: ['window', 'by', 'to', 'speed'] },
  climb: { about: 'climb up the side of a window and stand on top', needs: 'window', params: ['window', 'side'] },
  jump: { about: 'jump (onto a window when one is named)', params: ['window', 'at'] },
  sit: { about: 'sit on a window\'s title bar and swing the feet', needs: 'window', params: ['window', 'at'] },
  stand: { about: 'stand up again', params: [] },
  down: { about: 'get back down to the floor', params: [] },
  behind: { about: 'walk behind a window (hidden where it covers him)', needs: 'window', params: ['window', 'to'] },
  front: { about: 'come back out in front of the windows', params: [] },
  home: { about: 'go back to where he started', params: [] },
  stop: { about: 'stop whatever he is doing', params: [] },
});
export const ACT_VERBS = Object.freeze(Object.keys(ACTS));

/** Words the model may use instead of a verb. */
export const ACT_ALIASES = Object.freeze({
  go: 'walk', move: 'walk', walk_to: 'walk', goto: 'walk', run: 'walk', stroll: 'walk',
  shove: 'push', drag: 'pull', tug: 'pull',
  climb_up: 'climb', scale: 'climb', hop: 'jump', leap: 'jump', jump_on: 'jump', jump_onto: 'jump',
  sit_down: 'sit', sit_on: 'sit', perch: 'sit', stand_up: 'stand', get_up: 'stand',
  get_down: 'down', climb_down: 'down', jump_down: 'down', hop_off: 'down', drop: 'down', descend: 'down',
  hide: 'behind', go_behind: 'behind', walk_behind: 'behind', come_out: 'front', show: 'front', return: 'home', halt: 'stop', wait: 'stop',
});

export const ACT_LIMITS = Object.freeze({
  perBeat: 4,                 // acts in one beat
  queue: 12,                  // acts waiting to run
  by: 6000,                   // largest displacement in pixels
  speed: [0.4, 1.8],          // pace multiplier
  seconds: 40,                // an act that has not finished by then is abandoned
});

/** Named places on the floor, as fractions of the stage width. */
export const PLACES = Object.freeze({ left: 0.1, center: 0.5, centre: 0.5, middle: 0.5, right: 0.9 });
/** Named places along a window's top edge. */
export const SEATS = Object.freeze({ left: 0.22, center: 0.5, centre: 0.5, middle: 0.5, right: 0.78 });

/**
 * Poses the joints relax to in each stance (channel ids of core/puppet-spec.js;
 * degrees, or body heights for hips.*). Channels a stance does not name stay in
 * the standing pose. Arms that hold on to something are placed by IK instead.
 */
const both = (pose) => Object.fromEntries(Object.entries(pose).flatMap(([id, value]) => (id.includes('_S.') ? [[id.replace('_S.', '_l.'), value], [id.replace('_S.', '_r.'), value]] : [[id, value]])));
export const STANCES = Object.freeze({
  stand: Object.freeze({}),
  push: Object.freeze(both({ 'torso.bend': 24, 'hips.bend': 6, 'head.nod': -14, 'shoulder_S.forward': 12 })),
  pull: Object.freeze(both({ 'torso.bend': -3, 'hips.bend': -2, 'head.nod': 6, 'shoulder_S.forward': 10 })),
  // (Seen from the front: what bends toward the viewer hardly shows, so the jump is posed sideways - arms and knees out.)
  crouch: Object.freeze(both({ 'hips.y': -0.14, 'torso.bend': 26, 'hips.bend': 8, 'head.nod': -14, 'arm_S.forward': -18, 'arm_S.out': 30, 'elbow_S.bend': 55 })),
  // (Studio: bending down to a prop on the floor; his arms are short, so the hips drop and the back folds.)
  stoop: Object.freeze(both({ 'hips.y': -0.16, 'torso.bend': 50, 'hips.bend': 24, 'head.nod': -22, 'arm_S.forward': 10 })),
  rise: Object.freeze(both({ 'torso.bend': -6, 'head.nod': -10, 'arm_S.forward': 160, 'arm_S.out': 20, 'elbow_S.bend': 12, 'leg_S.forward': 12, 'leg_S.out': 9, 'knee_S.bend': 28, 'foot_S.bend': -30 })),
  tuck: Object.freeze(both({ 'torso.bend': 8, 'arm_S.forward': 40, 'arm_S.out': 58, 'elbow_S.bend': 28, 'leg_S.forward': 55, 'leg_S.out': 24, 'knee_S.bend': 95, 'foot_S.bend': -10 })),
  // Coming down: legs out under him to meet the ground (his soles are where he lands when he lands), arms out for balance.
  descend: Object.freeze(both({ 'torso.bend': 6, 'head.nod': -6, 'arm_S.forward': 10, 'arm_S.out': 50, 'elbow_S.bend': 22, 'leg_S.forward': 6, 'knee_S.bend': 10, 'foot_S.bend': -8 })),
  land: Object.freeze(both({ 'hips.y': -0.12, 'torso.bend': 22, 'hips.bend': 6, 'head.nod': -8, 'arm_S.forward': 22, 'arm_S.out': 42, 'elbow_S.bend': 35 })),
  hang: Object.freeze(both({ 'torso.bend': -4, 'head.nod': -22, 'leg_S.forward': 48, 'knee_S.bend': 82, 'foot_S.bend': -12 })),
  // (hips.y 0: seated, his weight is on the edge, not on slightly bent knees as when he stands.)
  sit: Object.freeze(both({ 'hips.y': 0, 'torso.bend': 4, 'hips.bend': -6, 'head.nod': 2, 'leg_S.forward': 80, 'leg_S.out': 7, 'knee_S.bend': 74, 'foot_S.bend': 6 })),
});
export const STANCE_IDS = Object.freeze(Object.keys(STANCES));

/**
 * Tuning of his locomotion. Lengths are in body heights, speeds in body
 * heights per second, angles in degrees. Everything about the walk itself
 * (stride, cadence, lift, swing amplitudes) comes from the walking mocap clip
 * instead (renderer/puppet/mocap-profile.js, section "gait").
 */
export const MOVES = Object.freeze({
  travelYaw: 65,              // how far he turns away from the viewer to walk (a full profile would hide his drawn face)
  travelHeadTurn: 25,         // ...and how far the head turns back toward the viewer
  workYaw: 76,                // facing a window edge to push, pull or climb it
  sitYaw: 24,                 // seated, turned a little so the swinging feet read from the front
  yawRate: 300,               // deg/s
  acceleration: 1.6,          // of his walking speed, per second
  hurry: 1.5,                 // he steps out on a long walk: up to this many times his pace...
  hurryFrom: 2, hurryTo: 5,   // ...for walks between this long and that long (body heights)
  pushSpeed: 0.62,            // share of the walking speed while pushing or pulling a window
  pushStride: 0.72,           // ...and of the stride
  // Hands on the edge of a window, above his feet: the far hand and the near hand. With his
  // short arms these are the heights and distances at which the palms lie on the edge with the
  // elbows comfortably bent, for either way he may face (tests/desktop-motion.test.js sweeps them).
  pushHands: [0.64, 0.56],
  pullHands: [0.66, 0.58],
  handTilt: 35,               // the palms lean this far back from the edge (heel of the hand on it, fingers up)
  standOff: 0.235,            // feet to the edge he pushes
  pullStandOff: 0.17,         // ...and to the one he pulls (arms bent; a straight-armed lean is beyond his reach)
  gripCurl: 0.62,             // finger curl when holding on to an edge
  climbSpeed: 0.5,
  climbStandOff: 0.18,
  climbGrip: [0.83, 0.71],    // where the hands take hold, above his feet
  climbRegrip: 0.58,          // a hand lets go and reaches up again when it is this low
  climbRegripTime: 0.24,
  // Going over the top: with his feet this far below the edge, both palms can lie flat on the title bar, this far
  // in from the edge (far hand, near hand); measured on the rig, tests/desktop-motion.test.js holds him to it.
  climbOver: 0.55,
  climbTopHold: [0.08, 0.04],
  mantleRelease: 0.25,        // share of the way over the top after which his hands come off it (his arms are short)
  mantleTime: 0.85,
  mantleInset: 0.17,          // where he ends up standing, in from the edge he climbed
  gravity: 5.5,               // body heights / s^2 (a small puppet: quick, readable arcs)
  jumpClearance: 0.2,         // apex above the higher of take-off and landing
  jumpMaxRise: 1.6,           // highest ledge he can jump onto
  jumpMaxReach: 0.5,          // furthest sideways a jump carries him
  crouchTime: 0.3, landTime: 0.26,
  landReach: 0.2,             // his legs come out from under him this long before he lands (seconds)
  sitTime: 0.75,
  seatMargin: 0.3,            // keeps this far from the corners of a title bar
  swingHz: 0.8,               // swinging feet
  swingKnee: 24,              // ...by this many degrees, the two legs in turn
  swingFoot: 8,
  edgeMargin: 0.3,            // keeps this far from the edges of the screen
  bodyHalfWidth: 0.2,         // how much room he takes up on screen, either side of his feet
  headRoom: 1.05,             // room he needs above a ledge to stand on it
  // A window he moves that trails his hands by more than stuckDistance slows him down (twice that stops him);
  // one that has not been reported anywhere new for stuckSeconds while he strains at it will not budge.
  stuckSeconds: 1,
  stuckDistance: 0.06,
});

/**
 * Body proportions the actor needs, in body heights. The app measures these
 * from the loaded rig (renderer/desktop/body-metrics.js); the numbers here are
 * what assets/cornelius.fbx gives and are used wherever no rig is at hand
 * (tests/desktop-motion.test.js keeps them honest).
 */
export const DEFAULT_METRICS = Object.freeze({
  ankleHeight: 0.0575,        // ankle joint above the sole
  ballAhead: 0.0853,          // ball of the foot in front of the ankle
  heelBack: 0.0511,           // back of the heel behind the ankle
  stanceHalfWidth: 0.0545,    // ankles either side of the centre line when standing
  stanceBack: -0.0128,        // ...and how far in front of it (negative: behind)
  hipHeight: 0.4349,          // hip joints above the floor
  seatHeight: 0.3723,         // underside of the thighs when seated
  shoulderHeight: 0.6643,
  shoulderHalfWidth: 0.0836,
  armReach: 0.2962,           // shoulder joint to the middle of the palm, arm straight
  legLength: 0.3786,
});

export const DESKTOP_DEFAULTS = Object.freeze({
  enabled: true,
  heightPx: 230,              // his height on screen in desktop mode
  walkSpeed: 1,               // multiplier on the mocap walking speed
  moveWindows: true,          // may push and pull windows that are not his own
  windowIntervalMs: 120,      // how often the window list is refreshed while nothing is being held
  trackIntervalMs: 33,        // ...and while he holds or rides a window
  windowLeadMs: 0,            // send a moving window this far ahead of itself (tune on a machine whose windows trail his hands)
  startRoaming: false,        // go out onto the desktop as soon as the app has started
  maxListed: 6,               // windows described to the model
  exclude: [],                // titles / applications he never touches (case-insensitive substrings)
  demo: Object.freeze({ window: Object.freeze({ width: 440, height: 250 }) }),
});
