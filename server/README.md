# Serving v4 from the box

v4 rides on the FastAPI app that already runs on linuxbox
(`cornelius-studio.service`, studiov3's `audio_server.py`, port 8000). It adds
the page at `/studiov4/` and the language-model proxy at `/api/llm/*`, and
uses the app's own `/api/tts/generate` for speech. Standard library only;
nothing to `pip install`.

## 1. Put the folder next to v3

```
/home/user/dsh/studiov3     (as now)
/home/user/dsh/studiov4     (this repo, with assets/ and vendor/; no npm install needed on the box)
```

From the workstation, copy it the way you push v3, or `scp -r studiov4 user@linuxbox.local:/home/user/dsh/`.

## 2. Hook it into audio_server.py

Add these lines to `studiov3/audio_server.py` anywhere after
`app = FastAPI(...)` (keep a backup copy of the file first):

```python
# Studio v4 (../studiov4): page at /studiov4/, language-model proxy at /api/llm/*
try:
    sys.path.insert(0, os.path.join(os.path.dirname(BASE_DIR), "studiov4", "server"))
    from studiov4_routes import install_studiov4
    install_studiov4(app)
except ImportError as error:
    logger.warning("Studio v4 not installed: %s", error)
```

`sys`, `os`, `BASE_DIR` and `logger` come from `server.config`, which
`audio_server.py` already star-imports. `install_studiov4()` puts its routes in
front of the app's own, so the catch-all static mount at `/` cannot shadow
them, and v3 keeps working exactly as before. If the v4 folder is missing, v3
starts anyway and logs a warning.

Then:

```
sudo systemctl restart cornelius-studio.service && systemctl is-active cornelius-studio.service
curl -s http://127.0.0.1:8000/api/llm/providers
```

and open `http://linuxbox.local:8000/studiov4/`.

## 3. Keys

Either environment variables for the service (a `systemctl edit
cornelius-studio.service` drop-in with `Environment=DEEPSEEK_API_KEY=...`), or
a file next to this README:

```
# /home/user/dsh/studiov4/server/secrets.env   (git-ignored, never served)
DEEPSEEK_API_KEY=sk-...
GEMINI_API_KEY=...
```

The environment wins over the file. Both are read on every request, so a new
key works without a restart. The page shows which providers have a key; it
never sees the key itself or the variable's name.

The `local` provider (llama.cpp on 127.0.0.1:8080) needs no key, and works
only while that server runs.

## What the routes do

| route | |
| --- | --- |
| `GET /studiov4/` | the page and its files. `server/`, dot files, `node_modules/` and `tools/verify/out/` are never served. |
| `GET /api/llm/providers` | `{ default, providers: [{ id, label, model, toolMode, startsInThink, maxTokens, temperature, available }] }` |
| `POST /api/llm/<id>/v1/chat/completions` | OpenAI-style chat completion. The server replaces `model`, caps `max_tokens` at the provider's `maxTokens`, merges its `extraBody`, adds `Authorization`, and streams the answer through. Refusals are JSON `{ "error": "..." }`: 400 not a chat request, 404 unknown provider, 413 over 512 KB, 502 provider unreachable, 503 no key; the provider's own errors pass through with their status. |

`scripts/dev-server.js` serves the same routes for development, and
`tests/server/test_studiov4_routes.py` checks this file inside a v3-shaped app
(`npm run test:server`, needs `fastapi` and `httpx`).
