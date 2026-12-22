"""測試設定：不依賴任何特定能力，挑選任何組合後都能跑。"""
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

# 身分標頭：後端只拿來記 log，資料範圍由平台回呼的 token 決定
H = {
    "X-Aip-Mid": "1001",
    "X-Aip-Staffid": "7",
    "X-Aip-Request-Id": "r1",
    "X-Aip-Callback-Token": "tok-1",
}


class Upstream:
    """假的平台／外部服務：設定 handler(httpx.Request) -> httpx.Response，所有請求記在 requests。"""

    def __init__(self):
        self.handler = None
        self.requests: list[httpx.Request] = []

    def __call__(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        if self.handler is None:
            raise AssertionError("測試沒有設定 upstream.handler，卻發出了對外請求：%s %s" % (request.method, request.url))
        return self.handler(request)


@pytest.fixture
def upstream(monkeypatch):
    up = Upstream()
    real = httpx.AsyncClient

    class MockedClient(real):
        def __init__(self, *args, **kwargs):
            kwargs["transport"] = httpx.MockTransport(up)
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", MockedClient)
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://platform.test")
    return up


@pytest.fixture
def client():
    app = FastAPI()
    app.include_router(router)
    return TestClient(app)


@pytest.fixture
def client_timeouts(upstream, monkeypatch):
    """記下每次建立 httpx.AsyncClient 時帶的 timeout，用來確認呼叫端逾時設定。"""
    seen: list = []
    base = httpx.AsyncClient

    class Recording(base):
        def __init__(self, *args, **kwargs):
            seen.append(kwargs.get("timeout"))
            super().__init__(*args, **kwargs)

    monkeypatch.setattr(httpx, "AsyncClient", Recording)
    return seen


class Endless(httpx.AsyncByteStream):
    """會一直吐資料的假上游：每次吐 chunk 個位元組，沒人叫停就不會結束（safety 次之後丟錯，讓沒擋住的測試快速變紅而不是卡住）。
    sent 是已吐出的次數，closed 是連線有沒有被關閉；用來證明呼叫端是邊讀邊中止，不是讀完才檢查。"""

    def __init__(self, chunk: int = 64 * 1024, safety: int = 5000):
        self.chunk, self.safety = chunk, safety
        self.sent = 0
        self.closed = False

    async def __aiter__(self):
        while True:
            if self.sent >= self.safety:
                raise AssertionError("上游吐了 %d 次還沒被中止：呼叫端沒有邊讀邊檢查大小" % self.sent)
            self.sent += 1
            yield b"x" * self.chunk

    async def aclose(self):
        self.closed = True


def endless_reply(stream: Endless, status: int = 200) -> httpx.Response:
    return httpx.Response(status, headers={"Content-Type": "application/json"}, stream=stream)
