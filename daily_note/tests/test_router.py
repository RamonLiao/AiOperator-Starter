import asyncio

import httpx
from starlette.requests import Request

from backend import kv as kv_mod
from backend import router as router_mod
from backend.kv import KV, KVError

H = {
    "X-Aip-Mid": "1001",
    "X-Aip-Staffid": "7",
    "X-Aip-Request-Id": "r1",
    "X-Aip-Callback-Token": "tok-1",
}


def _save(client, day="2026-12-06", text="今天完成報價單"):
    return client.put("/note", json={"day": day, "text": text}, headers=H)


def test_save_then_list(client):
    # 為什麼重要：存下去的日期要能被列出來，前端靠它知道哪天有記事
    assert _save(client).json() == {"ok": True}
    r = client.get("/notes", headers=H)
    assert r.status_code == 200
    assert r.json() == {"days": ["2026-12-06"]}


def test_save_bad_day(client):
    r = _save(client, day="12/06")
    assert r.status_code == 400
    assert any("一" <= ch <= "鿿" for ch in r.json()["detail"])


def test_save_too_large(client, fake_kv):
    fake_kv.fail_put_code = "value_too_large"
    r = _save(client)
    assert r.status_code == 413
    assert "太長" in r.json()["detail"]


def test_list_kv_error(client, fake_kv):
    # 為什麼重要：token 過期時要回對應的 4xx 與中文原因，不能讓前端看到 500 或英文錯誤碼
    fake_kv.fail_keys_code = "invalid_token"
    r = client.get("/notes", headers=H)
    assert 400 <= r.status_code < 500
    assert any("一" <= ch <= "鿿" for ch in r.json()["detail"])
    assert "invalid_token" not in r.text


def test_summary_ok(client):
    _save(client)
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 200
    assert r.json() == {"summary": "固定摘要"}


def test_summary_missing_note(client, llm):
    # 為什麼重要：沒有內容就不該呼叫 LLM（會產生費用，也不該回成功而被扣點）
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 404
    assert any("一" <= ch <= "鿿" for ch in r.json()["detail"])
    assert llm.calls == []


def test_summary_llm_fail(client, llm):
    # 為什麼重要：非 2xx 不扣點；且例外文字（可能含金鑰或內部網址）不能外洩
    _save(client)
    llm.error = RuntimeError("secret-internal-detail")
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 502
    assert "secret-internal-detail" not in r.text


def _request(token="tok-1"):
    headers = [(b"x-aip-callback-token", token.encode())] if token else []
    return Request({"type": "http", "headers": headers})


def _patch_transport(monkeypatch, handler):
    real = httpx.AsyncClient
    monkeypatch.setattr(
        kv_mod.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(handler), **kw),
    )


def test_kv_uses_request_token(monkeypatch):
    # 為什麼重要：資料範圍只看這次請求的 token，不能用容器自己的身分
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://callback.test/cb")
    seen = []

    def handler(request):
        seen.append(request)
        return httpx.Response(204)

    _patch_transport(monkeypatch, handler)
    asyncio.run(KV(_request()).put("note:2026-12-06", "內容"))
    assert seen[0].headers["X-Aip-Callback-Token"] == "tok-1"
    assert str(seen[0].url).startswith("http://callback.test/cb/kv/")


def test_kv_get_404_is_none(monkeypatch):
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://callback.test/cb")
    _patch_transport(monkeypatch, lambda r: httpx.Response(404, json={"error": "not_found"}))
    assert asyncio.run(KV(_request()).get("note:2026-12-06")) is None


def test_get_note_returns_saved_text(client):
    # 為什麼重要：前端開頁要把今天已存的內容讀回文字框
    _save(client, text="早上完成報價單")
    r = client.get("/note", params={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 200
    assert r.json() == {"text": "早上完成報價單"}


def test_get_note_missing_is_empty_text(client):
    r = client.get("/note", params={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 200
    assert r.json() == {"text": ""}


def test_get_note_bad_day(client):
    assert client.get("/note", headers=H).status_code == 400
    assert client.get("/note", params={"day": "12/06"}, headers=H).status_code == 400


def test_summary_without_api_key_logs_variable_name(client, monkeypatch, caplog):
    # 為什麼重要：畫面只說「暫時無法使用」，維運得在 log 看到缺哪個變數；值不能出現在 log
    from backend import summary as summary_mod

    monkeypatch.setattr(router_mod, "summarize", summary_mod.summarize)
    monkeypatch.delenv("OPENAI_API_KEY", raising=False)
    _save(client)
    with caplog.at_level("ERROR", logger="daily_note"):
        r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 502
    assert "摘要服務暫時無法使用，這次不會扣點。請稍後再試。" in r.json()["detail"]
    assert "OPENAI_API_KEY" in caplog.text
    assert "OPENAI_API_KEY" not in r.text
