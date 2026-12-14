// Debug actions: one-click handles on everything the studio can do, so it can
// be developed, checked and demonstrated offline (no model, no speech server
// unless an action says so). The menu (studio/debug-menu.js) shows them,
// window.studio.actions runs them from the console, `?action=<id>[,<id>]`
// runs them on load, and tools/verify/stage-e2e.mjs runs every offline one.
//
// Adding a feature? Add an action for it here, in the group it belongs to,
// and a check in tests/debug-actions.test.js if it carries data (beats, views).
//
// An action is { id, group, label, title?, offline, run(api) -> Promise<result> }.
// `offline: true` means it needs no server at all. `api` is what studio/app.js
// hands over (see createDebugActions below).
import { DEMO_SCENES } from '../core/demo-script.js';
import { EXPRESSIONS } from '../core/puppet-spec.js';
import { CHARACTERS } from '../core/characters.js';
import { defaultSet } from './set.js';
import { PROP_TYPES } from './props.js';
import { V3_SAMPLE } from './v3-import.js';

/** Gesture presets: valid puppet protocol, performed with simulated speech timing. */
export const GESTURES = Object.freeze([
  { id: 'wave', label: 'Wave', beats: [{ say: 'Hi there!', face: 'happy', motions: [
    { part: 'arm_r', out: 80, forward: 10, twist: -80, dur: 0.45, hold: 'beat' },
    { part: 'elbow_r', bend: 95, dur: 0.45, hold: 'beat' },
    { part: 'arm_r', twist: -100, at: 0.5, dur: 0.2, hold: 'beat' },
    { part: 'arm_r', twist: -60, at: 0.72, dur: 0.2, hold: 'beat' },
    { part: 'arm_r', twist: -100, at: 0.94, dur: 0.2, hold: 'beat' },
  ] }] },
  { id: 'nod', label: 'Nod yes', beats: [{ say: 'Yes, yes.', motions: [{ part: 'head', nod: 15, repeat: 3, dur: 0.18 }] }] },
  { id: 'shake', label: 'Shake no', beats: [{ say: 'No way.', face: 'skeptical', motions: [{ part: 'head', turn: 25, repeat: 4, alt: true, dur: 0.2 }] }] },
  { id: 'shrug', label: 'Shrug', beats: [{ say: "I don't know, man.", face: 'skeptical', motions: [
    { part: 'shoulders', raise: 25, on: 'know' }, { part: 'elbows', bend: 70, on: 'know' },
    { part: 'wrists', twist: 70, on: 'know' }, { part: 'head', tilt: 12, on: 'know' },
  ] }] },
  { id: 'point', label: 'Point ahead', beats: [{ say: 'Over there.', face: 'focused', motions: [
    { part: 'arm_r', forward: 85, out: 10, hold: 1.4 }, { part: 'elbow_r', bend: 5, hold: 1.4 },
    { part: 'hand_r', curl: 0.7, hold: 1.4 }, { part: 'head', turn: -10, hold: 1.4 },
  ] }] },
  { id: 'nose', label: 'Touch nose', beats: [{ say: 'Right on the nose.', motions: [{ part: 'hand_r', reach: 'nose', on: 'nose', hold: 1.0 }] }] },
  { id: 'scratch', label: 'Scratch head', beats: [{ say: 'Hmm.', face: 'curious', motions: [
    { part: 'hand_r', reach: 'head_top', hold: 1.4 }, { part: 'head', tilt: -10, nod: 8, hold: 1.4 },
  ] }] },
  { id: 'think', label: 'Chin, thinking', beats: [{ say: 'Let me think about that.', face: 'focused', motions: [
    { part: 'hand_r', reach: 'chin', on: 'think', hold: 1.4 }, { part: 'head', nod: -10, turn: 20, on: 'think', hold: 'beat' },
  ] }] },
  { id: 'fold', label: 'Fold arms', beats: [{ say: 'Not happening.', face: 'angry', motions: [
    { part: 'hands', reach: 'ribs', hold: 1.8 }, { part: 'head', turn: 20, repeat: 2, alt: true, at: 0.6, dur: 0.25 },
  ] }] },
  { id: 'clap', label: 'Palms together', beats: [{ say: 'Wonderful.', face: 'happy', motions: [{ part: 'hands', reach: 'hand', hold: 1.2 }] }] },
  { id: 'hips', label: 'Hands on hips', beats: [{ say: 'Well then.', motions: [{ part: 'hand_l', reach: 'hip_l', hold: 1.6 }, { part: 'hand_r', reach: 'hip_r', hold: 1.6 }] }] },
  { id: 'look', label: 'Look left, right', beats: [{ say: 'Anyone here?', face: 'curious', motions: [
    { part: 'head', turn: 55, at: 0, dur: 0.5, hold: 0.5 }, { part: 'eyes', look: 'left', at: 0, hold: 0.9 },
    { part: 'head', turn: -55, at: 1.1, dur: 0.6, hold: 0.5 }, { part: 'eyes', look: 'right', at: 1.1, hold: 0.9 },
  ] }] },
  { id: 'crouch', label: 'Crouch', beats: [{ say: 'Down low.', motions: [{ part: 'hips', y: -0.12, hold: 1.4 }, { part: 'torso', bend: 15, hold: 1.4 }] }] },
  { id: 'bow', label: 'Bow', beats: [{ say: 'Thank you.', face: 'happy', motions: [{ part: 'torso', bend: 40, hold: 1.0 }, { part: 'head', nod: 20, hold: 1.0 }] }] },
  { id: 'turn', label: 'Turn around', beats: [{ motions: [{ part: 'body', turn: 180, dur: 1.2, hold: 1.2 }], wait: 0.4 }] },
]);

/** Camera presets: [position, target] in stage units (Cornelius is one unit tall, soles on y = 0). */
export const CAMERA_VIEWS = Object.freeze({
  front: { label: 'Front', position: [0, 0.65, 2.6], target: [0, 0.6, 0] },
  three: { label: 'Three-quarter', position: [1.35, 0.95, 2.2], target: [0, 0.62, 0] },
  side: { label: 'Side', position: [2.6, 0.7, 0], target: [0, 0.6, 0] },
  face: { label: 'Face close-up', position: [0.15, 0.9, 1.3], target: [0, 0.85, 0] },
  wide: { label: 'Wide', position: [0, 1.7, 5.2], target: [0, 0.5, 0] },
});

/**
 * @param api {
 *   perform(beats, { liveSpeech }) -> Promise<{ ok, beats, warnings }>
 *   startDemo(ids?) -> Promise<{ ok, played }>
 *   ask(text) -> Promise<{ ok, beats, error? }>
 *   speak(text) -> Promise<{ ok }>
 *   stop(message?)
 *   setExpression(name), blink(), setGlasses(on)
 *   setCharacter(id) -> Promise<{ ok }>
 *   view                 StageView: setView(name), toggleGrid(), toggleSkeleton(model), toggleCapsules(actor)
 *   actor                Actor
 *   providers()          the provider list the page has; reloadProviders() -> Promise
 *   selectProvider(id) -> boolean
 *   exportTrainingData() -> { ok, examples, edited }   download the written takes as SFT .jsonl
 *   write(text, { after }) -> { ok, added }   ask the model for beats and add them to the script (nothing is performed)
 *   debugState()         window.studio.getDebugState()
 *   events               the event log array
 *   clearWarnings()
 *   download(name, blobOrText, type?)
 *   toggleHud() -> boolean
 *   production           studio/production.js (script, speech cache, bake, track)
 *   sampleScript         beats the "Load sample script" action puts in the script
 *   timeline()           the Timeline, once it exists
 *   exportVideo({ size, filename }) -> { frames, size, url, audioMissing }
 *   audioPanel(), audioPlayback()   the audio panel and playback, once they exist
 *   saveProject(name?) -> { filename, size }, openProject(filename?), refreshProjects(), projectStore
 * }
 */
export function createDebugActions(api) {
  const actions = [];
  const add = (action) => actions.push({ offline: true, ...action });

  // ---- scenes ------------------------------------------------------------------------
  for (const scene of DEMO_SCENES) {
    add({ id: `scene.${scene.id}`, group: 'Scenes', label: scene.title.replace(/\s*\(.*\)$/, ''), title: scene.title, run: () => api.startDemo([scene.id]) });
  }
  add({ id: 'scene.all', group: 'Scenes', label: 'All six, in a row', run: () => api.startDemo() });

  // ---- gestures ----------------------------------------------------------------------------
  for (const gesture of GESTURES) {
    add({ id: `gesture.${gesture.id}`, group: 'Gestures', label: gesture.label, run: () => api.perform(gesture.beats, { liveSpeech: false }) });
  }
  add({
    id: 'gesture.all', group: 'Gestures', label: 'Every gesture (smoke test)',
    run: async () => {
      const results = [];
      for (const gesture of GESTURES) {
        const result = await api.perform(gesture.beats, { liveSpeech: false });
        results.push({ id: gesture.id, ok: result.ok, warnings: result.warnings?.length || 0 });
        if (!result.ok) break;
      }
      return { ok: results.every((entry) => entry.ok && !entry.warnings), results };
    },
  });
  add({ id: 'gesture.relax', group: 'Gestures', label: 'Relax (release all)', run: async () => { api.stop('Relaxed.'); api.actor.puppet.releaseAll(performance.now() / 1000); return { ok: true }; } });

  // ---- face ---------------------------------------------------------------------------------------
  for (const expression of EXPRESSIONS) {
    add({ id: `face.${expression}`, group: 'Face', label: expression[0].toUpperCase() + expression.slice(1), run: async () => { api.setExpression(expression); return { ok: true, expression }; } });
  }
  add({ id: 'face.blink', group: 'Face', label: 'Blink', run: async () => { api.blink(); return { ok: true }; } });
  add({ id: 'face.glasses', group: 'Face', label: 'Glasses on/off', run: async () => { const on = !api.actor.glasses; api.setGlasses(on); return { ok: true, glasses: on }; } });

  // ---- speech ------------------------------------------------------------------------------------
  add({ id: 'speech.offline', group: 'Speech', label: 'Say a line (local timing)', run: () => api.perform([{ say: 'Testing the lip sync. One, two, three, four.' }], { liveSpeech: false }) });
  add({ id: 'speech.kokoro', group: 'Speech', label: 'Say a line (Kokoro)', offline: false, run: () => api.speak('Testing the speech server. One, two, three.') });
  add({
    id: 'speech.check', group: 'Speech', label: 'Check speech server', offline: false,
    run: async () => {
      const started = performance.now();
      try {
        const response = await fetch('/api/tts/generate', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: 'Check.', voice: 'af_bella', speaker: 'af_bella', speed: 1 }) });
        const body = await response.json().catch(() => ({}));
        return { ok: response.ok && typeof body.audio_url === 'string', status: response.status, duration: body.duration, cues: body.mouthCues?.length ?? 0, ms: Math.round(performance.now() - started) };
      } catch (error) {
        return { ok: false, error: error.message };
      }
    },
  });

  // ---- language model -----------------------------------------------------------------------------
  add({
    id: 'llm.providers', group: 'Model', label: 'List providers', offline: false,
    run: async () => { await api.reloadProviders(); const list = api.providers(); return { ok: list.providers.length > 0, default: list.default, providers: list.providers.map((p) => `${p.id}${p.available ? '' : ' (no key)'}`) }; },
  });
  add({
    id: 'llm.mock', group: 'Model', label: 'Ask the mock model', title: 'Needs the dev server started with --mock', offline: false,
    run: async () => {
      if (!api.selectProvider('mock')) return { ok: false, error: 'No "mock" provider: start the dev server with --mock (npm run dev:mock).' };
      return api.ask('Touch your nose, please.');
    },
  });
  add({ id: 'llm.hello', group: 'Model', label: 'Ask the selected model', offline: false, run: () => api.ask('Say hello to the camera and wave.') });

  // ---- script, bake, timeline ------------------------------------------------------------------------
  add({ id: 'script.sample', group: 'Script', label: 'Load sample script', title: 'Four beats: wave, shrug on a word, chin, nose', run: async () => { api.production.script.replaceAll(api.sampleScript); return { ok: true, beats: api.production.script.length }; } });
  add({ id: 'script.print', group: 'Script', label: 'Script to console', run: async () => { const beats = api.production.script.list(); console.info('[studio] script', JSON.stringify(beats, null, 1)); return { ok: true, beats: beats.length, revision: api.production.script.revision }; } });
  add({
    id: 'script.resolve', group: 'Script', label: 'Resolve speech', title: 'Synthesise every sentence the script needs; unchanged ones come from the cache',
    run: async () => {
      if (!api.production.script.length) api.production.script.replaceAll(api.sampleScript);
      const report = await api.production.resolve();
      return { ok: report.ok, total: report.total, cached: report.cached, fresh: report.fresh, failed: report.failed, errors: report.errors.slice(0, 3) };
    },
  });
  add({
    id: 'script.bake', group: 'Script', label: 'Bake script', title: 'Resolve speech, bake the pose track, show it on the stage',
    run: async () => {
      if (!api.production.script.length) api.production.script.replaceAll(api.sampleScript);
      const { stats, speech } = await api.production.bake();
      api.production.show();
      return { ok: stats.unresolved.length === 0, frames: stats.frames, seconds: Number(stats.seconds.toFixed(2)), ms: Math.round(stats.ms), bytes: stats.bytes, speechNew: speech.fresh, speechCached: speech.cached };
    },
  });
  add({
    id: 'script.play', group: 'Script', label: 'Play bake', title: 'Play the baked track from the start',
    run: async () => {
      if (!api.production.track) return { ok: false, error: 'Nothing is baked: run "Bake script" first.' };
      if (!api.actor.playback) api.production.show();
      return { ok: api.actor.play({ from: 0 }), duration: Number(api.production.track.duration.toFixed(2)) };
    },
  });
  add({ id: 'script.pause', group: 'Script', label: 'Pause bake', run: async () => { api.actor.pause(); return { ok: true, time: api.actor.playback?.time ?? null }; } });
  add({
    id: 'script.scrub', group: 'Script', label: 'Scrub to the middle', title: 'Pose the character at half the track, by lookup',
    run: async () => {
      if (!api.production.track) return { ok: false, error: 'Nothing is baked: run "Bake script" first.' };
      if (!api.actor.playback) api.production.show();
      api.actor.pause(); api.actor.seek(api.production.track.duration / 2);
      return { ok: true, time: Number(api.actor.playback.time.toFixed(2)) };
    },
  });
  add({ id: 'script.live', group: 'Script', label: 'Back to live puppet', run: async () => { api.production.hide(); return { ok: true }; } });

  // ---- audio ---------------------------------------------------------------------------------------------
  add({
    id: 'audio.add-sfx', group: 'Audio', label: 'Add a stock sound at the playhead', title: 'Needs the stock sound list (the dev server or v3 provides it)',
    run: async () => {
      const panel = api.audioPanel();
      const item = panel?.stock?.find((entry) => entry.category === 'sfx');
      if (!item) return { ok: false, error: 'The server offers no stock sounds.' };
      const id = panel.add(item);
      return { ok: true, id, clips: api.production.audio.length };
    },
  });
  add({ id: 'audio.clear', group: 'Audio', label: 'Clear the audio lane', run: async () => { for (const clip of [...api.production.audio]) api.production.removeAudio(clip.id); return { ok: true }; } });
  add({
    id: 'audio.state', group: 'Audio', label: 'Audio state to console',
    run: async () => { const playback = api.audioPlayback(); const state = { context: playback?.context?.state || 'not started', clips: api.production.audio.length, speechClips: api.production.track?.speech.length ?? 0, sounding: playback?.sources.length ?? 0, position: playback?.position() }; console.info('[studio] audio', state); return { ok: true, ...state }; },
  });

  // ---- export ---------------------------------------------------------------------------------------------
  add({
    id: 'export.mp4', group: 'Export', label: 'Export a tiny MP4 (320 x 180)', title: 'Needs FFmpeg behind the export routes (the dev server uses the one on your PATH; v3 has its own)', offline: false,
    run: async () => {
      if (!api.production.track) { if (!api.production.script.length) api.production.script.replaceAll(api.sampleScript); await api.production.bake(); api.production.show(); }
      const result = await api.exportVideo({ size: '320x180', filename: 'debug-export.mp4' });
      return { ok: result.frames > 0, frames: result.frames, bytes: result.size, url: result.url, audioMissing: result.audioMissing.length };
    },
  });

  // ---- projects ----------------------------------------------------------------------------------------
  add({ id: 'project.save', group: 'Project', label: 'Save project', title: 'Saves under the name in the Script panel', run: async () => { const saved = await api.saveProject(); return { ok: true, filename: saved.filename, bytes: saved.size }; } });
  add({ id: 'project.list', group: 'Project', label: 'List projects', run: async () => { const projects = await api.refreshProjects(); return { ok: true, projects: projects.map((p) => p.filename) }; } });
  add({
    id: 'project.roundtrip', group: 'Project', label: 'Save, reload, bake: identical?', title: 'Bakes, saves, opens the file again, bakes again and compares every frame',
    run: async () => {
      const { production } = api;
      if (!production.script.length) production.script.replaceAll(api.sampleScript);
      const first = (await production.bake()).track;
      const saved = await api.saveProject('debug-roundtrip');
      await api.openProject(saved.filename);
      if (production.track) return { ok: false, error: 'A loaded project must not carry a bake.' };
      const second = (await production.bake()).track;
      production.show();
      return { ok: first.equals(second), frames: second.frames, filename: saved.filename };
    },
  });

  // ---- set: lights, cameras, cuts (5.1) -------------------------------------------------------------
  add({ id: 'set.dim-key', group: 'Set', label: 'Dim the key light', title: 'Key light to 0.4; "Reset lights" brings it back', run: async () => { api.production.setLight('key', { intensity: 0.4 }); return { ok: true, key: api.production.set.lights.find((l) => l.id === 'key').intensity }; } });
  add({ id: 'set.reset-lights', group: 'Set', label: 'Reset lights', run: async () => { for (const light of defaultSet().lights) api.production.setLight(light.id, light); return { ok: true }; } });
  add({ id: 'set.save-camera', group: 'Set', label: 'Save the view as a camera', run: async () => { const camera = api.production.addCamera(api.view.cameraSpec()); return { ok: true, camera: camera.id }; } });
  add({ id: 'set.demo-cuts', group: 'Set', label: 'Demo cuts: front, face, wide', title: 'Cuts at 0, 2 and 4 s; scrub or play the bake to see them', run: async () => { for (const [time, camera] of [[0, 'front'], [2, 'face'], [4, 'wide']]) api.production.addCut(time, camera); return { ok: true, cuts: api.production.set.cuts.length }; } });
  add({ id: 'set.clear-cuts', group: 'Set', label: 'Clear cuts', run: async () => { api.production.clearCuts(); return { ok: true }; } });
  add({ id: 'set.import-v3-sample', group: 'Set', label: 'Import a v3-shaped sample set', title: 'Camera, lighting, a cut, a chair, a TV and a backdrop, in the shape of a v3 project. The real thing: the file chooser in the Set panel.', run: async () => { const report = api.production.importV3(structuredClone(V3_SAMPLE)); return { ok: true, ...report }; } });
  add({ id: 'set.backdrop', group: 'Set', label: 'Backdrop: studio favicon', title: 'Any picture path works; this one ships with the studio', run: async () => ({ ok: true, backdrop: api.production.setBackdrop({ image: '/studiov4/studio/favicon.svg', name: 'Favicon' }) }) });
  add({ id: 'set.backdrop-clear', group: 'Set', label: 'No backdrop', run: async () => { api.production.setBackdrop(null); return { ok: true }; } });
  add({ id: 'set.print', group: 'Set', label: 'Set to console', run: async () => { console.info('[studio] set', JSON.stringify(api.production.set, null, 1)); return { ok: true, lights: api.production.set.lights.length, cameras: api.production.set.cameras.length, cuts: api.production.set.cuts.length }; } });

  // ---- props, sockets, marks (5.2, 5.3) --------------------------------------------------------------------
  PROP_TYPES.forEach((type, index) => add({ id: `prop.add-${type}`, group: 'Props', label: `Add ${type}`, run: async () => { const prop = api.production.addProp(type, { position: [-0.9 + (index % 3) * 0.9, 0, -0.8 - Math.floor(index / 3) * 0.7], yaw: 0 }); return { ok: true, prop: prop.id }; } }));
  add({ id: 'prop.add-mark', group: 'Props', label: 'Add a floor mark', run: async () => { const mark = api.production.addMark({ position: [0, 0, 1.2], yaw: 180 }); return { ok: true, mark: mark.id }; } });
  add({ id: 'prop.add-path', group: 'Props', label: 'Add a curved path', run: async () => { const path = api.production.addPath({}); return { ok: true, path: path.id }; } });
  add({ id: 'prop.sockets', group: 'Props', label: 'Show sockets', title: 'Dots and arrows on every socket and mark', run: async () => { const box = document.querySelector('#prop-sockets'); const on = api.propLayer().toggleSockets(api.production.set, !api.propLayer().showSockets); if (box) box.checked = on; return { ok: true, on }; } });
  add({ id: 'prop.targets', group: 'Props', label: 'List the targets', title: 'Every socket and mark an act could aim at, to the console', run: async () => { const targets = api.production.targets(); console.info('[studio] targets', JSON.stringify(targets, null, 1)); return { ok: true, targets: targets.map((t) => t.id) }; } });
  add({ id: 'prop.tv-image', group: 'Props', label: 'Put a picture on the TV', title: 'Adds a TV if there is none; the picture is the studio favicon', run: async () => { let tv = api.production.set.props.find((p) => p.type === 'tv'); if (!tv) tv = api.production.addProp('tv', { position: [0, 0, -1.2] }); return { ok: true, prop: api.production.updateProp(tv.id, { image: '/studiov4/studio/favicon.svg' }).id }; } });
  add({ id: 'prop.clear', group: 'Props', label: 'Remove all props and marks', run: async () => { api.production.clearProps(); return { ok: true }; } });

  // ---- walking (phase 6) --------------------------------------------------------------------------------
  const walkLive = (label, act, say) => async () => { const result = await api.perform([{ say, act }], { liveSpeech: false }); return { ...result, label }; };
  add({ id: 'walk.center', group: 'Walking', label: 'Walk to the centre', run: walkLive('center', { do: 'walk', to: 'center' }, 'Back to the middle.') });
  add({ id: 'walk.left', group: 'Walking', label: 'Walk left', run: walkLive('left', { do: 'walk', to: 'left', face: 'viewer' }, 'Over to the left.') });
  add({ id: 'walk.right', group: 'Walking', label: 'Walk right', run: walkLive('right', { do: 'walk', to: 'right', face: 'viewer' }, 'And to the right.') });
  add({ id: 'walk.prop', group: 'Walking', label: 'Walk to the first prop', title: 'Adds a chair if the floor is empty; stops at its entry point, facing it', run: async () => { const { production } = api; if (!production.set.props.length) production.addProp('chair', { position: [1.2, 0, -0.6], yaw: 270 }); const id = production.set.props[0].id; const result = await api.perform([{ say: `I will go and stand by the ${id}.`, act: { do: 'walk', to: id } }], { liveSpeech: false }); return { ...result, prop: id }; } });
  add({ id: 'walk.path', group: 'Walking', label: 'Walk along a path', title: 'Adds a curved path if there is none', run: async () => { const { production } = api; if (!production.set.paths.length) production.addPath({}); const id = production.set.paths[0].id; const result = await api.perform([{ say: 'Taking the scenic route.', act: { do: 'walk', to: id } }], { liveSpeech: false }); return { ...result, path: id }; } });
  add({ id: 'walk.turn', group: 'Walking', label: 'Turn to the viewer', run: walkLive('turn', { do: 'turn', to: 'viewer' }, 'Hello again.') });
  add({ id: 'walk.sit', group: 'Walking', label: 'Sit on the first chair', title: 'Adds a chair if there is none; walks to it, turns and sits', run: async () => { const { production } = api; let chair = production.set.props.find((p) => p.type === 'chair'); if (!chair) chair = production.addProp('chair', { position: [1.2, 0, -0.6], yaw: 270 }); const id = chair.id ?? production.set.props.find((p) => p.type === 'chair').id; const result = await api.perform([{ say: 'I think I will sit down for this one.', act: { do: 'sit', to: id } }], { liveSpeech: false }); return { ...result, chair: id }; } });
  add({ id: 'walk.look-prop', group: 'Walking', label: 'Look at the first prop', run: async () => { const { production } = api; if (!production.set.props.length) production.addProp('table', { position: [1.1, 0, -0.3], yaw: 270 }); const id = production.set.props[0].id; const result = await api.perform([{ say: `That ${id} over there has caught my eye.`, act: { do: 'look', to: id } }], { liveSpeech: false }); return { ...result, prop: id }; } });
  add({ id: 'walk.look-viewer', group: 'Walking', label: 'Look at the viewer', run: walkLive('look', { do: 'look', to: 'viewer' }, 'Hello there, you.') });
  add({ id: 'walk.look-ahead', group: 'Walking', label: 'Look straight ahead again', run: walkLive('look', { do: 'look', to: 'ahead' }, 'Back to normal.') });
  add({ id: 'walk.stand', group: 'Walking', label: 'Stand up', run: walkLive('stand', { do: 'stand' }, 'Right, up we get.') });
  add({ id: 'walk.stop', group: 'Walking', label: 'Stop where he is', run: async () => { api.actor.stageBody?.cancel(); return { ok: true }; } });
  add({ id: 'walk.place-home', group: 'Walking', label: 'Put him back at the origin', run: async () => { api.actor.stageBody?.place(0, 0, 0); return { ok: true }; } });
  add({
    id: 'walk.script', group: 'Walking', label: 'Script: walk to the chair, sit-less', title: 'Loads a three-beat script that walks to a chair and a mark, then bakes and shows it',
    run: async () => {
      const { production } = api;
      production.clearProps();
      production.addProp('chair', { position: [1.1, 0, -0.5], yaw: 270 });
      production.addMark({ position: [-0.8, 0, 0.6], yaw: 180 });
      production.script.replaceAll([
        { say: 'Right, let me go over to the chair.', face: 'focused', act: { do: 'walk', to: 'chair1' } },
        { say: 'Nice spot. Now back to my mark.', face: 'happy', act: { do: 'walk', to: 'mark1' } },
        { say: 'And that is how you do it.', face: 'happy' },
      ]);
      const { track, stats } = await production.bake();
      production.show();
      return { ok: track.hasLocomotion, frames: stats.frames, seconds: Number(stats.seconds.toFixed(2)), warnings: stats.warnings };
    },
  });

  add({
    id: 'walk.grab-script', group: 'Walking', label: 'Script: pick up the ball, put it on the table', title: 'Walks to a ball, picks it up, carries it to a table and sets it down. No clips.',
    run: async () => {
      const { production } = api;
      production.clearProps();
      production.addProp('ball', { position: [-0.9, 0, 0.5] });
      production.addProp('table', { position: [1.0, 0, -0.4], yaw: 270 });
      production.script.replaceAll([
        { say: 'Ah, a ball. Let me pick that up.', face: 'happy', act: { do: 'grab', to: 'ball1' } },
        { say: 'Right, and over to the table with it.', face: 'focused', act: { do: 'release', to: 'table1' } },
        { say: 'There. Safe and sound.', face: 'happy' },
      ]);
      const { track, stats } = await production.bake();
      production.show();
      return { ok: track.hasLocomotion && track.drops.length === 1, frames: stats.frames, seconds: Number(stats.seconds.toFixed(2)), warnings: stats.warnings, drops: track.drops };
    },
  });
  add({
    id: 'walk.sit-script', group: 'Walking', label: 'Script: walk, sit, talk, stand', title: 'Walk to a chair, sit and talk, stand and go to the mark. No clips.',
    run: async () => {
      const { production } = api;
      production.clearProps();
      production.addProp('chair', { position: [1.1, 0, -0.5], yaw: 270 });
      production.addMark({ position: [-0.8, 0, 0.6], yaw: 180 });
      production.script.replaceAll([
        { say: 'Let me sit for this.', face: 'focused', act: { do: 'sit', to: 'chair1' } },
        { say: 'Much better. Now where was I?', face: 'happy' },
        { say: 'Right, back on my feet.', face: 'happy', act: [{ do: 'stand' }, { do: 'walk', to: 'mark1' }] },
      ]);
      const { track, stats } = await production.bake();
      production.show();
      return { ok: track.hasLocomotion, frames: stats.frames, seconds: Number(stats.seconds.toFixed(2)), warnings: stats.warnings };
    },
  });

  add({
    id: 'walk.scene-script', group: 'Walking', label: 'Script: the whole scene (walk, look, sit, talk, stand)', title: 'Looks at the TV, walks to the chair, sits and talks, then stands and picks up the ball. No clips.',
    run: async () => {
      const { production } = api;
      production.clearProps();
      production.addProp('tv', { position: [-1.5, 0, 0.5], yaw: 90 });
      production.addProp('chair', { position: [0.9, 0, 0.2], yaw: 270 });
      production.addProp('ball', { position: [-1.0, 0, 0.4] });
      production.script.replaceAll([
        { say: 'Right, what is on the telly?', face: 'happy', act: { do: 'look', to: 'tv1' } },
        { say: 'Let me get comfortable.', face: 'happy', act: { do: 'sit', to: 'chair1' } },
        { say: 'Lovely. Now, I do like a good chat.', face: 'happy', act: { do: 'look', to: 'viewer' } },
        { say: 'Time to move. What is that over there?', face: 'focused', act: [{ do: 'stand' }, { do: 'look', to: 'ball1' }] },
        { say: 'A ball. I will take that.', face: 'happy', act: { do: 'grab', to: 'ball1' } },
        { say: 'And that is the whole scene.', face: 'happy', act: { do: 'look', to: 'ahead' } },
      ]);
      const { track, stats } = await production.bake();
      production.show();
      return { ok: track.hasLocomotion && track.carried.length === 1, frames: stats.frames, seconds: Number(stats.seconds.toFixed(2)), warnings: stats.warnings };
    },
  });

  // ---- director: writing the script ---------------------------------------------------------------
  add({
    id: 'director.write-demo', group: 'Director', label: 'Write beats from a direction (mock model)', title: 'Uses the mock provider: adds a table, then asks it to write "walk to the table" into the script',
    run: async () => {
      const { production } = api;
      api.selectProvider?.('mock');
      production.clearProps();
      production.addProp('table', { position: [1.0, 0, -0.3], yaw: 270 });
      production.script.replaceAll([{ say: 'Here we go.', face: 'happy' }]);
      const result = await api.write('walk to the table1', { after: null });
      return { ok: result.ok, added: result.added, script: production.script.list().map((b) => ({ id: b.id, say: b.say, act: b.act })) };
    },
  });

  add({ id: 'director.export-sft', group: 'Director', label: 'Export the written takes as training data', run: async () => api.exportTrainingData() });

  // ---- camera ------------------------------------------------------------------------------------
  for (const [name, view] of Object.entries(CAMERA_VIEWS)) {
    add({ id: `camera.${name}`, group: 'Camera', label: view.label, run: async () => { api.view.setView(name); return { ok: true, view: name }; } });
  }

  // ---- character ----------------------------------------------------------------------------------
  for (const character of CHARACTERS) {
    add({ id: `character.${character.id}`, group: 'Character', label: character.label, title: character.id === 'cornelius' ? '' : 'Large file: the page stalls for a few seconds while it loads', run: () => api.setCharacter(character.id) });
  }

  // ---- overlays ------------------------------------------------------------------------------------
  add({ id: 'overlay.hud', group: 'Overlays', label: 'State readout', run: async () => ({ ok: true, on: api.toggleHud() }) });
  add({ id: 'overlay.skeleton', group: 'Overlays', label: 'Skeleton', run: async () => ({ ok: true, on: api.view.toggleSkeleton(api.actor.model) }) });
  add({ id: 'overlay.capsules', group: 'Overlays', label: 'Collision capsules', run: async () => ({ ok: true, on: api.view.toggleCapsules(api.actor) }) });
  add({ id: 'overlay.grid', group: 'Overlays', label: 'Floor grid', run: async () => ({ ok: true, on: api.view.toggleGrid() }) });

  // ---- diagnostics ----------------------------------------------------------------------------------
  add({ id: 'debug.stop', group: 'Diagnostics', label: 'Stop everything', run: async () => { api.stop(); return { ok: true }; } });
  add({ id: 'debug.state', group: 'Diagnostics', label: 'Debug state to console', run: async () => { const state = api.debugState(); console.info('[studio] debug state', state); return { ok: true, fps: state.fps, character: state.character, mode: state.pipeline?.mode }; } });
  add({ id: 'debug.events', group: 'Diagnostics', label: 'Download event log', run: async () => { api.download(`studio-events-${stamp()}.json`, JSON.stringify(api.events, null, 1), 'application/json'); return { ok: true, events: api.events.length }; } });
  add({ id: 'debug.screenshot', group: 'Diagnostics', label: 'Download screenshot', run: async () => { const blob = await new Promise((resolve) => api.view.renderer.domElement.toBlob(resolve, 'image/png')); api.download(`studio-${stamp()}.png`, blob); return { ok: Boolean(blob), bytes: blob?.size || 0 }; } });
  add({ id: 'debug.warnings', group: 'Diagnostics', label: 'Clear warnings', run: async () => { api.clearWarnings(); return { ok: true }; } });

  const ids = new Set();
  for (const action of actions) {
    if (ids.has(action.id)) throw new Error(`Duplicate debug action id "${action.id}".`);
    ids.add(action.id);
  }
  return actions;
}

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
}
