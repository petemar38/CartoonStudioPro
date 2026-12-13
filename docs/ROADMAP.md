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

## Phase 3: script, bake, timeline

The heart of v4. Performances stop being live-only and become something you can scrub and save.

- [ ] **3.1 Seeded idle motion.** `renderer/motion.js` uses `Math.random` for blink timing, sway phase and idle
  gestures. Give `ProceduralMotion` an injectable random source (default `Math.random`, so the avatar's behaviour
  is unchanged) and a seeded one (e.g. mulberry32) for the bake.
  *Done when* two puppets with the same seed, stepped at the same dt, produce bit-identical bones for 20 s of idle
  (new test), and the existing suites still pass.
- [ ] **3.2 Virtual clock and instant player.** A `VirtualTransport` for `core/director.js`: a clock you advance by
  hand, a `player` whose `play()` resolves after advancing the clock by the clip's duration, and a `sleep` that
  advances instead of waiting. No changes to the director itself (it already takes these injected).
  *Done when* a test performs the six demo scenes through the real director with the virtual clock in well under
  real time and gets the same beat and word timings as the live path.
- [ ] **3.3 Speech resolve with cache.** Before a bake, every `say` is synthesised once (Kokoro, or the local
  procedural timing offline) and stored with its beat: duration, mouth cues, word timings, audio file. Cache key:
  text + voice + speed. *Done when* re-resolving an unchanged script makes no request (test with the mock TTS),
  and a debug action "Resolve speech" reports cached/new counts.
- [ ] **3.4 Bake.** `studio/bake.js`: run the offline performer at a fixed internal rate (30 or 60 Hz; the puppet
  smooths with `dt`, so the rate must be fixed) and record per frame: 33 bone quaternions, hips position, viseme,
  expression, blink. Store as `Float32Array`s. The feasibility study's proof of concept measured 0.3 ms/frame and about
  1 MB/min at 30 Hz. *Done when* baking twice gives identical arrays (test), and a debug action "Bake script"
  reports frames, ms and bytes.
- [ ] **3.5 Pose track playback.** The actor can be driven from a pose track instead of the live puppet: given a
  time, write the sampled bones (slerp between frames) and face state. *Done when* the debug action "Play bake"
  shows the same performance as the live run, and a test checks sampled bones against the baked frames.
- [ ] **3.6 Timeline strip.** Minimal UI under the viewport: a playhead, play/pause, scrub, and one lane showing
  beats as blocks with their `say` text. Port only the drawing ideas from v3 `ui/timeline_lane_renderer.js`,
  `ui/timeline_controls.js`; none of the waypoint or clip code. *Done when* scrubbing poses him exactly
  (lookup, no solver), and keyboard space/left/right work.
- [ ] **3.7 Script editor.** The beat list as editable rows (say, face, motions JSON) next to the lane; editing one
  beat re-resolves only its speech and re-bakes. *Done when* editing a word re-times the word-anchored gesture on
  the lane.
- [ ] **3.8 Project format v4.** `{ version: 4, script: [...beats], speech: {cache refs}, stage: {...} }`, saved
  and loaded through v3's existing `/api/projects` routes (a different file extension or folder so v3 never opens
  it). Bakes are not saved; they are rebuilt on load. *Done when* save, reload, bake gives identical frames.

## Phase 4: audio and export

- [ ] **4.1 Speech lane audio.** During playback the resolved speech clips play in sync with the playhead (seek
  included). Port the bus idea from v3 `audio/audio_mixer.js` (master, speech, SFX, music), not its UI.
  *Done when* scrubbing to mid-sentence starts the audio at the right offset.
- [ ] **4.2 Music/SFX lane.** One extra lane for uploaded or stock audio (`/api/audio/*` already exists).
- [ ] **4.3 MP4 export.** Render frames from the pose track at the project frame rate and send them to v3's
  `/api/export/mp4/*` session routes (see v3 `export/export_pipelines.js`, `server/export_session.py`), with the
  mixed audio. *Done when* an exported clip matches the viewport frame for frame and lip-sync is within one
  frame.

## Phase 5: stage and props

- [ ] **5.1 Lighting and camera rigs.** Port v3 `stage/lighting.js` (key/fill/rim, editable) and
  `stage/camera_director.js` (named cameras, cuts on the timeline). Re-tune light intensities for 0.180.
- [ ] **5.2 Props.** Port prop loading, catalog, transform gizmo and serialisation (`stage/props_*.js`,
  `props/prop_catalog.js`, `transforms/gizmo.js`), without anything that plays clips.
- [ ] **5.3 Sockets.** Port `props/socket_*.js` and `props/smart_object*.js`: named points on props (seat, handle,
  screen). These become the targets of acts in phases 6 and 7.
- [ ] **5.4 The `[stage]` line.** Describe the set to the model the way the avatar describes the desktop: props,
  sockets and marks with ids and positions, kept short. *Done when* the mock model can be asked about a named prop.
- [ ] **5.5 Import a v3 set.** Read props, cameras, lights and backdrop from a v3 project file (not its waypoints,
  trims or clips). *Done when* the `pt4_pilot` set appears in v4.
- [ ] **5.6 Backdrops and the TV prop** (`stage/backdrop_*.js`, `stage/prop_screen*.js`), if still wanted.

## Phase 6: walking on the stage

The avatar walks along a 1D screen floor; `core/desktop-gait.js` already places feet on a 2D ground plane.

- [ ] **6.1 Stage acts in the protocol.** `walk` to a mark, a prop or a socket; `turn` to face something; `stop`.
  Start from `core/desktop-spec.js` / `desktop-protocol.js` (copy to `stage-spec.js` / `stage-protocol.js`;
  leave the desktop ones for the avatar).
- [ ] **6.2 Stage actor.** Moves the body root along a path on the floor (straight, then curves from v3's
  `animation/splines.js`), turning on the spot when needed, and feeds `Gait` for the footsteps.
  *Done when* the foot-slip metric from the avatar's tests stays at 0 on straight, curved and turning paths.
- [ ] **6.3 Paths in the editor.** Draw a path or drop a mark on the floor (ideas from v3 `animation/pathlines.js`);
  acts can name it.
- [ ] **6.4 Bake with locomotion.** The bake records the root transform too; scrubbing a walk is exact.

## Phase 7: sitting, grabbing, looking

- [ ] **7.1 Sit and stand** on a seat socket: walk to its entry point, turn, lower the hips with free legs
  (`setStance`, as on the desktop's title bar), and back up.
- [ ] **7.2 Grab and release** a hand socket: `scheduleReach` with a `{ world }` target, then parent the prop to
  the hand bone until release.
- [ ] **7.3 Look at** a prop, a mark or the active camera (head, eyes, torso share).
- [ ] *Done when* a walk, sit, talk, stand scene runs from beats alone, with no clips.

## Phase 8: directing with a model

- [ ] **8.1 Director panel writes the script.** A prompt appends beats to the script (instead of only performing
  live); the user edits them. DeepSeek flash by default, Gemini switchable (`server/llm_providers.json`).
- [ ] **8.2 Studio protocol prompt.** The avatar's prompt with stage acts and the `[stage]` line; examples from
  real edited scripts.
- [ ] **8.3 Export for fine-tuning.** Edited scripts written in the avatar's SFT format
  (cornelius-avatar `scripts/export-sft.js`), so studio work becomes training data for the small local models.

## Open items not tied to a phase

- The studio persona in `config.json` (`llm.systemPrompt`) is a first draft.
- On a provider's first real use, check whether its reasoning arrives as `reasoning_content` (filtered) or in the
  text.
- The zombies stall the page for seconds while they load (FBXLoader is synchronous); decimated meshes or a worker
  loader would fix it.
