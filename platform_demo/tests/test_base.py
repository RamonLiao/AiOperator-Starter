"""base.py 的共用檢查：只依賴 base，不依賴任何能力（挑選任何組合後都能跑）。"""
import asyncio
import logging

import httpx
import pytest
from conftest import Endless, endless_reply
from fastapi import FastAPI, HTTPException
from fastapi.testclient import TestClient

from backend import base
from backend.base import ResponseTooLarge, callback, clean_text, json_body, read_limited

SECRET = "tok-SECRET-123"


@pytest.mark.parametrize("ch", ["​", " ", " ", "\x00", "\ud800"])
def test_clean_text_rejects_hidden_characters(ch):
    # 為什麼重要：零寬、行分隔、控制字元可用來偽裝內容或注入信件標頭、log
    with pytest.raises(HTTPException) as e:
        clean_text("ab" + ch + "cd", "主旨", 50)
    assert e.value.status_code == 400
    assert "主旨" in e.value.detail


@pytest.mark.parametrize("ch", ["​", " ", " ", "\x00", "\ud800"])
def test_clean_text_multiline_still_rejects_hidden_characters(ch):
    with pytest.raises(HTTPException):
        clean_text("ab" + ch + "cd", "內文", 50, multiline=True)


def test_clean_text_multiline_allows_newline_and_tab_only_when_asked():
    assert clean_text("a\nb\tc", "內文", 50, multiline=True) == "a\nb\tc"
    for bad in ("a\nb", "a\tb", "a\rb"):
        with pytest.raises(HTTPException):
            clean_text(bad, "主旨", 50)


def test_clean_text_length_limit_is_inclusive():
    assert clean_text("字" * 10, "名稱", 10) == "字" * 10
    with pytest.raises(HTTPException) as e:
        clean_text("字" * 11, "名稱", 10)
    assert e.value.status_code == 400


@pytest.mark.parametrize("value", [None, 123, ["a"], {"a": 1}, b"abc"])
def test_clean_text_rejects_non_string(value):
    with pytest.raises(HTTPException) as e:
        clean_text(value, "名稱", 10)
    assert e.value.status_code == 400


def test_clean_text_strips_and_returns_empty_for_blank():
    # 空白字串不在這裡拒絕（可選欄位），回空字串由呼叫端決定
    assert clean_text("   ", "名稱", 10) == ""
    assert clean_text("  hi  ", "名稱", 10) == "hi"


def _body_app(fields):
    app = FastAPI()

    @app.post("/b")
    async def b(request: base.Request):
        return await json_body(request, fields)

    return TestClient(app)


def test_json_body_accepts_object_with_allowed_fields():
    assert _body_app({"a", "b"}).post("/b", json={"a": 1}).json() == {"a": 1}


@pytest.mark.parametrize("payload", [[1, 2], "text", 5, None])
def test_json_body_rejects_non_object(payload):
    assert _body_app({"a"}).post("/b", json=payload).status_code == 400


def test_json_body_rejects_non_json_and_empty():
    c = _body_app({"a"})
    assert c.post("/b", content=b"not json", headers={"Content-Type": "application/json"}).status_code == 400
    assert c.post("/b", content=b"").status_code == 400


def test_json_body_rejects_deeply_nested_json_with_400_not_500():
    # 為什麼重要：極深的巢狀 JSON 會讓 json 解析丟 RecursionError，沒接住就是 500
    c = _body_app({"a"})
    deep = b"[" * 100_000 + b"]" * 100_000
    assert c.post("/b", content=deep, headers={"Content-Type": "application/json"}).status_code == 400
    deep_obj = b'{"a":' * 50_000 + b"1" + b"}" * 50_000
    assert c.post("/b", content=deep_obj, headers={"Content-Type": "application/json"}).status_code == 400


def test_json_body_rejects_extra_fields():
    # 為什麼重要：多餘欄位多半是前端與後端對不上，或有人在試探；一律擋下
    assert _body_app({"a"}).post("/b", json={"a": 1, "evil": 2}).status_code == 400


def _req(token=SECRET):
    headers = [(b"x-aip-callback-token", token.encode())] if token else []
    return base.Request({"type": "http", "headers": headers})


def test_callback_returns_base_and_token_header(monkeypatch):
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://platform.test/")
    assert callback(_req()) == ("http://platform.test", {"X-Aip-Callback-Token": SECRET})


def test_callback_missing_url_is_503_and_log_has_no_token(monkeypatch, caplog):
    monkeypatch.delenv("AIP_CALLBACK_URL", raising=False)
    with caplog.at_level(logging.DEBUG, logger="platform_demo"):
        with pytest.raises(HTTPException) as e:
            callback(_req())
    assert e.value.status_code == 503
    assert "AIP_CALLBACK_URL" in caplog.text
    assert SECRET not in caplog.text and SECRET not in e.value.detail


def test_callback_missing_token_is_503_and_log_names_only(monkeypatch, caplog):
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://platform.test-secret-host")
    with caplog.at_level(logging.DEBUG, logger="platform_demo"):
        with pytest.raises(HTTPException) as e:
            callback(_req(token=""))
    assert e.value.status_code == 503
    assert "X-Aip-Callback-Token" in caplog.text
    assert "secret-host" not in caplog.text  # 只印缺少的名稱，不印其他設定的值


def test_importing_base_alone_silences_httpx_request_logs():
    # 為什麼重要：httpx 預設在 INFO 記下完整網址（可能含試算表 id、檔案路徑、KV key）。這個設定在 base.py，
    # 任何能力組合（包含只挑 kv）都載入它；先把 httpx 的 log 層級還原成預設，再把 base.py 另外執行一份
    # （不放進 sys.modules、不 reload），確認「光是匯入它」就會壓下去；原模組與其他測試檔 import 的類別都不受影響
    import importlib.util
    httpx_log = logging.getLogger("httpx")
    root_log = logging.getLogger()
    saved, saved_root = httpx_log.level, root_log.level
    try:
        root_log.setLevel(logging.DEBUG)
        httpx_log.setLevel(logging.NOTSET)
        assert httpx_log.getEffectiveLevel() < logging.WARNING  # 守衛：還原後確實是「會記 INFO」的狀態，不是空轉
        spec = importlib.util.spec_from_file_location("backend._base_probe", base.__file__)
        probe = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(probe)
        assert probe is not base
        assert httpx_log.getEffectiveLevel() >= logging.WARNING
    finally:
        httpx_log.setLevel(saved)
        root_log.setLevel(saved_root)


# ---- read_limited：回應大小上限 ----

def _read(handler, limit, **kw):
    async def go():
        async with httpx.AsyncClient(transport=httpx.MockTransport(handler)) as c:
            return await read_limited(c, "GET", "https://example.test/x", limit=limit, **kw)
    return asyncio.run(go())


def test_read_limited_aborts_an_endless_upstream_early():
    # 為什麼重要：回應若先整份讀進記憶體再檢查，一份超大的上游內容就能撐爆只有 256MB 的容器；一定要邊讀邊數、超過就中止
    stream = Endless()
    with pytest.raises(ResponseTooLarge):
        _read(lambda r: endless_reply(stream), 1_000_000)
    assert stream.sent <= 1_000_000 // stream.chunk + 2  # 超過上限的那一塊讀到就停，不再多讀
    assert stream.closed


def test_read_limited_rejects_by_declared_length_without_reading_body():
    stream = Endless()
    with pytest.raises(ResponseTooLarge):
        _read(lambda r: httpx.Response(200, headers={"Content-Length": "5000000"}, stream=stream), 1_000_000)
    assert stream.sent == 0


def test_read_limited_returns_a_normal_response_at_the_limit():
    body = b'{"a": "' + b"y" * 93 + b'"}'
    r = _read(lambda r: httpx.Response(200, content=body, headers={"Content-Type": "application/json"}), len(body))
    assert r.status_code == 200 and r.json() == {"a": "y" * 93}


def test_read_limited_counts_decompressed_bytes():
    import gzip
    big = gzip.compress(b"0" * 3_000_000)  # 壓縮後很小，解開 3MB：上限要看解壓後的大小
    assert len(big) < 100_000
    with pytest.raises(ResponseTooLarge):
        _read(lambda r: httpx.Response(200, content=big, headers={"Content-Encoding": "gzip"}), 1_000_000)


def test_read_limited_passes_through_errors_status():
    r = _read(lambda r: httpx.Response(429, json={"e": 1}), 1000)
    assert r.status_code == 429 and r.json() == {"e": 1}
