"""
Studio v4 routes for the existing FastAPI app (studiov3/audio_server.py).

    GET  /studiov4/                                 the v4 page and its files (this folder's parent)
    GET  /api/llm/providers                         the language models the page may ask (no keys)
    POST /api/llm/<id>/v1/chat/completions          the provider's streamed answer, passed through

Speech stays where it is: the page calls the app's own /api/tts/generate and
plays the /static/audio/... file it returns.

The page never holds a key and never picks the model. Providers are listed in
llm_providers.json (next to this file); each names the environment variable
that holds its key. A key may also be a KEY=VALUE line in secrets.env (next to
this file, git-ignored). The environment wins over the file. Both files are
re-read on every request, so a new key needs no restart.

Hook, in studiov3/audio_server.py, anywhere after `app = FastAPI(...)`:

    # Studio v4 (../studiov4): page at /studiov4/, language-model proxy at /api/llm/*
    try:
        sys.path.insert(0, os.path.join(os.path.dirname(BASE_DIR), "studiov4", "server"))
        from studiov4_routes import install_studiov4
        install_studiov4(app)
    except ImportError as error:
        logger.warning("Studio v4 not installed: %s", error)

install_studiov4() puts its routes in front of the app's own, so the catch-all
static mount at "/" that audio_server.py adds last cannot shadow them.

The Node dev server (scripts/dev-server.js, scripts/lib/llm-proxy.js) behaves
the same way; tests/server/test_studiov4_routes.py holds this file to it.
Standard library only, besides FastAPI/Starlette, which the app already uses.
"""
from __future__ import annotations

import json
import os
import re
import urllib.error
import urllib.request
from typing import Dict, Iterator, Optional

from fastapi import APIRouter, FastAPI, Request
from fastapi.responses import JSONResponse, Response, StreamingResponse
from starlette.concurrency import run_in_threadpool
from starlette.routing import Mount
from starlette.staticfiles import StaticFiles

SERVER_DIR = os.path.dirname(os.path.abspath(__file__))
V4_ROOT = os.path.dirname(SERVER_DIR)
PROVIDERS_FILE = os.environ.get("STUDIOV4_LLM_PROVIDERS", os.path.join(SERVER_DIR, "llm_providers.json"))
SECRETS_FILE = os.environ.get("STUDIOV4_SECRETS", os.path.join(SERVER_DIR, "secrets.env"))
MOUNT = "/studiov4"
MAX_BODY_BYTES = 512 * 1024
UPSTREAM_TIMEOUT_S = 180
PROVIDER_ID = re.compile(r"^[a-z0-9_-]+$")
# Never served from the v4 folder: keys and server code, dependencies, dot files, test output.
HIDDEN = re.compile(r"(^|/)(\.[^/]|server(/|$)|node_modules(/|$)|tools/verify/out(/|$))")


def load_providers(path: str = None) -> dict:
    with open(path or PROVIDERS_FILE, "r", encoding="utf-8") as handle:
        config = json.load(handle)
    if not isinstance(config.get("providers"), dict):
        raise ValueError(f"{path or PROVIDERS_FILE}: no \"providers\"")
    return config


def read_secrets(path: str = None) -> Dict[str, str]:
    """KEY=VALUE lines (# comments, optional quotes). A missing file is an empty set."""
    values: Dict[str, str] = {}
    try:
        with open(path or SECRETS_FILE, "r", encoding="utf-8") as handle:
            lines = handle.read().splitlines()
    except OSError:
        return values
    for line in lines:
        if line.lstrip().startswith("#"):
            continue
        match = re.match(r"^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$", line)
        if match:
            value = match.group(2)
            if len(value) >= 2 and value[0] == value[-1] and value[0] in "'\"":
                value = value[1:-1]
            values[match.group(1)] = value
    return values


def environment() -> Dict[str, str]:
    return {**read_secrets(), **os.environ}


def key_for(provider: dict, env: Dict[str, str]) -> str:
    name = provider.get("keyEnv")
    return str(env.get(name, "")).strip() if name else ""


def public_providers(config: dict, env: Dict[str, str]) -> dict:
    """What the page may know about the providers: never a key or a key's name."""
    providers = []
    for provider_id, provider in config["providers"].items():
        providers.append({
            "id": provider_id,
            "label": provider.get("label") or provider_id,
            "model": provider.get("model"),
            "toolMode": provider.get("toolMode") or "inline",
            "startsInThink": bool(provider.get("startsInThink")),
            "maxTokens": provider.get("maxTokens") or 1024,
            "temperature": provider.get("temperature", 0.6),
            "available": not provider.get("keyEnv") or bool(key_for(provider, env)),
        })
    default = config.get("default")
    if default not in config["providers"]:
        default = providers[0]["id"] if providers else None
    return {"default": default, "providers": providers}


def upstream_request(provider: dict, client_body, env: Dict[str, str]) -> dict:
    """The request to send upstream: {url, headers, body} or {status, error}."""
    if not isinstance(client_body, dict) or not isinstance(client_body.get("messages"), list):
        return {"status": 400, "error": "Expected a chat completion request with \"messages\"."}
    key = key_for(provider, env)
    if provider.get("keyEnv") and not key:
        label = provider.get("label") or "This provider"
        return {"status": 503, "error": f"{label} has no API key on the server ({provider['keyEnv']})."}
    cap = int(provider.get("maxTokens") or 1024)
    try:
        asked = float(client_body.get("max_tokens"))
    except (TypeError, ValueError):
        asked = 0
    body = {**client_body, **(provider.get("extraBody") or {})}
    body["model"] = provider.get("model")
    body["max_tokens"] = int(min(asked, cap)) if asked > 0 else cap
    headers = {"Content-Type": "application/json", "Accept": "text/event-stream"}
    if key:
        headers["Authorization"] = f"Bearer {key}"
    return {"url": str(provider.get("baseUrl", "")).rstrip("/") + "/chat/completions", "headers": headers, "body": body}


def _error(status: int, message: str) -> JSONResponse:
    return JSONResponse({"error": message}, status_code=status, headers={"Cache-Control": "no-store"})


def _open_upstream(upstream: dict):
    data = json.dumps(upstream["body"]).encode("utf-8")
    request = urllib.request.Request(upstream["url"], data=data, headers=upstream["headers"], method="POST")
    return urllib.request.urlopen(request, timeout=UPSTREAM_TIMEOUT_S)


def _relay(answer) -> Iterator[bytes]:
    try:
        while True:
            chunk = answer.read1(16384) if hasattr(answer, "read1") else answer.read(16384)
            if not chunk:
                break
            yield chunk
    except Exception:
        pass  # the provider cut the stream, or the page went away
    finally:
        answer.close()


router = APIRouter()


@router.get("/api/llm/providers")
def get_llm_providers():
    try:
        config = load_providers()
    except (OSError, ValueError) as error:
        return _error(500, f"llm_providers.json: {error}")
    return JSONResponse(public_providers(config, environment()), headers={"Cache-Control": "no-store"})


@router.post("/api/llm/{provider_id}/v1/chat/completions")
async def post_llm_chat(provider_id: str, request: Request):
    if not PROVIDER_ID.match(provider_id):
        return _error(404, f"Unknown language model provider \"{provider_id}\".")
    try:
        config = load_providers()
    except (OSError, ValueError) as error:
        return _error(500, f"llm_providers.json: {error}")
    provider = config["providers"].get(provider_id)
    if not provider:
        return _error(404, f"Unknown language model provider \"{provider_id}\".")
    raw = await request.body()
    if len(raw) > MAX_BODY_BYTES:
        return _error(413, "The prompt is too large.")
    try:
        client_body = json.loads(raw.decode("utf-8") or "null")
    except (ValueError, UnicodeDecodeError):
        return _error(400, "The request is not JSON.")
    upstream = upstream_request(provider, client_body, environment())
    if "error" in upstream:
        return _error(upstream["status"], upstream["error"])
    try:
        answer = await run_in_threadpool(_open_upstream, upstream)
    except urllib.error.HTTPError as error:
        detail = error.read() or b""
        error.close()
        return Response(detail, status_code=error.code, media_type=error.headers.get("Content-Type", "application/json"))
    except (urllib.error.URLError, OSError) as error:
        reason = getattr(error, "reason", error)
        return _error(502, f"{provider.get('label') or provider_id} could not be reached: {reason}")
    return StreamingResponse(
        _relay(answer),
        status_code=answer.status,
        media_type=answer.headers.get("Content-Type", "text/event-stream"),
        headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
    )


class _V4Files(StaticFiles):
    """The v4 folder, without what must not leave the server."""

    async def get_response(self, path: str, scope):
        if HIDDEN.search(path.replace(os.sep, "/")):
            return Response("Not found", status_code=404)
        response = await super().get_response(path, scope)
        response.headers["Cache-Control"] = "no-cache"
        return response


def install_studiov4(app: FastAPI, root: Optional[str] = None) -> None:
    """Add the v4 page and the /api/llm routes in front of the app's own routes."""
    root = root or V4_ROOT
    before = len(app.router.routes)
    app.include_router(router)

    @app.get(MOUNT, include_in_schema=False)
    def _studiov4_slash():
        return Response(status_code=307, headers={"Location": f"{MOUNT}/"})

    app.router.routes.append(Mount(MOUNT, app=_V4Files(directory=root, html=True), name="studiov4"))
    added = app.router.routes[before:]
    del app.router.routes[before:]
    app.router.routes[0:0] = added
