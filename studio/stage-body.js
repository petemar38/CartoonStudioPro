// The walking body: a StageActor (core/stage-actor.js, where he goes and where each foot is) driving the avatar's
// DesktopPuppet (renderer/desktop/desktop-puppet.js, which turns that into joint offsets and ankle goals for the puppet).
// The model stays at the origin of its own frame; the body's place on the floor is the `root` this reports, and the
// stage moves the character's group to it. The same object serves the live page and the offline bake.
//
// The rig is only taken over while there is something to do: while an act is running or the feet are still settling.
// An idle character is exactly the one the puppet alone makes, so scripts without acts bake as they always did.
import { StageActor } from '../core/stage-actor.js';
import { gaitParams } from '../core/desktop-gait.js';
import { DesktopPuppet } from '../renderer/desktop/desktop-puppet.js';
import { measureBody } from '../renderer/desktop/body-metrics.js';
import profile from '../renderer/puppet/mocap-profile.js';

const HEIGHT = 100;          // pixels per unit the gait works in; one stage unit is one body height

export class StageBody {
  /**
   * @param puppet   PuppetController
   * @param options  { findTarget(id), sleep(seconds) -> Promise (what whenDone waits with: the page's clock or a virtual one), speed, onEvent }
   */
  constructor(puppet, { findTarget = () => null, sleep = (seconds) => new Promise((resolve) => setTimeout(resolve, seconds * 1000)), speed = 1, onEvent = null } = {}) {
    this.puppet = puppet;
    this.sleep = sleep;
    const metrics = measureBody(puppet);
    this.actor = new StageActor({ gait: gaitParams(profile.gait, metrics, HEIGHT, puppet.body.height), heightPx: HEIGHT, speed, findTarget, onEvent });
    this.puppetView = new DesktopPuppet(puppet, { heightPx: HEIGHT, profile });
    this.root = { x: 0, y: 0, z: 0, yaw: 0 };
    this.view = null;
    this.engaged = false;
  }

  get active() { return true; }

  place(x, z, yawDegrees = 0) { this.actor.place(x, z, yawDegrees); this.#sync(); }
  get posture() { return this.actor.posture; }
  /** { prop, side } while he carries something. */
  get held() { return this.actor.held; }
  /** Every put-down so far, in order: { prop, position: [x, y, z], yaw }. */
  get drops() { return this.actor.drops; }
  enqueue(act) { return this.actor.enqueue(act); }
  cancel() { this.actor.cancel(); }
  get busy() { return this.actor.busy; }

  /** Resolves when the acts with these ids have finished (the performer waits on this before the next beat). */
  async whenDone(ids, signal) {
    while (ids.some((id) => this.actor.pending(id)) && !signal?.aborted) await this.sleep(1 / 30, signal);
  }

  #sync() { this.root.x = this.actor.x; this.root.y = this.actor.y; this.root.z = this.actor.z; this.root.yaw = this.actor.yaw; }

  /**
   * Step the body and pose the rig. Call before the puppet's own update.
   * @param dt   seconds
   * @param now  the puppet's clock (seconds)
   * @returns the root { x, y, z, yaw } (one object, reused)
   */
  update(dt, now) {
    const frame = this.actor.update(dt);
    const working = this.actor.busy || !this.actor.gait.settled || this.actor.posture !== 'stand' || Boolean(this.actor.lookAt);
    if (working) {
      if (!this.view) { this.view = Object.assign(Object.create(null), frame); }
      Object.assign(this.view, frame, { yaw: 0, backward: false, swing: 0, rung: 0, landed: false, x: 0, y: 0 });
      this.puppetView.apply(this.view, now);
      this.engaged = true;
    } else if (this.engaged) {
      this.puppetView.release(now);
      this.engaged = false;
    }
    this.#sync();
    return this.root;
  }
}
