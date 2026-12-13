# Working on Studio v4

How to change this project without breaking it. Short on purpose: v4 is meant
to stay lean. What to build next, step by step, is in [docs/ROADMAP.md](docs/ROADMAP.md).

## Where things are

* `studio/` is v4's own code. `core/` and `renderer/` came from cornelius-avatar
  unchanged; keep them close to it, and say in the changelog entry when you
  change one, so the avatar can take the fix too.
* `server/studiov4_routes.py` (FastAPI, on the box) and `scripts/dev-server.js`
  with `scripts/lib/llm-proxy.js` (Node, for development) are twins. Change both;
  `tests/portability.test.js` and `tests/server/` catch drift.
* The page loads only `vendor/three` (three.js 0.180.0; `npm run vendor:three`
  refreshes it). The CSP in `index.html` allows only the import map, by hash:
  run `npm run csp` after editing the import map.
* Keys live only in the server's environment or `server/secrets.env`
  (git-ignored, never served). Never in the page, `config.json`,
  `llm_providers.json`, tests, docs or commit messages.

## Working offline

Everything below needs no network, no keys and no speech server:

```
npm run dev:mock          # http://127.0.0.1:8004/studiov4/ with a mock model and mock Kokoro
```

Open the **Debug** menu (top right, or the ` key). Every feature has a button
there: demo scenes, gestures, expressions, camera views, overlays (skeleton,
collision capsules, state readout), speech and model checks, downloads of the
event log and a screenshot. From the console, `studio.actions.list()` and
`studio.actions.run('gesture.wave')`. In the address bar, `?action=camera.face,face.happy`
runs actions on load, which makes reproducible screenshots easy.

**Every new feature gets a debug action** (`studio/debug-actions.js`) so it can
be tried in one click, and the end-to-end check runs it automatically.

## Definition of done

1. A test for every fix, in the suite it belongs to.
2. `npm test` passes (Node). If anything under `server/` changed, also
   `npm run test:server` (Python; needs `fastapi` and `httpx`).
3. Anything visible in the page: `npm run e2e -- --chrome <path to Chrome>`
   passes, and you have looked at the screenshots in `tools/verify/out/`.
   That run draws with a software renderer, so its frame rates mean nothing.
4. A line at the top of `CHANGELOG.md`: `## [YYYY-MM-DD] type(scope): summary`,
   with a few bullets on what changed and why.
5. The step's box ticked in `docs/ROADMAP.md`, with anything you learned that
   the next step needs written under it.

If a test fails for a reason unrelated to your change, stop and report it; do
not weaken the test to make it pass.

## Running against the box

On linuxbox the page is `http://linuxbox.local:8000/studiov4/` (install:
[server/README.md](server/README.md)). Frontend changes need a hard refresh;
`server/*.py` changes need `sudo systemctl restart cornelius-studio.service`.
`node scripts/dev-server.js --tts http://linuxbox.local:8000` uses the box's
speech from a local page. `npm run e2e -- --url http://linuxbox.local:8000/studiov4/`
checks the page the box serves.
