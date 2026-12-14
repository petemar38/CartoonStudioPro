# Changelog

## [2026-12-14] feat(phase 8): the director writes the script

* "Write into script" (Ctrl+Shift+Enter): a direction goes to the model with `[script]` and `[set]` lines; the beats are added after the selected beat, nothing is performed.
* `SCRIPT_WRITER_PROMPT`, stage examples in the prompt; mock model now carries out verbs (walk, sit, grab, release, look).
* "Training data": written takes with your edits as SFT `.jsonl` (merged format). `director.write-demo`, `director.export-sft`.

## [2026-12-14] feat(phase 7.3): look at

* `look` act: a prop (its centre), a mark, a place, a point, the viewer, or `ahead`. Head, torso and eyes share the turn and keep
  tracking while he moves. `walk.look-*` and `walk.scene-script` debug actions.

## [2026-12-14] feat(phase 7.2): grab and release

* `grab` / `release` acts: walk to the prop, stoop if it is low, reach with the nearer hand, carry, set down on a table,
  a mark, a point or the floor ahead. One thing at a time.
* `PoseTrack` records the carry per frame and the put-down points; the picture moves the prop with the hand bone.
* `stoop` stance; `[set]` prompt and tool schema teach sit/stand/grab/release. Debug action `walk.grab-script`.

## [2026-12-14] feat(phase 7.1): sit and stand

* `sit` (to a prop's seat socket, walking there first) and `stand` acts; walking from a seat stands up first.
* `PoseTrack.root` gains `y`; the picture lowers him onto the chair. Chair, table, lamp, TV resized to his scale.
* Debug actions `walk.sit`, `walk.stand`, `walk.sit-script` (walk, sit, talk, stand, walk on).

## [2026-12-14] feat(phase 6): walking on the stage

* `core/stage-protocol.js`, `core/stage-path.js`, `core/stage-actor.js`: walk / turn / stop to props, sockets, marks, paths and
  places; planted feet never move (tested at 30 to 120 fps and with uneven frames).
* `studio/stage-body.js` + the avatar's `DesktopPuppet` and `measureBody` (now in `renderer/desktop/`) pose the rig.
* `PoseTrack.root`: the bake records where he stands; scrubbing, playback and export follow. Live beats can walk too.
* Paths on the floor (drag the dots), `[set]` line lists them; the prompt and tool schema teach acts when a set is sent.
* Debug actions: `walk.*` (centre, left, right, prop, path, turn, stop, script), `prop.add-path`.

## [2026-12-14] feat(phase 5.5-5.6): import a v3 set, backdrop, TV picture

* `studio/v3-import.js`: cameras, cuts, lighting, props and the image plate from a v3 project file, with a report of what
  was left out. File chooser in the Set panel; `set.import-v3-sample` for offline.
* Backdrop (a picture behind the stage) and a picture on a TV prop's screen.

## [2026-12-14] feat(phase 5.4): the [set] line

* `studio/set-context.js` describes the props, marks and where Cornelius stands in one line; the conversation engine
  sends it (`getSet`) with a short prompt paragraph, only when there is something on the floor.
* The mock model answers questions about a named prop from the line. (`[stage]` stays the avatar's desktop line.)

## [2026-12-14] feat(phase 5.2-5.3): props, sockets and floor marks

* `studio/props.js`: catalog of six props (chair, table, crate, ball, floor lamp, TV) with sockets; marks on the floor;
  `listTargets` / `findTarget` give every socket and mark a world position and facing. Saved in the project.
* `studio/prop-view.js`, `prop-panel.js`: props drawn in the scene, dragged on the floor, edited in numbers; sockets can be
  shown as dots (never in exported frames).
* Debug actions: `prop.add-<type>`, `prop.add-mark`, `prop.sockets`, `prop.targets`, `prop.clear`.

## [2026-12-14] feat(phase 5.1): lights, cameras and cuts

* `studio/set.js`: the set as plain data (ambient/key/fill/rim lights, named cameras, cuts), saved in the project
  (`set`; older files get the defaults).
* Set panel: light intensity and colour, save a camera from the viewport, "cut here" at the playhead, follow-the-cuts switch.
  A camera lane on the timeline shows the cuts; scrubbing, playing and exporting follow them.
* Debug actions: `set.dim-key`, `set.reset-lights`, `set.save-camera`, `set.demo-cuts`, `set.clear-cuts`, `set.print`.

## [2026-12-13] feat(phase 4): sound on playback, audio lane, MP4 export

* 4.1 `studio/audio-lane.js`: speech clips sound in step with the playhead; seeking mid-sentence starts the clip at the
  right offset; drift is resynced.
* 4.2 Audio panel and lane: mixer (master, speech, sound fx, music), stock sounds from `/api/audio/stock`, draggable
  blocks on the timeline, saved in the project.
* 4.3 `studio/exporter.js`, `studio/mixdown.js`, `studio/wav.js`: render every frame by lookup, mix the audio with the
  playback's bus gains, encode through the `/api/export/mp4/*` routes. Debug overlays stay out of exported frames.
* Dev server: twins of v3's stock-audio and export routes (`scripts/lib/stock-audio.js`, `export-route.js`; FFmpeg on PATH).
* Tests: audio scheduling with a fake Web Audio context; export against real FFmpeg (frame count, duration, audio track,
  speech within one frame of the baked mouth); browser e2e covers sound, lane drag and a 313-frame export.

## [2026-12-13] feat(phase 3): bake pipeline, timeline, script editor, projects

* 3.1 `ProceduralMotion` takes `{ random }` (default `Math.random`); `seededRandom(seed)` for the bake. Same seed, same
  bones, bit for bit, over 20 s of idle.
* 3.2 `core/virtual-transport.js`: the director's clock, player and sleep on a virtual clock; the six demo scenes run
  through the real director in a fraction of real time with exact timings.
* 3.3 `studio/script.js` (the beat script, stable ids, revision) and `studio/speech-resolver.js` (cache keyed by voice,
  speed and text; unchanged scripts make no request).
* 3.4 `studio/bake.js`, `studio/pose-track.js`, `studio/bake-body.js`: fixed-rate bake into typed arrays, about 1 MB per
  minute, bit-identical on repeat.
* 3.5 `PoseTrack#sample` and `Actor#loadTrack/seek/play/pause/clearTrack`: playback is a lookup.
* 3.6 `studio/timeline.js` (play, scrub, beat blocks, Space / arrows / Home / End) and `studio/production.js`.
* 3.7 `studio/script-editor.js`: the beat list as rows (say, face, wait, motions JSON); edits re-bake on their own.
* 3.8 `studio/project.js`: `.studio4.json` projects through `/api/projects` (v3's routes, or the dev server's twin); a
  loaded project bakes to the same frames.
* Debug menu: a Script group (load sample, resolve speech, bake, play, scrub, back to live).
* Tests: seeded idle, virtual transport, script and speech cache, bake, pose playback; e2e covers bake, scrub, keys.

## [2026-12-13] feat(debug): debug actions menu; contributing guide and roadmap

* `studio/debug-actions.js` + `studio/debug-menu.js`: 56 one-click actions (scenes, 15 gestures, expressions,
  camera views, characters, skeleton / collision-capsule / state overlays, speech and model checks, event-log and
  screenshot downloads), all but five working with no server. Opens from the top bar or the ` key;
  `window.studio.actions`; `?action=<id>,<id>` runs actions on load.
* Tests: every gesture is valid protocol and performs on the real rig within limits with the feet planted; the
  end-to-end run executes every action and `?action=`.
* Replaced the agent instruction file with `CONTRIBUTING.md` and `docs/ROADMAP.md` (phases 3 to 8 as small,
  checkable steps). No keys, agent files or shift notes in the tree.

## [2026-12-13] feat(v4): phase 2 skeleton

* New lean studio on three.js 0.180 (vendored), built around the avatar's beat protocol and puppet.
  `core/` and `renderer/` ported from cornelius-avatar unchanged, without desktop mode, telemetry,
  mood network or Electron.
* `studio/`: stage view (lights, floor, orbit camera), actor (character, puppet, face per frame), the
  page wiring (director panel, test bench, character panel), smooth normals for the normal-less
  Cornelius mesh.
* Language models through the studio's server: `/api/llm/providers` and
  `/api/llm/<id>/v1/chat/completions`, keys server-side only. DeepSeek flash by default, Gemini flash and
  the local 24B as alternatives. FastAPI twin in `server/studiov4_routes.py`, installed into v3's app with
  a five-line hook; Node twin in `scripts/dev-server.js` with `--mock`.
* Tests: the avatar's 152 Node tests pass inside v4; 17 new (dev server and proxy, normals, portability
  rewritten for v4); 9 Python tests for the routes; a 24-check headless-Chrome end-to-end run.
