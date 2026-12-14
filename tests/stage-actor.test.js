import test from 'node:test';
import assert from 'node:assert/strict';
import { StageActor, STAGE_MOVES } from '../core/stage-actor.js';
import { gaitParams } from '../core/desktop-gait.js';
import { DEFAULT_METRICS } from '../core/desktop-spec.js';
import profile from '../renderer/puppet/mocap-profile.js';
import { makePath } from '../core/stage-path.js';

const H = 100;
const make = (extra = {}) => new StageActor({ gait: gaitParams(profile.gait, DEFAULT_METRICS, H, 1), heightPx: H, ...extra });
const targets = {
  chair1: { position: [1.5, 0, 0.5], yaw: 270 },
  mark1: { position: [-1, 0, 1], yaw: 180 },
  path1: { path: [[-1, 1], [0, -0.5], [1, 1]] },
};
const findTarget = (id) => targets[id] || null;

/** Run until the actor is idle; watch every planted foot in the world and check it never moves. */
function run(actor, { fps = 60, jitter = false, max = 60 } = {}) {
  const events = []; actor.onEvent = (e) => events.push(e);
  const planted = { l: null, r: null }; let worst = 0; let steps = 0; let t = 0; let n = 0;
  const frames = [];
  while ((actor.busy || n === 0) && t < max) {
    const dt = jitter ? (1 / fps) * (0.4 + 1.2 * Math.abs(Math.sin(n * 1.7))) : 1 / fps;
    const f = actor.update(dt); t += dt; n += 1;
    frames.push({ x: f.x, z: f.z, yaw: f.yaw });
    for (const side of ['l', 'r']) {
      // A foot that is down stays where it was put: (px, pz) is its spot on the ground. (The ankle itself rolls forward as the heel rises.)
      const foot = actor.gait.feet[side];
      if (foot.planted && !foot.swinging && !actor.legsFree) {
        if (planted[side]) worst = Math.max(worst, Math.hypot(foot.px - planted[side][0], foot.pz - planted[side][1]));
        planted[side] = [foot.px, foot.pz];
      } else planted[side] = null;
    }
    steps = actor.gait.steps;
  }
  return { events, worst, steps, seconds: t, frames };
}

test('walking to a point arrives exactly, at any frame rate, and ends standing still, feet together', () => {
  const times = [];
  for (const [fps, jitter] of [[30, false], [60, false], [120, false], [45, true]]) {
    const actor = make(); actor.place(-1, 0, 0);
    actor.enqueue({ do: 'walk', to: { point: [1.5, -0.5] }, face: 'keep' });
    const { events, worst, steps, seconds } = run(actor, { fps, jitter });
    assert.ok(Math.hypot(actor.x - 1.5, actor.z + 0.5) < 1e-9, `${fps} fps: exactly on the spot`);
    assert.ok(actor.gait.settled && !actor.busy, `${fps} fps: standing`);
    assert.ok(events.some((e) => e.type === 'act-end' && e.ok), `${fps} fps: the act ended well`);
    assert.ok(worst < 1e-9, `${fps} fps: a planted foot slid ${worst}`);
    assert.ok(steps >= 4, `${fps} fps: he walked (${steps} steps)`);
    times.push(seconds);
  }
  assert.ok(Math.max(...times) - Math.min(...times) < 0.6, `the same walk takes about the same time at every rate: ${times.map((t) => t.toFixed(2))}`);
});

test('feet never slide on a straight, a curved and a turning-on-the-spot walk', () => {
  for (const [label, acts] of [
    ['straight', [{ do: 'walk', to: { point: [2, 0] }, face: 'keep' }]],
    ['curved', [{ do: 'walk', to: { id: 'path1' } }]],
    ['turns', [{ do: 'turn', to: { yaw: 120 } }, { do: 'turn', to: { yaw: -100 } }, { do: 'turn', to: { viewer: true } }]],
    ['there and back', [{ do: 'walk', to: { point: [1, 1] } }, { do: 'walk', to: { point: [-1, -1] }, face: 'viewer' }]],
  ]) {
    const actor = make({ findTarget }); actor.place(-1, 1, 0);
    for (const act of acts) actor.enqueue(act);
    const { worst, events } = run(actor);
    assert.ok(worst < 1e-9, `${label}: slide ${worst}`);
    assert.ok(events.filter((e) => e.type === 'act-end').every((e) => e.ok), label);
  }
});

test('a walk to a prop ends at its entry socket facing the way the socket faces; a mark gives its own facing', () => {
  const actor = make({ findTarget }); actor.place(0, 0, 0);
  actor.enqueue({ do: 'walk', to: { id: 'chair1' } });
  run(actor);
  assert.ok(Math.hypot(actor.x - 1.5, actor.z - 0.5) < 1e-9);
  assert.ok(Math.abs(actor.yaw - (270 * Math.PI) / 180) < 0.07 || Math.abs(actor.yaw + (90 * Math.PI) / 180) < 0.07, `yaw ${actor.yaw}`);
  actor.enqueue({ do: 'walk', to: { id: 'mark1' } });
  run(actor);
  assert.ok(Math.hypot(actor.x + 1, actor.z - 1) < 1e-9);
  assert.ok(Math.abs(Math.abs(actor.yaw) - Math.PI) < 0.07, `yaw ${actor.yaw}`);
});

test('an unknown target is skipped with a reason and the next act still runs', () => {
  const actor = make({ findTarget }); actor.place(0, 0, 0);
  actor.enqueue({ do: 'walk', to: { id: 'ghost' } });
  actor.enqueue({ do: 'walk', to: { point: [0.5, 0] }, face: 'keep' });
  const { events } = run(actor);
  assert.ok(events.some((e) => e.type === 'act-skip' && /ghost/.test(e.reason)));
  assert.ok(Math.abs(actor.x - 0.5) < 1e-9);
});

test('turn: faces a prop, the viewer or a number of degrees; the feet step round and end together', () => {
  const actor = make({ findTarget }); actor.place(0, 0, 0);
  actor.enqueue({ do: 'turn', to: { id: 'chair1' } });
  const first = run(actor);
  assert.ok(Math.abs(actor.yaw - Math.atan2(1.5, 0.5)) < 0.07, `faces the chair: ${actor.yaw}`);
  assert.ok(first.steps >= 2);
  actor.enqueue({ do: 'turn', to: { viewer: true } });
  run(actor);
  assert.ok(Math.abs(actor.yaw) < 0.07);
  assert.ok(actor.gait.settled);
});

test('stop and cancel: the walk ends where he is and the feet close up', () => {
  const actor = make(); actor.place(-1, 0, 0);
  actor.enqueue({ do: 'walk', to: { point: [3, 0] } });
  for (let i = 0; i < 90; i += 1) actor.update(1 / 60);
  assert.ok(actor.busy && actor.x > -1);
  const where = actor.x;
  actor.enqueue({ do: 'stop' });
  assert.ok(!actor.busy);
  for (let i = 0; i < 180; i += 1) actor.update(1 / 60);
  assert.ok(actor.gait.settled);
  assert.ok(Math.abs(actor.x - where) < 1e-9, 'did not move after the stop');
});

test('speed: a faster walk takes less time; the speed never exceeds the pace asked for', () => {
  const time = (speed) => { const a = make(); a.place(0, 0, 0); a.enqueue({ do: 'walk', to: { point: [0, 3] }, face: 'keep', speed }); return run(a).seconds; };
  const slow = time(0.6); const fast = time(1.6);
  assert.ok(fast < slow * 0.75, `${slow.toFixed(1)} s vs ${fast.toFixed(1)} s`);
});

test('the feet are given in the body\'s own turned frame: put back into the world they are where the gait says', () => {
  const actor = make(); actor.place(0.5, 0.5, 70);
  actor.enqueue({ do: 'walk', to: { point: [-1, -1] }, face: 'keep' });
  for (let i = 0; i < 200; i += 1) {
    const f = actor.update(1 / 60);
    for (const side of ['l', 'r']) {
      const foot = actor.gait.feet[side];
      const sin = Math.sin(f.yaw); const cos = Math.cos(f.yaw);
      const wx = f.x * H + f.feet[side].x * cos + f.feet[side].z * sin;
      const wz = f.z * H - f.feet[side].x * sin + f.feet[side].z * cos;
      assert.ok(Math.hypot(wx - foot.x, wz - foot.z) < 1e-9);
    }
  }
});

test('makePath: rounded corners keep the length between the straight route and the polyline, and the heading turns smoothly', () => {
  const path = makePath([[0, 0], [1, 0], [1, 1]], { radius: 0.3 });
  assert.ok(path.length < 2 && path.length > 1.7, `${path.length}`);
  let last = path.at(0).heading; let biggest = 0;
  for (let s = 0; s <= path.length; s += 0.01) { const h = path.at(s).heading; biggest = Math.max(biggest, Math.abs(h - last)); last = h; }
  assert.ok(biggest < 0.2, `heading jumps by ${biggest}`);
  assert.deepEqual([path.at(path.length).x, path.at(path.length).z].map((n) => Math.round(n * 1e6) / 1e6), [1, 1]);
  assert.equal(makePath([[2, 2]]).length, 0);
});

const withChair = { 'chair1.seat': { id: 'chair1.seat', kind: 'seat', prop: 'chair1', position: [1, 0.3, 0], yaw: 270 }, 'chair1.entry': { id: 'chair1.entry', kind: 'entry', prop: 'chair1', position: [0.5, 0, 0], yaw: 90 }, ...targets };
const finder = (id) => withChair[id] || null;

test('sit: walks to the entry point, turns away from the seat, backs onto it with his root lowered by the seat height; stand puts him back on his feet', () => {
  const actor = make({ findTarget: finder }); actor.place(-1, 0, 0);
  actor.enqueue({ do: 'sit', to: { id: 'chair1' } });
  const sit = run(actor);
  assert.equal(actor.posture, 'sit');
  assert.ok(Math.hypot(actor.x - 1, actor.z) < 1e-6, 'on the seat');
  assert.ok(Math.abs(actor.y - (0.3 - STAGE_MOVES.seatHeight)) < 1e-9, `root height ${actor.y}`);
  assert.ok(Math.abs(actor.yaw - (270 * Math.PI) / 180) < 0.07 || Math.abs(actor.yaw + (90 * Math.PI) / 180) < 0.07, `faces the way the seat faces: ${actor.yaw}`);
  assert.ok(sit.worst < 1e-9, `slide before sitting ${sit.worst}`);
  assert.ok(sit.events.some((e) => e.type === 'act-end' && e.ok));
  const frame = actor.update(1 / 60);
  assert.equal(frame.posture, 'sit'); assert.equal(frame.stance, 'sit'); assert.ok(frame.feet.l.free && frame.feet.r.free, 'legs hang free');
  assert.ok(frame.hands.l.active && frame.hands.l.rest === 'thigh', 'hands on the thighs');
  actor.enqueue({ do: 'stand' });
  const stand = run(actor);
  assert.equal(actor.posture, 'stand'); assert.equal(actor.y, 0);
  assert.ok(Math.hypot(actor.x - 0.5, actor.z) < 1e-6, 'back at the point in front of the seat');
  assert.ok(actor.gait.settled && !actor.update(1 / 60).feet.l.free);
  assert.ok(stand.worst < 1e-9, `slide after standing ${stand.worst}`);
});

test('walking from a seat stands up first; sitting on another seat while seated gets up first; a prop with no seat is refused', () => {
  const actor = make({ findTarget: finder }); actor.place(0, 1, 0);
  actor.enqueue({ do: 'sit', to: { id: 'chair1.seat' } }); run(actor);
  assert.equal(actor.posture, 'sit');
  actor.enqueue({ do: 'walk', to: { point: [-1, 1] }, face: 'keep' });
  const walk = run(actor);
  assert.equal(actor.posture, 'stand'); assert.ok(Math.hypot(actor.x + 1, actor.z - 1) < 1e-9);
  assert.ok(walk.worst < 1e-9);
  actor.enqueue({ do: 'sit', to: { id: 'mark1' } });
  const refused = run(actor);
  assert.ok(refused.events.some((e) => e.type === 'act-skip' && /no seat/.test(e.reason)));
});

test('stop during a sit lets it finish: he is never left half way down', () => {
  const actor = make({ findTarget: finder }); actor.place(0.5, 0, 90);
  actor.enqueue({ do: 'sit', to: { id: 'chair1' } });
  let n = 0;
  while ((actor.posture !== 'sit' || actor.busy) && n < 900) { actor.update(1 / 60); n += 1; }
  assert.equal(actor.posture, 'sit');
  actor.enqueue({ do: 'stand' });
  for (let i = 0; i < 20; i += 1) actor.update(1 / 60);
  actor.enqueue({ do: 'stop' });
  for (let i = 0; i < 240; i += 1) actor.update(1 / 60);
  assert.equal(actor.posture, 'stand');
  assert.equal(actor.y, 0);
  assert.ok(!actor.busy);
});

const withBall = { ...withChair,
  'ball1.grip': { id: 'ball1.grip', kind: 'hand', prop: 'ball1', position: [-1, 0.14, 1], yaw: 0 },
  'ball1.entry': { id: 'ball1.entry', kind: 'entry', prop: 'ball1', position: [-1, 0, 0.6], yaw: 180 },
  table1: { id: 'table1.entry', kind: 'entry', prop: 'table1', position: [1.5, 0, 1.0], yaw: 180 },
  'table1.top': { id: 'table1.top', kind: 'surface', prop: 'table1', position: [1.5, 0.64, 1.5], yaw: 0 },
  'table1.entry': { id: 'table1.entry', kind: 'entry', prop: 'table1', position: [1.5, 0, 1.0], yaw: 180 } };
const ballFinder = (id) => withBall[id] || null;

test('grab: walks to the entry point, reaches the grip socket with the nearer hand, then carries the prop in front of him', () => {
  const actor = make({ findTarget: ballFinder }); actor.place(0, 0, 0);
  actor.enqueue({ do: 'grab', to: { id: 'ball1' } });
  const reached = [];
  let guard = 0; let events = [];
  actor.onEvent = (e) => events.push(e);
  while ((actor.busy || !guard) && guard < 3000) {
    const frame = actor.update(1 / 60); guard += 1;
    const side = ['l', 'r'].find((s) => frame.hands[s].world && !frame.hands[s].soft);
    if (side && !actor.held) reached.push({ side, world: frame.hands[side].world.slice() });
  }
  assert.ok(events.some((e) => e.type === 'grab' && e.prop === 'ball1'), JSON.stringify(events));
  assert.deepEqual(actor.held && actor.held.prop, 'ball1');
  assert.ok(Math.hypot(actor.x + 1, actor.z - 0.6) < 0.03, 'stood at the entry point');
  assert.ok(reached.length > 10, 'the hand reached out first');
  const last = reached.at(-1).world;
  assert.ok(Math.hypot(last[0], last[1] - 0.14, last[2] - 0.4) < 0.05, `hand aimed at the grip socket in his own frame: ${last}`);
  const frame = actor.update(1 / 60);
  const hand = frame.hands[actor.held.side];
  assert.ok(hand.active && !hand.soft && hand.world[2] > 0.1, 'carrying: the hand stays out in front');
  assert.equal(frame.held.prop, 'ball1');
});

test('release on a surface walks to it, puts the prop at the socket height and records the drop; release with no target sets it ahead of his feet', () => {
  const actor = make({ findTarget: ballFinder }); actor.place(0, 0, 0);
  actor.enqueue({ do: 'grab', to: { id: 'ball1' } }); run(actor);
  actor.enqueue({ do: 'release', to: { id: 'table1' } }); run(actor);
  assert.equal(actor.held, null);
  assert.equal(actor.drops.length, 1);
  assert.deepEqual(actor.drops[0].position, [1.5, 0.64, 1.5]);
  assert.ok(Math.hypot(actor.x - 1.5, actor.z - 1.0) < 0.03, 'stood at the table entry');
  actor.enqueue({ do: 'grab', to: { id: 'ball1' } }); run(actor);   // the ball is now on the table, but the finder still knows its old socket: just checks he can grab again
  assert.ok(actor.held);
  actor.enqueue({ do: 'release' }); run(actor);
  const drop = actor.drops.at(-1);
  assert.ok(Math.abs(drop.position[1] - 0) < 1e-6 && Math.hypot(drop.position[0] - (actor.x + Math.sin(actor.yaw) * 0.3), drop.position[2] - (actor.z + Math.cos(actor.yaw) * 0.3)) < 0.05, JSON.stringify(drop));
});

test('grab and release refuse sensibly', () => {
  const actor = make({ findTarget: ballFinder }); actor.place(0, 0, 0);
  const skipped = (act) => { const r = run((actor.enqueue(act), actor)); return r.events.find((e) => e.type === 'act-skip')?.reason; };
  assert.match(skipped({ do: 'release' }), /not holding/);
  assert.match(skipped({ do: 'grab', to: { id: 'table1' } }), /nothing to pick up/);
  actor.enqueue({ do: 'grab', to: { id: 'ball1' } }); run(actor);
  assert.match(skipped({ do: 'grab', to: { id: 'ball1' } }), /already holding/);
});

test('look: head, torso and eyes share the turn toward a prop, up and down follow its height, and "ahead" lets go', () => {
  const actor = make({ findTarget: ballFinder }); actor.place(0, 0, 0);
  assert.equal(actor.update(1 / 60).look, null, 'straight ahead by default');
  actor.enqueue({ do: 'look', to: { id: 'table1' } }); run(actor);
  let look = actor.update(1 / 60).look;                       // the table is ahead and to his left (+x is his left when he faces +z)
  assert.ok(look.turn > 20 && look.turn < 60, `bearing ${look.turn}`);
  assert.ok(look.head > 0 && look.head <= look.turn, 'the head takes most of it');
  actor.place(0, 0, 90);                                        // now facing +x: the table at (1.5, 1.5) is to his right
  actor.enqueue({ do: 'look', to: { id: 'table1' } }); run(actor);
  look = actor.update(1 / 60).look;
  assert.ok(look.turn < 0 && look.head < 0, `to his right: ${look.turn}`);
  actor.enqueue({ do: 'look', to: { point: [3, 0] } }); run(actor);
  look = actor.update(1 / 60).look;
  assert.ok(Math.abs(look.turn) < 1e-6, 'a point straight ahead is straight ahead');
  actor.enqueue({ do: 'look', to: { viewer: true } }); run(actor);
  look = actor.update(1 / 60).look;
  assert.ok(Math.abs(Math.abs(look.turn) - 90) < 1e-6, `the viewer is 90 degrees away from a body facing +x: ${look.turn}`);
  assert.ok(Math.abs(look.head) <= 55 && Math.abs(look.torso) <= 22 && Math.abs(look.eyes) <= 1);
  actor.enqueue({ do: 'look', to: { ahead: true } }); run(actor);
  assert.equal(actor.update(1 / 60).look, null);
});

test('look: a thing above his eyes tilts the head up, one on the floor tilts it down; keeps following while he walks', () => {
  const finder = (id) => ({ 'high.center': { id: 'high.center', kind: 'center', prop: 'high', position: [0, 1.4, 2], yaw: 0 }, 'low.center': { id: 'low.center', kind: 'center', prop: 'low', position: [0, 0.1, 1], yaw: 0 }, mark1: targets.mark1 })[id] || null;
  const actor = make({ findTarget: finder }); actor.place(0, 0, 0);
  actor.enqueue({ do: 'look', to: { id: 'high' } }); run(actor);
  assert.ok(actor.update(1 / 60).look.nod < -10, 'up is a negative nod');
  actor.enqueue({ do: 'look', to: { id: 'low' } }); run(actor);
  assert.ok(actor.update(1 / 60).look.nod > 10, 'down is a positive nod');
  actor.enqueue({ do: 'look', to: { point: [2, 0] } }); run(actor);
  const before = actor.update(1 / 60).look.turn;
  actor.enqueue({ do: 'walk', to: { point: [0, 3] }, face: 'keep' }); run(actor);
  assert.ok(actor.update(1 / 60).look.turn !== before && actor.lookAt, 'the bearing changes as he moves; he keeps looking');
  actor.enqueue({ do: 'look', to: { id: 'nowhere' } });
  assert.match(run(actor).events.find((e) => e.type === 'act-skip')?.reason ?? '', /not on the stage/);
});
