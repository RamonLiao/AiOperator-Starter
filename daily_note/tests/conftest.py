"""測試設定：把封包根目錄加進 sys.path，並提供記憶體版 KV 與固定回傳的 summarize 替身。"""
import sys
import warnings
from pathlib import Path

import pytest
from fastapi import FastAPI

# 新版 starlette 的 TestClient 對 httpx 發出棄用提示；範例沿用 httpx，只濾掉這一則
warnings.filterwarnings("ignore", message=r"Using .httpx. with .starlette\.testclient.")
from fastapi.testclient import TestClient  # noqa: E402

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from backend import router as router_mod  # noqa: E402
from backend.kv import KVError  # noqa: E402


class FakeKV:
    """記憶體替身：同一個測試內共用一份資料，可指定 put／keys 要丟的錯誤碼。"""

    store: dict = {}
    fail_put_code: str | None = None
    fail_keys_code: str | None = None

    def __init__(self, request=None):
        self.request = request

    async def get(self, key):
        return FakeKV.store.get(key)

    async def put(self, key, value):
        if FakeKV.fail_put_code:
            raise KVError(FakeKV.fail_put_code)
        FakeKV.store[key] = value

    async def delete(self, key):
        FakeKV.store.pop(key, None)

    async def keys(self, prefix=""):
        if FakeKV.fail_keys_code:
            raise KVError(FakeKV.fail_keys_code)
        return sorted(k for k in FakeKV.store if k.startswith(prefix))


class FakeLLM:
    def __init__(self):
        self.calls: list[str] = []
        self.error: Exception | None = None

    async def __call__(self, request, text):
        self.calls.append(text)
        if self.error:
            raise self.error
        return "固定摘要"


@pytest.fixture
def fake_kv(monkeypatch):
    FakeKV.store = {}
    FakeKV.fail_put_code = None
    FakeKV.fail_keys_code = None
    monkeypatch.setattr(router_mod, "KV", FakeKV)
    return FakeKV


@pytest.fixture
def llm(monkeypatch):
    fake = FakeLLM()
    monkeypatch.setattr(router_mod, "summarize", fake)
    return fake


@pytest.fixture
def client(fake_kv, llm):
    app = FastAPI()
    app.include_router(router_mod.router)
    return TestClient(app)
