"""
server/studiov4_routes.py, mounted the way studiov3/audio_server.py mounts it:
behind a catch-all static mount at "/", next to the app's own speech route.

    python3 -m unittest discover -s tests/server -v

Needs fastapi and httpx (TestClient). No network: the "provider" is a local
stub that streams SSE and records what it was sent.
"""
import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

HERE = os.path.dirname(os.path.abspath(__file__))
V4 = os.path.dirname(os.path.dirname(HERE))
sys.path.insert(0, os.path.join(V4, "server"))

from fastapi import FastAPI  # noqa: E402
from fastapi.testclient import TestClient  # noqa: E402
from starlette.staticfiles import StaticFiles  # noqa: E402

import studiov4_routes  # noqa: E402

FRAMES = [b'data: {"choices":[{"delta":{"content":"{\\"say\\": \\"Hi.\\"}"}}]}\n\n', b"data: [DONE]\n\n"]


class Upstream(BaseHTTPRequestHandler):
    received = []

    def log_message(self, *args):
        pass

    def do_POST(self):
        length = int(self.headers.get("Content-Length", 0))
        body = json.loads(self.rfile.read(length) or b"null")
        Upstream.received.append({"path": self.path, "headers": dict(self.headers), "body": body})
        if body.get("messages", [{}])[-1].get("content") == "fail":
            payload = json.dumps({"error": {"message": "model overloaded"}}).encode()
            self.send_response(429)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)
            return
        self.send_response(200)
        self.send_header("Content-Type", "text/event-stream")
        self.end_headers()
        for frame in FRAMES:
            self.wfile.write(frame)
            self.wfile.flush()


class RoutesTest(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        cls.upstream = ThreadingHTTPServer(("127.0.0.1", 0), Upstream)
        threading.Thread(target=cls.upstream.serve_forever, daemon=True).start()
        base = f"http://127.0.0.1:{cls.upstream.server_address[1]}"
        cls.tmp = tempfile.TemporaryDirectory()
        cls.providers = os.path.join(cls.tmp.name, "providers.json")
        with open(cls.providers, "w", encoding="utf-8") as handle:
            json.dump({"default": "keyed", "providers": {
                "keyed": {"label": "Keyed", "baseUrl": base + "/v1", "model": "real-model", "keyEnv": "TEST_STUDIO_KEY",
                          "maxTokens": 100, "extraBody": {"reasoning_effort": "low"}},
                "open": {"label": "Open", "baseUrl": base + "/v1/", "model": "local-model", "toolMode": "inline", "startsInThink": True},
                "nokey": {"label": "No key", "baseUrl": base, "model": "x", "keyEnv": "TEST_STUDIO_MISSING"},
            }}, handle)
        cls.secrets = os.path.join(cls.tmp.name, "secrets.env")
        with open(cls.secrets, "w", encoding="utf-8") as handle:
            handle.write("# keys\nTEST_STUDIO_KEY = 'sk-from-file'\n")
        studiov4_routes.PROVIDERS_FILE = cls.providers
        studiov4_routes.SECRETS_FILE = cls.secrets
        # The v3 app, reduced to what matters here: its speech route and its catch-all static mount.
        site = os.path.join(cls.tmp.name, "site")
        os.makedirs(site)
        with open(os.path.join(site, "index.html"), "w", encoding="utf-8") as handle:
            handle.write("v3 index")
        app = FastAPI()

        @app.post("/api/tts/generate")
        def tts():
            return {"audio_url": "/static/audio/x.wav", "duration": 1.0, "mouthCues": []}

        app.mount("/", StaticFiles(directory=site, html=True), name="site_static")
        studiov4_routes.install_studiov4(app)
        cls.client = TestClient(app)

    @classmethod
    def tearDownClass(cls):
        cls.upstream.shutdown()
        cls.tmp.cleanup()

    def setUp(self):
        Upstream.received.clear()
        os.environ.pop("TEST_STUDIO_KEY", None)

    def test_the_page_is_served_in_front_of_the_v3_catch_all(self):
        page = self.client.get("/studiov4/")
        self.assertEqual(page.status_code, 200)
        self.assertIn("Cornelius Studio v4", page.text)
        self.assertEqual(self.client.get("/studiov4/vendor/three/build/three.module.js").status_code, 200)
        self.assertEqual(self.client.get("/studiov4", follow_redirects=False).headers["location"], "/studiov4/")
        self.assertEqual(self.client.get("/").text, "v3 index", "v3 keeps its own page")
        self.assertEqual(self.client.post("/api/tts/generate").json()["audio_url"], "/static/audio/x.wav")

    def test_keys_and_server_code_are_never_served(self):
        for path in ["server/secrets.env", "server/llm_providers.json", "server/studiov4_routes.py", ".gitignore", "node_modules/three/package.json"]:
            self.assertEqual(self.client.get(f"/studiov4/{path}").status_code, 404, path)

    def test_providers_list_without_keys(self):
        listing = self.client.get("/api/llm/providers").json()
        self.assertEqual(listing["default"], "keyed")
        by_id = {provider["id"]: provider for provider in listing["providers"]}
        self.assertTrue(by_id["keyed"]["available"], "the key comes from secrets.env")
        self.assertTrue(by_id["open"]["available"] and by_id["open"]["startsInThink"])
        self.assertFalse(by_id["nokey"]["available"])
        text = json.dumps(listing)
        for secret in ["sk-from-file", "keyEnv", "TEST_STUDIO_KEY", "baseUrl", "extraBody"]:
            self.assertNotIn(secret, text)

    def test_a_turn_is_streamed_through_with_the_servers_model_key_and_limits(self):
        body = {"model": "whatever-the-page-says", "messages": [{"role": "user", "content": "hi"}], "stream": True, "max_tokens": 5000, "temperature": 0.6}
        with self.client.stream("POST", "/api/llm/keyed/v1/chat/completions", json=body) as answer:
            self.assertEqual(answer.status_code, 200)
            self.assertTrue(answer.headers["content-type"].startswith("text/event-stream"))
            streamed = b"".join(answer.iter_bytes())
        self.assertEqual(streamed, b"".join(FRAMES))
        sent = Upstream.received[-1]
        self.assertEqual(sent["path"], "/v1/chat/completions")
        self.assertEqual(sent["headers"]["Authorization"], "Bearer sk-from-file")
        self.assertEqual(sent["body"]["model"], "real-model", "the page cannot pick the model")
        self.assertEqual(sent["body"]["max_tokens"], 100, "capped at the provider's maxTokens")
        self.assertEqual(sent["body"]["reasoning_effort"], "low")
        self.assertEqual(sent["body"]["messages"], body["messages"])

    def test_the_environment_wins_over_the_secrets_file(self):
        os.environ["TEST_STUDIO_KEY"] = "sk-from-env"
        self.client.post("/api/llm/keyed/v1/chat/completions", json={"messages": [{"role": "user", "content": "hi"}]})
        self.assertEqual(Upstream.received[-1]["headers"]["Authorization"], "Bearer sk-from-env")

    def test_a_provider_without_a_key_needs_no_authorization(self):
        self.client.post("/api/llm/open/v1/chat/completions", json={"messages": [{"role": "user", "content": "hi"}]})
        sent = Upstream.received[-1]
        self.assertNotIn("Authorization", sent["headers"])
        self.assertEqual(sent["path"], "/v1/chat/completions", "a trailing slash on baseUrl is tolerated")
        self.assertEqual(sent["body"]["max_tokens"], 1024, "default cap")

    def test_refusals_are_json_with_an_error_the_page_can_show(self):
        cases = [
            ("/api/llm/nokey/v1/chat/completions", {"messages": []}, 503, "TEST_STUDIO_MISSING"),
            ("/api/llm/unknown/v1/chat/completions", {"messages": []}, 404, "Unknown"),
            ("/api/llm/keyed/v1/chat/completions", {"prompt": "no messages"}, 400, "messages"),
            ("/api/llm/keyed/v1/chat/completions", {"messages": [{"role": "user", "content": "fail"}]}, 429, "overloaded"),
        ]
        for url, body, status, words in cases:
            answer = self.client.post(url, json=body)
            self.assertEqual(answer.status_code, status, url)
            self.assertIn(words, answer.text, url)
        self.assertEqual(self.client.post("/api/llm/keyed/v1/chat/completions", content=b"not json").status_code, 400)
        self.assertEqual(self.client.post("/api/llm/keyed/v1/chat/completions", content=b"x" * (600 * 1024)).status_code, 413)

    def test_an_unreachable_provider_is_a_502(self):
        with open(self.providers, "r", encoding="utf-8") as handle:
            config = json.load(handle)
        config["providers"]["gone"] = {"label": "Gone", "baseUrl": "http://127.0.0.1:9", "model": "x"}
        with open(self.providers, "w", encoding="utf-8") as handle:
            json.dump(config, handle)
        answer = self.client.post("/api/llm/gone/v1/chat/completions", json={"messages": []})
        self.assertEqual(answer.status_code, 502)
        self.assertIn("could not be reached", answer.json()["error"])

    def test_node_and_python_agree_on_the_shipped_providers(self):
        shipped = studiov4_routes.load_providers(os.path.join(V4, "server", "llm_providers.json"))
        listing = studiov4_routes.public_providers(shipped, {})
        self.assertEqual(listing["default"], "deepseek")
        self.assertEqual([provider["id"] for provider in listing["providers"]], ["deepseek", "gemini", "local"])
        self.assertEqual(listing["providers"][0]["model"], "deepseek-flash")


if __name__ == "__main__":
    unittest.main()
