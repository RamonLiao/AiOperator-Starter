"""測試設定：把封包根目錄加進 sys.path，並提供「假的平台檔案回呼」——用 httpx.MockTransport 攔下所有對平台的請求，不打真的網路。"""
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

from backend import platform_files as pf_mod  # noqa: E402
from backend import router as router_mod  # noqa: E402

CALLBACK = "http://platform.test/cb"
TOKEN = "tok-for-tests"
FILE_ID = "01234567-89ab-7cde-8f01-23456789abcd"
H = {
    "X-Aip-Mid": "1001",
    "X-Aip-Staffid": "7",
    "X-Aip-Request-Id": "r1",
    "X-Aip-Callback-Token": TOKEN,
}

REAL_ASYNC_CLIENT = httpx.AsyncClient  # 在 platform fixture 換掉它之前先留一份


class FakePlatform:
    """記下每個送往平台的請求；handler 可換成任何回應或丟例外。"""

    def __init__(self):
        self.requests: list[httpx.Request] = []
        self.handler = lambda request: httpx.Response(200, json={})

    def __call__(self, request: httpx.Request):
        self.requests.append(request)
        return self.handler(request)


@pytest.fixture
def platform(monkeypatch):
    monkeypatch.setenv("AIP_CALLBACK_URL", CALLBACK)
    fake = FakePlatform()
    monkeypatch.setattr(
        pf_mod.httpx,
        "AsyncClient",
        lambda **kw: REAL_ASYNC_CLIENT(transport=httpx.MockTransport(fake), **kw),
    )
    return fake


@pytest.fixture
def client(platform):
    app = FastAPI()
    app.include_router(router_mod.router)
    return TestClient(app)
