"""測試設定：假的平台（llm 與 KV 回呼），不打真的網路、不花點數。"""
import json
import sys
import warnings
from pathlib import Path

import httpx
import pytest
from fastapi import FastAPI

# 新版 starlette 的 TestClient 對 httpx 發出棄用提示；範例沿用 httpx，只濾掉這一則
warnings.filterwarnings("ignore", message=r"Using .httpx. with .starlette\.testclient.")
from fastapi.testclient import TestClient  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend.router import router  # noqa: E402

H = {"X-Aip-Mid": "1001", "X-Aip-Staffid": "7", "X-Aip-Request-Id": "r1", "X-Aip-Callback-Token": "tok-1"}


def call(name: str, arguments="{}", call_id="call_1") -> dict:
    return {"type": "function_call", "id": "fc_" + call_id, "call_id": call_id, "name": name,
            "arguments": arguments if isinstance(arguments, str) else json.dumps(arguments, ensure_ascii=False)}


def say(text: str) -> dict:
    return {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": text}]}


class Platform:
    def __init__(self):
        self.turns: list = []                  # 每次 llm 呼叫依序拿一個：output 清單，或 (status, error)
        self.llm_bodies: list[dict] = []
        self.kv: dict[str, dict] = {}
        self.put_errors: list = []             # 每次 PUT 依序拿一個：None＝照常；(status, error)＝回這個錯
        self.paths: list[str] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        path = request.url.path
        self.paths.append(path)
        assert request.headers["X-Aip-Callback-Token"] == "tok-1"
        if path == "/v1/capabilities/llm":
            self.llm_bodies.append(json.loads(request.content))
            turn = self.turns.pop(0)
            if isinstance(turn, tuple):
                return httpx.Response(turn[0], json={"error": turn[1]})
            text = "".join(p["text"] for i in turn if i["type"] == "message" for p in i["content"])
            return httpx.Response(200, json={"output_text": text, "output": turn, "status": "completed"})
        if path == "/kv":
            return httpx.Response(200, json={"keys": sorted(self.kv)})
        key = path.removeprefix("/kv/")
        if request.method == "PUT":
            failure = self.put_errors.pop(0) if self.put_errors else None
            if failure:
                return httpx.Response(failure[0], json={"error": failure[1]})
            if key in self.kv:
                return httpx.Response(409, json={"error": "version_conflict"})
            self.kv[key] = json.loads(request.content)
            return httpx.Response(204)
        return httpx.Response(200, json=self.kv[key]) if key in self.kv else httpx.Response(404, json={"error": "not_found"})


@pytest.fixture
def platform(monkeypatch):
    fake = Platform()
    real = httpx.AsyncClient

    class MockedClient(real):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = httpx.MockTransport(fake)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", MockedClient)
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://platform.test")
    return fake


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)
