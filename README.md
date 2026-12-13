# Cornelius Studio v4

The studio rebuilt around the avatar's puppet and beat protocol. Cornelius is
driven by 51 anatomical joint channels, hand and foot IK and self-collision
(`renderer/puppet/`), directed by beats a language model or a person writes
(`core/`). No mocap clips are played, blended, trimmed or seam-matched; the
clips only supplied his rest pose, pace and gait (`renderer/puppet/mocap-profile.js`).

Phases 2 and 3 are done: a character on a stage, the live pipeline
(model → beats → speech → puppet) in the browser, and now the **script**: edit
the beats, bake them offline into a pose track, scrub and play them on a
timeline, save them as a project. What comes next (audio lanes, export, props,
walking) is in [docs/ROADMAP.md](docs/ROADMAP.md); how to work on it is in
[CONTRIBUTING.md](CONTRIBUTING.md).

```
studio page (/studiov4/)
  Director: prompt ──► /api/llm/<provider>/v1/chat/completions ──► DeepSeek flash | Gemini | local 24B
                                │ streamed reply
                                ▼
           core/response-assembler ──► beats ──► core/director ──► /api/tts/generate (Kokoro + Rhubarb)
                                                     │
                                                     ▼
                                           core/performer ──► renderer/puppet ──► bones
  Test bench: beats JSON or a demo scene ──► the same director, performer and puppet

script (editable beats) ──► speech resolve (cached) ──► bake on a virtual clock, fixed rate ──► pose track
   ▲ edit, save/open (.studio4.json)                                                              │
   └──────────────────────────────  timeline: play, scrub, keys  ◄───────────────────────────────┘
```

## Run it

On the box, v4 is served by the existing FastAPI app (studiov3's
`audio_server.py`), next to v3, at **`http://linuxbox.local:8000/studiov4/`**.
Install once: see [server/README.md](server/README.md) (a five-line hook and the
API keys).

Anywhere else, the dev server stands in for the box:

```
npm install               # three 0.180.0, for the tests only (the page uses vendor/three)
npm run dev:mock          # http://127.0.0.1:8004/studiov4/ with mock LLM + mock Kokoro: no network, no keys
npm run dev               # same page; speech from 127.0.0.1:8000, real providers (keys in server/secrets.env)
node scripts/dev-server.js --tts http://linuxbox.local:8000   # speech from the box
```

In the page:

* **Director**: pick a language model, type a direction, **Ask** (Ctrl+Enter).
  **Say it** speaks the text as it is, without a model. **Stop** or Esc cuts
  everything off.
* **Test bench**: pick a demo scene or paste beats, then **Perform JSON** (at
  once) or **Stream scene** (token by token, as a model would). **All demos**
  plays the six. Tick *Use the speech server* to hear Kokoro; otherwise speech
  is timed locally with silent lip-sync.
* **Character**: the cast (Cornelius first; the two zombies load too, slowly),
  voice, idle motion, glasses. Drag to orbit, scroll to zoom, right-drag to pan.
* **Debug** (top right, or the ` key): one button per thing the studio can do,
  all of them working offline: demo scenes, 15 gestures, expressions, camera
  views, overlays (skeleton, collision capsules, state readout), speech and
  model checks, event-log and screenshot downloads. `?action=camera.face,face.happy`
  in the address bar runs actions on load.
* From the DevTools console: `studio.perform({ say: "Hi.", motions: [{ part: "hand_r", reach: "nose", on: "Hi" }] })`,
  `studio.startDemo(['bow'])`, `studio.ask('wave at the camera')`, `studio.actions.run('gesture.shrug')`,
  `studio.getDebugState()`, `studio.events`.

The beat protocol is the avatar's, unchanged: [docs/PUPPET_PROTOCOL.md](docs/PUPPET_PROTOCOL.md)
(copied from cornelius-avatar; section 5, desktop acts, does not apply on the stage yet), or
`npm run protocol:print`.

## Language models

The page never holds a key and never picks the model. `server/llm_providers.json`
lists the providers; the server sets `model`, caps `max_tokens`, adds the
provider's extras and the key, and streams the answer back unchanged.

| id | model | key |
| --- | --- | --- |
| `deepseek` (default) | `deepseek-flash`, the avatar's teacher model | `DEEPSEEK_API_KEY` |
| `gemini` | `gemini-3.8-flash` via Google's OpenAI-compatible endpoint, `reasoning_effort: low` | `GEMINI_API_KEY` |
| `local` | the box's llama.cpp on :8080 (`LFM2.5-24B-A2B`, starts inside `<think>`) | none |

All three use `toolMode: "inline"` (beats as JSON lines in the text), the format
the avatar's teacher data and fine-tunes were made in. Change a model name in the
JSON file; no restart needed.

## Tests

```
npm test                  # 173 Node tests: the avatar's suites, the dev server and proxy, normals, debug actions, portability
                          # (149 run, the rest skip, without the optional zombie rigs and mocap clips: assets/README.md)
npm run test:server       # 9 Python tests: server/studiov4_routes.py inside a v3-shaped FastAPI app (needs fastapi, httpx)
cd tools/verify && npm install && cd ../.. && npm run e2e -- --chrome /usr/bin/google-chrome
                          # 27 checks in headless Chrome: the six demo scenes, the test bench, a live turn
                          # against the mock model and mock Kokoro, a provider without a key, Esc, every
                          # debug action, ?action= on load
npm run e2e -- --url http://linuxbox.local:8000/studiov4/       # the same page on the box (no live turn)
```

`tools/verify` draws with Chrome's software renderer: its frame rates say
nothing about a real GPU.

## Layout

```
index.html, config.json     the page (CSP allows only its import map: `npm run csp` after editing it) and its settings
studio/                     v4's own code: app.js (wiring), stage-view.js (renderer, lights, floor, cameras, overlays),
                            actor.js (character + puppet + face per frame, or a baked track), debug-actions.js + debug-menu.js,
                            script.js, speech-resolver.js, bake.js, bake-body.js, pose-track.js, production.js,
                            timeline.js, script-editor.js, project.js, audio-lane.js, audio-panel.js, mixdown.js,
                            wav.js, exporter.js, normals.js, styles.css
core/                       from the avatar (plus virtual-transport.js, v4's offline clock): protocol, stream parsing, director, performer, conversation,
                            characters; desktop-spec/-protocol/-gait/-geometry stay as the basis for stage acts (phase 6)
renderer/                   from the avatar, unchanged: puppet/, characters/, face, visemes, speech player, idle motion
assets/                     cornelius.fbx (byte-identical to v3's cornelius_final_rigged.fbx); the zombies and 3 mocap
                            clips are optional and not published (assets/README.md)
vendor/three/               three.js 0.180.0, only the files the page loads (`npm run vendor:three` refreshes them)
server/                     studiov4_routes.py (FastAPI), llm_providers.json, secrets.env (git-ignored, yours)
scripts/                    dev-server.js, lib/llm-proxy.js, mock-servers.js, update-csp.js, vendor-three.js, rig tools
tests/                      node:test suites; tests/server/ for the Python routes
tools/verify/               headless-Chrome end-to-end check
docs/                       ROADMAP.md (next steps), PUPPET_PROTOCOL.md (what a beat may contain)
```

## What changed from the avatar on the way in

* The character is lit from directions on a stage, so the Cornelius mesh, which
  the FBX supplies without normals, gets smooth vertex normals when he is loaded
  (`studio/normals.js`). Nothing else about the mesh changes.
* Electron is gone: the language model and Kokoro are reached through the
  studio's own server (same origin), not through a main process.
* Desktop mode, telemetry and the mood network stay in the avatar.

## Known limits

* MP4 export needs FFmpeg behind the export routes: v3's server has its own; the dev server uses the one on your PATH.
* The live test bench and the director panel still run on the wall clock; only the bake is offline and scrubbable.
* `act` (walk, sit, push...) is still the desktop protocol and is ignored on
  the stage, with a warning. Stage acts come with locomotion (phase 6).
* The live puppet's idle motion still uses `Math.random`; the bake uses a seeded source (`seededRandom`), so bakes repeat.
* The zombies load and perform but block the page for a few seconds while
  their 17–18 MB files are parsed, as in the avatar.
