// Timeline strip under the stage: play/pause, a scrubber, and one lane of
// beats drawn as blocks with their `say` text. Scrubbing is a lookup into the
// baked pose track (PoseTrack#sample); nothing is solved while you drag.
//
//   Space            play / pause
//   Left / Right     one frame back / forward (Shift: one second)
//   Home / End       first / last frame
//
// The pure helpers at the top are what the tests cover; the class is the DOM.

/** mm:ss.ff for a time in seconds at `fps`. */
export function formatTime(time, fps = 30) {
  const t = Math.max(0, time);
  const minutes = Math.floor(t / 60);
  const seconds = Math.floor(t % 60);
  const frames = Math.floor((t - Math.floor(t)) * fps + 1e-6);
  return `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}.${String(frames).padStart(2, '0')}`;
}

/** Block geometry for the beat lane. A beat with no span of its own (merged into the next) is a 3 px marker. */
export function layoutBeats(beats, pixelsPerSecond, sayOf = () => '') {
  return beats.map((beat) => ({
    id: beat.id, merged: Boolean(beat.merged), start: beat.start, end: beat.end,
    left: beat.start * pixelsPerSecond,
    width: beat.merged || beat.end <= beat.start ? 3 : Math.max(4, (beat.end - beat.start) * pixelsPerSecond),
    say: sayOf(beat.id) || '',
  }));
}

/** Markers for the camera lane: one per cut, labelled with the camera's name. */
export function layoutCuts(cuts, cameras, pixelsPerSecond) {
  return cuts.map((cut) => ({ time: cut.time, left: cut.time * pixelsPerSecond, camera: cut.camera, label: cameras.find((camera) => camera.id === cut.camera)?.name || cut.camera }));
}

/** Block geometry for the audio lane (speech clips, sound effects, music). */
export function layoutAudio(clips, pixelsPerSecond) {
  return clips.map((clip) => ({ id: clip.id, lane: clip.lane, start: clip.start, left: clip.start * pixelsPerSecond, width: Math.max(4, clip.duration * pixelsPerSecond), label: clip.name || clip.text || clip.lane, movable: clip.lane !== 'speech' }));
}

const STEPS = [0.05, 0.1, 0.25, 0.5, 1, 2, 5, 10, 30, 60, 120];

/** Ruler ticks: the smallest step that keeps labels at least `minGap` px apart. */
export function rulerTicks(duration, pixelsPerSecond, minGap = 56) {
  const step = STEPS.find((s) => s * pixelsPerSecond >= minGap) || STEPS.at(-1);
  const ticks = [];
  for (let i = 0; i * step <= duration + 1e-9; i += 1) ticks.push({ time: i * step, left: i * step * pixelsPerSecond, label: step < 1 ? (i * step).toFixed(2).replace(/0$/, '') : String(Math.round(i * step)) });
  return ticks;
}

/** Which step does an arrow key move: one frame, or one second with Shift. */
export function keyStep(key, shift, fps) {
  const amount = shift ? 1 : 1 / fps;
  return key === 'ArrowLeft' ? -amount : key === 'ArrowRight' ? amount : 0;
}

const isTyping = (target) => target && (target.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName) && target.type !== 'range' && target.type !== 'checkbox');

export class Timeline {
  /**
   * @param options { root: HTMLElement, production: Production, actor: Actor, onSelect?(id), getClips?() -> audio clips to draw }
   */
  constructor({ root, production, actor, onSelect = null, getClips = () => [] }) {
    this.getClips = getClips;
    this.root = root;
    this.production = production;
    this.actor = actor;
    this.onSelect = onSelect;
    this.pixelsPerSecond = 90;
    this.selected = null;
    this.build();
    production.onChange((what) => { if (what !== 'show') this.render(); this.refresh(); });
    actor.onPlayback(() => this.refresh());
    this.keys = (event) => this.handleKey(event);
    document.addEventListener('keydown', this.keys);
    this.render();
    this.refresh();
  }

  build() {
    this.root.innerHTML = `
      <div class="tl-controls">
        <button type="button" data-tl="bake" title="Resolve the speech and bake the script">Bake</button>
        <button type="button" data-tl="start" title="To the first frame (Home)" disabled>⏮</button>
        <button type="button" data-tl="play" title="Play / pause (Space)" disabled>▶</button>
        <span class="tl-time" data-tl="time">00:00.00</span>
        <input type="range" data-tl="scrub" min="0" max="0" step="0.001" value="0" aria-label="Playhead" disabled>
        <span class="tl-time dim" data-tl="total">00:00.00</span>
        <label class="tl-zoom">Zoom <input type="range" data-tl="zoom" min="20" max="400" step="5" value="${this.pixelsPerSecond}"></label>
        <button type="button" data-tl="live" title="Back to the live puppet" disabled>Live</button>
      </div>
      <div class="tl-status" data-tl="status">Nothing baked yet. Bake the script to scrub it.</div>
      <div class="tl-scroll" data-tl="scroll"><div class="tl-canvas" data-tl="canvas">
        <div class="tl-ruler" data-tl="ruler"></div>
        <div class="tl-lane" data-tl="lane" aria-label="Beats"></div>
        <div class="tl-lane tl-cuts" data-tl="cuts" aria-label="Camera cuts"></div>
        <div class="tl-lane tl-audio" data-tl="audio" aria-label="Audio"></div>
        <div class="tl-playhead" data-tl="playhead"></div>
      </div></div>`;
    const q = (name) => this.root.querySelector(`[data-tl="${name}"]`);
    this.el = Object.fromEntries(['bake', 'start', 'play', 'time', 'scrub', 'total', 'zoom', 'live', 'status', 'scroll', 'canvas', 'ruler', 'lane', 'cuts', 'audio', 'playhead'].map((name) => [name, q(name)]));

    this.el.bake.addEventListener('click', () => this.bake());
    this.el.play.addEventListener('click', () => this.toggle());
    this.el.start.addEventListener('click', () => this.seek(0));
    this.el.live.addEventListener('click', () => this.production.hide());
    this.el.scrub.addEventListener('input', () => this.seek(Number(this.el.scrub.value)));
    this.el.zoom.addEventListener('input', () => { this.pixelsPerSecond = Number(this.el.zoom.value); this.render(); this.refresh(); });

    let dragging = false; let wasPlaying = false;
    const move = (event) => { const rect = this.el.canvas.getBoundingClientRect(); this.seek((event.clientX - rect.left) / this.pixelsPerSecond); };
    let moving = null;
    this.el.canvas.addEventListener('pointerdown', (event) => {
      const audio = event.target.closest?.('[data-audio][data-movable="1"]');
      if (audio) {
        const clip = this.production.audio.find((item) => item.id === audio.dataset.audio);
        if (clip) { moving = { id: clip.id, grab: event.clientX - audio.getBoundingClientRect().left }; this.el.canvas.setPointerCapture?.(event.pointerId); event.preventDefault(); return; }
      }
      const block = event.target.closest?.('[data-beat]');
      if (block) { this.select(block.dataset.beat); }
      if (!this.production.track) return;
      dragging = true; wasPlaying = Boolean(this.actor.playback?.playing);
      this.actor.pause();
      this.el.canvas.setPointerCapture?.(event.pointerId);
      move(event);
    });
    this.el.canvas.addEventListener('pointermove', (event) => {
      if (moving) { const rect = this.el.canvas.getBoundingClientRect(); this.production.updateAudio(moving.id, { start: Math.max(0, (event.clientX - moving.grab - rect.left) / this.pixelsPerSecond) }); return; }
      if (dragging) move(event);
    });
    const up = () => { moving = null; if (dragging && wasPlaying) this.actor.play(); dragging = false; };
    this.el.canvas.addEventListener('pointerup', up);
    this.el.canvas.addEventListener('pointercancel', up);
  }

  async bake() {
    if (this.baking) { this.again = true; return; }        // an edit arrived mid-bake: go again afterwards
    this.baking = true;
    this.el.bake.disabled = true;
    this.el.status.textContent = 'Baking…';
    try {
      const { stats, speech } = await this.production.bake();
      this.production.show({ time: this.actor.playback?.time ?? 0 });
      this.el.status.textContent = this.statusText(stats, speech);
    } catch (error) {
      console.error(error);
      this.el.status.textContent = `Bake failed: ${error.message}`;
    } finally {
      this.baking = false;
      this.el.bake.disabled = false;
      if (this.again) { this.again = false; this.bake(); }
    }
  }

  statusText(stats, speech) {
    const parts = [`${stats.frames} frames`, `${stats.seconds.toFixed(1)} s`, `${(stats.bytes / 1024).toFixed(0)} KB`, `baked in ${Math.round(stats.ms)} ms`];
    if (speech) parts.push(`speech ${speech.fresh} new, ${speech.cached} cached${speech.failed ? `, ${speech.failed} simulated` : ''}`);
    if (stats.unresolved?.length) parts.push(`${stats.unresolved.length} sentence(s) without resolved speech`);
    return parts.join(' · ');
  }

  select(id) {
    this.selected = id;
    for (const block of this.el.lane.children) block.classList.toggle('selected', block.dataset.beat === id);
    this.onSelect?.(id);
  }

  toggle() {
    const state = this.actor.playback;
    if (!state) return;
    if (state.playing) this.actor.pause(); else this.actor.play();
  }

  seek(time) { this.actor.seek(time); }

  handleKey(event) {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey || isTyping(event.target) || !this.actor.playback) return;
    if (event.key === ' ' || event.code === 'Space') { event.preventDefault(); this.toggle(); return; }
    const step = keyStep(event.key, event.shiftKey, this.actor.playback.track.fps);
    if (step) { event.preventDefault(); this.actor.pause(); this.seek(this.actor.playback.time + step); return; }
    if (event.key === 'Home') { event.preventDefault(); this.seek(0); }
    if (event.key === 'End') { event.preventDefault(); this.seek(this.actor.playback.track.duration); }
  }

  /** Rebuild the lane from the current track. */
  render() {
    const track = this.production.track;
    const duration = track ? track.duration : 0;
    const audioEnd = Math.max(0, ...this.getClips().map((clip) => clip.start + clip.duration));
    const width = Math.max(200, Math.max(duration, audioEnd) * this.pixelsPerSecond + 40);
    this.el.canvas.style.width = `${width}px`;
    this.el.ruler.replaceChildren(...(track ? rulerTicks(duration, this.pixelsPerSecond) : []).map((tick) => {
      const node = document.createElement('span');
      node.className = 'tl-tick'; node.style.left = `${tick.left}px`; node.textContent = tick.label;
      return node;
    }));
    this.el.cuts.replaceChildren(...layoutCuts(this.production.set.cuts, this.production.set.cameras, this.pixelsPerSecond).map((cut) => {
      const node = document.createElement('div');
      node.className = 'tl-cut';
      node.dataset.cut = String(cut.time);
      node.style.left = `${cut.left}px`;
      node.title = `Cut to ${cut.label} at ${cut.time.toFixed(2)} s`;
      node.textContent = cut.label;
      return node;
    }));
    const audioBlocks = layoutAudio(this.getClips(), this.pixelsPerSecond);
    this.el.audio.replaceChildren(...audioBlocks.map((block) => {
      const node = document.createElement('div');
      node.className = `tl-audio-block ${block.lane}`;
      node.dataset.audio = block.id; node.dataset.movable = block.movable ? '1' : '0';
      node.style.left = `${block.left}px`; node.style.width = `${block.width}px`;
      node.title = `${block.lane}: ${block.label}`; node.textContent = block.label;
      return node;
    }));
    const blocks = track ? layoutBeats(track.beats, this.pixelsPerSecond, (id) => this.production.script.get(id)?.say) : [];
    this.el.lane.replaceChildren(...blocks.map((block) => {
      const node = document.createElement('div');
      node.className = `tl-block${block.merged ? ' merged' : ''}${block.id === this.selected ? ' selected' : ''}`;
      node.dataset.beat = block.id;
      node.style.left = `${block.left}px`; node.style.width = `${block.width}px`;
      node.title = block.say ? `${block.id}: ${block.say}` : block.id;
      node.textContent = block.merged ? '' : block.say || block.id;
      return node;
    }));
  }

  /** Update controls and playhead for the actor's current state. */
  refresh() {
    const track = this.production.track;
    const state = this.actor.playback;
    const fps = track?.fps || 30;
    const time = state ? state.time : 0;
    this.el.root = this.root;
    this.el.play.disabled = !state;
    this.el.start.disabled = !state;
    this.el.live.disabled = !state;
    this.el.scrub.disabled = !state;
    this.el.play.textContent = state?.playing ? '❚❚' : '▶';
    this.el.scrub.max = String(track ? track.duration : 0);
    if (document.activeElement !== this.el.scrub) this.el.scrub.value = String(time);
    this.el.time.textContent = formatTime(time, fps);
    this.el.total.textContent = formatTime(track ? track.duration : 0, fps);
    this.el.playhead.style.display = track ? 'block' : 'none';
    this.el.playhead.style.left = `${time * this.pixelsPerSecond}px`;
    this.root.classList.toggle('stale', this.production.stale);
    if (this.production.stale) this.el.status.textContent = 'The script changed since this bake. Bake again to update the timeline.';
    if (state?.playing) {
      const { scrollLeft, clientWidth } = this.el.scroll;
      const x = time * this.pixelsPerSecond;
      if (x > scrollLeft + clientWidth - 30 || x < scrollLeft) this.el.scroll.scrollLeft = Math.max(0, x - 60);
    }
  }

  dispose() { document.removeEventListener('keydown', this.keys); }
}
