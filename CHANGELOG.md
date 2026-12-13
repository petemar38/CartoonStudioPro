# Changelog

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
