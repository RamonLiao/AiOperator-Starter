"""測試設定：把封包根目錄加進 sys.path，並提供「假的 Google」——用 httpx.MockTransport 攔下所有對外請求，不打真的 Google。"""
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

from backend import drive as drive_mod  # noqa: E402
from backend import router as router_mod  # noqa: E402

TOKEN = "ya29.fake-token-for-tests"
H = {
    "X-Aip-Mid": "1001",
    "X-Aip-Staffid": "7",
    "X-Aip-Request-Id": "r1",
    "X-Aip-Conn-google": TOKEN,
}

REAL_ASYNC_CLIENT = httpx.AsyncClient  # 在 google fixture 換掉它之前先留一份

FOLDER = {
    "id": "fid-1",
    "name": "專案甲",
    "webViewLink": "https://drive.google.com/drive/folders/fid-1",
    "createdTime": "2026-12-06T01:02:03.000Z",
}


class FakeGoogle:
    """記下每個送往 Google 的請求；handler 可換成任何回應或丟例外。"""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.handler = lambda request: httpx.Response(200, json={"files": []})

    def __call__(self, request: httpx.Request):
        self.requests.append(request)
        return self.handler(request)


@pytest.fixture
def google(monkeypatch):
    fake = FakeGoogle()
    monkeypatch.setattr(
        drive_mod.httpx,
        "AsyncClient",
        lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(fake), **kw),
    )
    return fake


@pytest.fixture
def client(google):
    app = FastAPI()
    app.include_router(router_mod.router)
    return TestClient(app)
