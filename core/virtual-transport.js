// VirtualTransport: the clock, player and sleep that let PerformanceDirector run
// a script offline, faster than real time and identically every time.
//
// The director already takes its clock, player and sleep as injected
// dependencies. Here "time" only moves when something waits: playing a speech
// clip advances the clock by the clip's duration, sleep() advances it by the
// requested seconds. Time advances in fixed frames of 1/fps; each frame calls
// onFrame(time, dt) so the caller can step the performer and puppet exactly
// as the live app would, and record the result.
//
//   const vt = new VirtualTransport({ fps: 30, onFrame: (time, dt) => { ... } });
//   new PerformanceDirector({ tts, player: vt.player, performer, clock: vt.clock, sleep: vt.sleep });

export class VirtualTransport {
  /**
   * @param options { fps = 30, start = 0, onFrame(time, dt), onPlay(clip, startTime), onPlayEnd(clip, endTime) }
   *                onPlay/onPlayEnd let a recorder see which speech clip is sounding between two frames.
   */
  constructor({ fps = 30, start = 0, onFrame = null, onPlay = null, onPlayEnd = null } = {}) {
    if (!(fps > 0)) throw new Error('VirtualTransport needs fps > 0');
    this.fps = fps;
    this.onFrame = onFrame;
    this.time = start;
    this.frame = Math.round(start * fps);          // index of the last frame emitted
    this.clock = () => this.time;
    this.sleep = (seconds, signal) => {
      if (!signal?.aborted) this.advance(seconds);
      return Promise.resolve();
    };
    this.player = {
      play: (clip, { onStart } = {}) => {
        onStart?.();
        onPlay?.(clip, this.time);
        this.advance(Number(clip?.duration) || 0);
        onPlayEnd?.(clip, this.time);
        return Promise.resolve({ completed: true });
      },
      stop: () => {},
    };
  }

  /** Move the clock forward, emitting every whole frame that falls inside the span. */
  advance(seconds) {
    const span = Number(seconds);
    if (!(span > 0)) return;
    const target = this.time + span;
    // The small epsilon keeps 0.1 s at 30 fps from losing a frame to rounding.
    while ((this.frame + 1) / this.fps <= target + 1e-9) {
      this.frame += 1;
      const previous = this.time;
      this.time = this.frame / this.fps;
      this.onFrame?.(this.time, this.time - previous);
    }
    this.time = Math.max(this.time, target);
  }
}
