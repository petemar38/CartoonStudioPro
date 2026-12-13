# Changelog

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
