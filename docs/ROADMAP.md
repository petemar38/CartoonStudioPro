# Studio v4 roadmap

From the skeleton (phase 2, done) to a lean authoring studio. Each step is
small enough to finish, test and commit on its own, and ends with something
you can click in the Debug menu. Work top to bottom; tick a box when its
"done when" holds, and write under it what the next step needs to know.

The rule that makes v4 lean: **the beat script is the only thing anyone
authors.** Everything after it (speech, poses, frames) is derived, cached and
rebuilt on demand. No clip blending, no trims, no seams.

```
beat script (JSON, editable) -> speech resolve (Kokoro, cached) -> offline performer (virtual clock)
  -> fixed-rate bake (30 or 60 Hz) -> pose track (bones + face per frame) -> viewport scrub / MP4 export
```

Where a step says "port", the source is `../studiov3/src/...`. v3 runs three.js
r128 globals; v4 runs 0.180 ES modules: import from `three`, use
`outputColorSpace` / `SRGBColorSpace`, and re-tune light intensities (three
uses physically based light units since r155).

## Phase 2: skeleton (done, 2026-12-13)

- [x] Avatar `core/` and `renderer/` ported; the avatar's tests pass inside v4.
- [x] Stage view, actor, director panel, test bench, live pipeline through `/api/llm` and `/api/tts`.
- [x] FastAPI routes (`server/studiov4_routes.py`) and the dev server with `--mock`.
- [x] Debug actions menu.

Learned: the Cornelius FBX has no vertex normals (`studio/normals.js` adds
smooth ones). v3's app ends with a catch-all static mount at `/`, so
`install_studiov4()` puts its routes in front.

## Phase 3: script, bake, timeline (done, 2026-12-13)

The heart of v4. Performances stop being live-only and become something you can scrub and save.

- [x] **3.1 Seeded idle motion.** `renderer/motion.js` uses `Math.random` for blink timing, sway phase and idle
  gestures. Give `ProceduralMotion` an injectable random source (default `Math.random`, so the avatar's behaviour
  is unchanged) and a seeded one (e.g. mulberry32) for the bake.
  *Done when* two puppets with the same seed, stepped at the same dt, produce bit-identical bones for 20 s of idle
  (new test), and the existing suites still pass.
  Learned: `seededRandom(seed)` lives in `renderer/motion.js`; pass `{ random }` to `ProceduralMotion`. Order of random draws in the constructor is unchanged, so the avatar behaves as before.
- [x] **3.2 Virtual clock and instant player.** A `VirtualTransport` for `core/director.js`: a clock you advance by
  hand, a `player` whose `play()` resolves after advancing the clock by the clip's duration, and a `sleep` that
  advances instead of waiting. No changes to the director itself (it already takes these injected).
  *Done when* a test performs the six demo scenes through the real director with the virtual clock in well under
  real time and gets the same beat and word timings as the live path.
  Learned: `core/virtual-transport.js` gives the director `clock`, `player`, `sleep`; frames fire from `onFrame(time, dt)`; `onPlay/onPlayEnd` tell a recorder which clip sounds.
- [x] **3.3 Speech resolve with cache.** Before a bake, every `say` is synthesised once (Kokoro, or the local
  procedural timing offline) and stored with its beat: duration, mouth cues, word timings, audio file. Cache key:
  text + voice + speed. *Done when* re-resolving an unchanged script makes no request (test with the mock TTS),
  and a debug action "Resolve speech" reports cached/new counts.
  Learned: `studio/script.js` (Script, stable ids, `revision`), `studio/speech-resolver.js` (SpeechCache, `resolveSpeech`). Key is voice + speed + text; offline timing uses voice `offline` so it never shadows Kokoro clips.
- [x] **3.4 Bake.** `studio/bake.js`: run the offline performer at a fixed internal rate (30 or 60 Hz; the puppet
  smooths with `dt`, so the rate must be fixed) and record per frame: 33 bone quaternions, hips position, viseme,
  expression, blink. Store as `Float32Array`s. The feasibility study's proof of concept measured 0.3 ms/frame and about
  1 MB/min at 30 Hz. *Done when* baking twice gives identical arrays (test), and a debug action "Bake script"
  reports frames, ms and bytes.
  Learned: `studio/bake.js` + `studio/pose-track.js`; 33 bones x 4 floats + hips + face per frame, about 1 MB per minute at 30 Hz. Frame k is time k / fps. `BakeBody` (studio/bake-body.js) re-uses one off-screen model for every bake.
- [x] **3.5 Pose track playback.** The actor can be driven from a pose track instead of the live puppet: given a
  time, write the sampled bones (slerp between frames) and face state. *Done when* the debug action "Play bake"
  shows the same performance as the live run, and a test checks sampled bones against the baked frames.
  Learned: `PoseTrack#sample(time, { q, hips })` is slerp/lerp between frames; `Actor#loadTrack/seek/play/pause/clearTrack` drive the body from a track.
- [x] **3.6 Timeline strip.** Minimal UI under the viewport: a playhead, play/pause, scrub, and one lane showing
  beats as blocks with their `say` text. Port only the drawing ideas from v3 `ui/timeline_lane_renderer.js`,
  `ui/timeline_controls.js`; none of the waypoint or clip code. *Done when* scrubbing poses him exactly
  (lookup, no solver), and keyboard space/left/right work.
  Learned: `studio/timeline.js` (pure helpers + DOM class), keys Space/arrows/Home/End; `Production` (studio/production.js) ties script, speech, bake and actor together.
- [x] **3.7 Script editor.** The beat list as editable rows (say, face, motions JSON) next to the lane; editing one
  beat re-resolves only its speech and re-bakes. *Done when* editing a word re-times the word-anchored gesture on
  the lane.
  Learned: `studio/script-editor.js` rows write through `Script#update`; a re-bake is queued ~450 ms after the last keystroke (`Timeline#bake` coalesces overlapping requests). Word anchors re-time because the bake re-resolves only the changed sentence.
- [x] **3.8 Project format v4.** `{ version: 4, script: [...beats], speech: {cache refs}, stage: {...} }`, saved
  and loaded through v3's existing `/api/projects` routes (a different file extension or folder so v3 never opens
  it). Bakes are not saved; they are rebuilt on load. *Done when* save, reload, bake gives identical frames.
  Learned: `studio/project.js`; files are `<name>.studio4.json` in v3's projects folder through `/api/projects` (dev server twin: `scripts/lib/projects-route.js`, folder `.projects/`). The file starts with `format: studiov4_project`, so v3 lists it as not-a-project. The speech cache is saved as clip refs; the track is not.

## Phase 4: audio and export (done, 2026-12-13)

- [x] **4.1 Speech lane audio.** During playback the resolved speech clips play in sync with the playhead (seek
  included). Port the bus idea from v3 `audio/audio_mixer.js` (master, speech, SFX, music), not its UI.
  *Done when* scrubbing to mid-sentence starts the audio at the right offset.
  Learned: `studio/audio-lane.js` (pure `clipsOf`/`scheduleFrom`, `AudioPlayback` over Web Audio, `AudioSync` follows the actor's playback events: play, seek, pause, tick with drift resync). Decoding uses an OfflineAudioContext so no sound context is created before the first Play.
- [x] **4.2 Music/SFX lane.** One extra lane for uploaded or stock audio (`/api/audio/*` already exists).
  Learned: the audio lane is `production.audio` (`addAudio/updateAudio/removeAudio`), saved in the project; the Audio panel (`studio/audio-panel.js`) lists v3's `/api/audio/stock` and drags blocks on the timeline. Audio does not make a bake stale.
- [x] **4.3 MP4 export.** Render frames from the pose track at the project frame rate and send them to v3's
  `/api/export/mp4/*` session routes (see v3 `export/export_pipelines.js`, `server/export_session.py`), with the
  mixed audio. *Done when* an exported clip matches the viewport frame for frame and lip-sync is within one
  frame.
  Learned: `studio/exporter.js` (frames by seek + `StageView#captureFrame`, v3's session/frame/finalize routes), `studio/mixdown.js` + `studio/wav.js` (pure PCM mix, same bus gains as playback). `scripts/lib/export-route.js` is the dev server's twin with the FFmpeg on your PATH; tests run it against real FFmpeg.

## Phase 5: stage and props (done, 2026-12-14)

- [x] **5.1 Lighting and camera rigs.** Port v3 `stage/lighting.js` (key/fill/rim, editable) and
  `stage/camera_director.js` (named cameras, cuts on the timeline). Re-tune light intensities for 0.180.
  Learned: not a port. v3's lighting.js and camera_director.js are 1700 lines of editor; v4 keeps the data (`studio/set.js`: lights, named cameras, cuts; pure, saved in the project) and a small panel (`studio/set-panel.js`). Cuts are a lane on the timeline; the camera follows them on scrub, play and export (export seeks per frame, so it needs no extra code). Light values are the 0.180 ones from phase 2. `import * as Set` shadows the global `Set`: don't.
- [x] **5.2 Props.** Port prop loading, catalog, transform gizmo and serialisation (`stage/props_*.js`,
  `props/prop_catalog.js`, `transforms/gizmo.js`), without anything that plays clips.
  Learned: props are catalog entries made of coloured primitives (`studio/props.js`), so no model files are needed; a prop is `{id, type, position, yaw, scale, color}` and always stands on the floor. Drawing (`studio/prop-view.js`) is rebuilt from the data on every change; dragging on the floor goes through the production, so it is saved and undone like any edit. v3's gizmo (1000 lines) is replaced by floor drag plus x / z / turn numbers.
- [x] **5.3 Sockets.** Port `props/socket_*.js` and `props/smart_object*.js`: named points on props (seat, handle,
  screen). These become the targets of acts in phases 6 and 7.
  Learned: a socket is `{id, kind, at, yaw}` in the prop's frame (kinds: seat, entry, surface, hand, screen). `listTargets(set)` / `findTarget(set, 'chair1.seat')` give world position and facing; a bare prop id means its entry socket. Floor marks are targets too (`mark1`). Phases 6 and 7 aim acts at these ids.
- [x] **5.4 The `[stage]` line.** Describe the set to the model the way the avatar describes the desktop: props,
  sockets and marks with ids and positions, kept short. *Done when* the mock model can be asked about a named prop.
  Learned: the avatar already uses `[stage]` for the desktop (the protocol, the mock and the tests key on it), so v4's line is **`[set]`** (`studio/set-context.js`, one line, ids and positions, ≤12 items). The engine takes `getSet`; the protocol prompt gets `SET_PROMPT` only when the line is sent (not for an empty set). The mock answers "where is the table?" from the line (`setScene` in `core/demo-script.js`). Acts (phases 6-7) will name these ids.
- [x] **5.5 Import a v3 set.** Read props, cameras, lights and backdrop from a v3 project file (not its waypoints,
  trims or clips). *Done when* the `pt4_pilot` set appears in v4.
  Learned: `studio/v3-import.js` reads camera, lighting (azimuth/elevation → key position), stage cameras (their enabled spans become cuts, frame ÷ the file's fps), props (guessed from stock type/name; rotation radians → degrees) and the image plate, and reports what it left out (clips, waypoints, speech, unmatched props). Use the file chooser in the Set panel on a v3 project, e.g. `pt4_pilot.json`: it has no props or stage cameras, so you get its camera, lighting and the lab backdrop. `set.import-v3-sample` does the same offline. The backdrop URL `/assets/scenes/lab.jpg` resolves on the box (v3's assets) but not on the dev server.
- [x] **5.6 Backdrops and the TV prop** (`stage/backdrop_*.js`, `stage/prop_screen*.js`), if still wanted.
  Learned: a backdrop is one textured plane behind the stage (`set.backdrop`, a path or http(s) address); a TV's `image` shows on its screen part. No video yet.

## Phase 6: walking on the stage (done, 2026-12-14)

The avatar walks along a 1D screen floor; `core/desktop-gait.js` already places feet on a 2D ground plane.

- [x] **6.1 Stage acts in the protocol.** `walk` to a mark, a prop or a socket; `turn` to face something; `stop`.
  Start from `core/desktop-spec.js` / `desktop-protocol.js` (copy to `stage-spec.js` / `stage-protocol.js`;
  leave the desktop ones for the avatar).
  Learned: `core/stage-protocol.js` (walk / turn / stop; `to` = prop, socket, mark, path, place word or [x, z]; `face`, `speed`). The studio installs it with `useActNormalizer` so the model, the editor and the test bench all read acts the same way; the avatar's desktop normaliser stays the default for its own tests. The prompt (`SET_PROMPT`) and the native tool schema teach it only while a `[set]` line is sent.
- [x] **6.2 Stage actor.** Moves the body root along a path on the floor (straight, then curves from v3's
  `animation/splines.js`), turning on the spot when needed, and feeds `Gait` for the footsteps.
  *Done when* the foot-slip metric from the avatar's tests stays at 0 on straight, curved and turning paths.
  Learned: `core/stage-actor.js` plans turn → travel (eased, rounded-corner path from `core/stage-path.js`) → turn → settle and feeds the avatar's `Gait` unchanged; `studio/stage-body.js` pairs it with the avatar's `DesktopPuppet` (copied to `renderer/desktop/`) which poses legs, arms and ankle goals. The model is turned by the root, not by the `body.turn` channel, so feet are given in the turned frame. The foot-slip check is on the planted spot `(px, pz)`: 0 at 30 to 120 fps, jittered frames, on straight, curved, turning and there-and-back walks. The rig is only taken over while an act runs or the feet settle, so scripts without acts bake exactly as before.
- [x] **6.3 Paths in the editor.** Draw a path or drop a mark on the floor (ideas from v3 `animation/pathlines.js`);
  acts can name it.
  Learned: paths are `set.paths` (named polylines, 2 to 12 points, saved in the project); drag the dots on the floor (green start, gold end) or use + / - point in the panel. A walk can name one (`path1`) and follows it with rounded corners.
- [x] **6.4 Bake with locomotion.** The bake records the root transform too; scrubbing a walk is exact.
  Learned: `PoseTrack.root` (x, z, yaw per frame, +12 bytes a frame) is sampled with the short way round for yaw; playback, scrubbing and export put the character's group there (`actor.onPlayback` moves it at once, so an export that seeks frame by frame is right). In a bake `whenDone` waits on the virtual clock (`vt.sleep`), so an act-only beat cannot hang. Moving a prop makes a bake stale only for scripts that have acts.

## Phase 7: sitting, grabbing, looking (done, 2026-12-14)

- [x] **7.1 Sit and stand** on a seat socket: walk to its entry point, turn, lower the hips with free legs
  (`setStance`, as on the desktop's title bar), and back up. *Done 2026-12-14.* Learned: `sit`/`stand` are stage verbs;
  `sit` takes a prop id (its `seat` socket) and walks to its entry point first; asking to walk from a seat stands up
  first. A sit or stand under way is atomic (`cancel` finishes it, so he is never half way down). Root height `y` is now
  part of `PoseTrack.root` (x, y, z, yaw; 16 B/frame). The cartoon's thighs are 0.37 above his soles, so the catalog
  chair is 0.3 high: he sinks onto it. Legs are free while seated (`feet.*.free`), hands rest on the thighs.
- [x] **7.2 Grab and release** a hand socket: `scheduleReach` with a `{ world }` target, then parent the prop to
  the hand bone until release. *Done 2026-12-14.* Learned: `grab` walks to the prop's entry socket, stoops if the grip
  is low (new `stoop` stance), reaches with the nearer hand, then carries it in front of him; `release` takes a
  surface, mark, point or nothing (just ahead of his feet). The bake records what is in a hand per frame
  (`PoseTrack.carry`, `carried`) and where things were put down (`drops`); `PoseTrack.propsAt(time)` says where every
  moving prop is, and `PropLayer.follow` puts it in the hand bone or at the drop. His arms are short: floor props have
  to be big (the ball is 0.14 radius) and the entry socket close (0.24); the hand ends about 0.1 from the grip.
- [x] **7.3 Look at** a prop, a mark or the active camera (head, eyes, torso share). *Done 2026-12-14.* Learned: `look`
  is a standing order, not a move: it stays until `look ahead`, and the bearing is recomputed every frame, so he keeps
  his eyes on a thing while he walks. Head takes 65% of the turn (to 55 degrees), then torso (to 22), then the eyes.
  "The camera" means the viewer side (+z), not the active camera of a cut. Props have a `.center` target to look at.
- [x] *Done when* a walk, sit, talk, stand scene runs from beats alone, with no clips. (`walk.scene-script`: look at the TV, sit, talk, stand, pick up the ball; 51 s, no warnings. Phase 7 done 2026-12-14.)

## Phase 8: directing with a model (done, 2026-12-14)

- [x] **8.1 Director panel writes the script.** *Done 2026-12-14.* Learned: the beats come back normalised, so `beatToAuthoring` + `authorAct` turn them back into what a script keeps (round trip tested); the model sees a `[script]` line (last 6 beats) so a second direction carries on; the first beat of a take keeps `written` (direction, exact request, original) for 8.3. A prompt appends beats to the script (instead of only performing
  live); the user edits them. DeepSeek flash by default, Gemini switchable (`server/llm_providers.json`).
- [x] **8.2 Studio protocol prompt.** *Done 2026-12-14* (`SCRIPT_WRITER_PROMPT`, `STAGE_EXAMPLES` in the `[set]` prompt, tested valid). Examples from real edited scripts still need real use: export some takes (8.3) and swap them in. The avatar's prompt with stage acts and the `[stage]` line; examples from
  real edited scripts.
- [x] **8.3 Export for fine-tuning.** *Done 2026-12-14* (`studio/sft-export.js`, "Training data" button, `director.export-sft`; merged format, `meta.edited` marks hand-corrected takes). Not wired to the avatar's train/val/eval splitting: do that when there is enough data. Edited scripts written in the avatar's SFT format
  (cornelius-avatar `scripts/export-sft.js`), so studio work becomes training data for the small local models.

## Open items not tied to a phase

- The studio persona in `config.json` (`llm.systemPrompt`) is a first draft.
- On a provider's first real use, check whether its reasoning arrives as `reasoning_content` (filtered) or in the
  text.
- The zombies stall the page for seconds while they load (FBXLoader is synchronous); decimated meshes or a worker
  loader would fix it.
