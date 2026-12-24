import asyncio
import json
import re
from pathlib import Path

import httpx
import pytest
from starlette.requests import Request

from backend import kv as kv_mod
from backend import router as router_mod
from backend import summary as summary_mod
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


def _cap_handler(seen, status=200, body=None):
    def handler(request):
        seen.append(request)
        return httpx.Response(status, json=body if body is not None else {"output_text": " - 重點一\n- 重點二 ", "usage": {}})

    return handler


def _real_summarize(monkeypatch):
    monkeypatch.setattr(router_mod, "summarize", summary_mod.summarize)
    monkeypatch.setenv("AIP_CALLBACK_URL", "http://callback.test/cb")


def _patch_cap_transport(monkeypatch, handler):
    real = httpx.AsyncClient
    monkeypatch.setattr(
        summary_mod.httpx,
        "AsyncClient",
        lambda **kw: real(transport=httpx.MockTransport(handler), **kw),
    )


def test_summary_calls_platform_llm_cap(client, monkeypatch):
    # 為什麼重要：不自帶金鑰，一律走平台能力；token 必須是這次請求的（資料與計費都綁它）
    _real_summarize(monkeypatch)
    seen = []
    _patch_cap_transport(monkeypatch, _cap_handler(seen))
    _save(client, text="早上完成報價單")
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 200
    assert r.json() == {"summary": "- 重點一\n- 重點二"}
    req = seen[0]
    assert str(req.url) == "http://callback.test/cb/cap/llm"
    assert req.headers["X-Aip-Callback-Token"] == "tok-1"
    assert "authorization" not in req.headers
    sent = json.loads(req.content)
    assert sent["input"] == "早上完成報價單"
    assert sent["instructions"] == summary_mod.PROMPT
    assert sent["max_output_tokens"] == summary_mod.MAX_OUTPUT_TOKENS


@pytest.mark.parametrize(
    "cap_status,code,expect_status,expect_text",
    [
        (402, "insufficient_points", 402, "不會扣點"),
        (402, "request_limit", 402, "不會扣點"),
        (402, "daily_limit", 402, "不會扣點"),
        (429, "call_limit", 429, "不會扣點"),
        (429, "busy", 429, "不會扣點"),
        (504, "timeout", 504, "可能已扣"),
        (503, "unavailable", 503, "不會扣點"),
        (400, "input_too_long", 400, "不會扣點"),
        (401, "invalid_token", 502, "不會扣點"),
        (410, "request_closed", 502, "不會扣點"),
        (422, "invalid_body", 502, "不會扣點"),
    ],
)
def test_summary_cap_errors_map_to_chinese(client, monkeypatch, cap_status, code, expect_status, expect_text):
    # 為什麼重要：cap 在上游之前擋下的錯誤沒有費用，才能說「不會扣點」；
    # 504 可能是上游已送出後逾時、平台照單次上限估價，不能承諾不扣。英文錯誤碼與例外原文都不能到畫面
    _real_summarize(monkeypatch)
    _patch_cap_transport(monkeypatch, _cap_handler([], cap_status, {"error": code}))
    _save(client)
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == expect_status
    detail = r.json()["detail"]
    assert expect_text in detail
    assert any("一" <= ch <= "鿿" for ch in detail)
    assert code not in r.text


@pytest.mark.parametrize("cap_status,code", [(500, "boom"), (502, "upstream"), (418, "never_heard_of_it")])
def test_summary_unknown_cap_errors_do_not_promise_no_charge(client, monkeypatch, cap_status, code):
    # 為什麼重要：只有確定在上游之前就被擋下的錯誤碼才能說「不會扣點」；
    # 平台回 500、上游失敗或沒見過的錯誤碼，平台能力費可能已發生，預設分支不能承諾不扣
    _real_summarize(monkeypatch)
    _patch_cap_transport(monkeypatch, _cap_handler([], cap_status, {"error": code}))
    _save(client)
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 502
    assert "可能已扣" in r.json()["detail"]
    assert "不會扣點" not in r.json()["detail"]
    assert code not in r.text


def test_summary_client_timeout_does_not_promise_no_charge(client, monkeypatch):
    # 為什麼重要：自己這端等不到回應時，平台可能已替送出的呼叫估價
    _real_summarize(monkeypatch)

    def handler(request):
        raise httpx.ReadTimeout("slow")

    _patch_cap_transport(monkeypatch, handler)
    _save(client)
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 504
    assert "可能已扣" in r.json()["detail"]


def test_summary_client_timeout_is_shorter_than_platform_proxy(client, monkeypatch):
    # 為什麼重要：平台代理對 cap_est_usd 端點最多等 150 秒；自己的逾時要更短，後端才能先回
    # 帶「可能已扣少量點數」的 504，不會被代理的字串型 504 搶先而丟掉這句話
    _real_summarize(monkeypatch)
    seen = {}
    real = httpx.AsyncClient

    def make(**kw):
        seen.update(kw)
        return real(transport=httpx.MockTransport(_cap_handler([])), **kw)

    monkeypatch.setattr(summary_mod.httpx, "AsyncClient", make)
    _save(client)
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 200
    assert seen["timeout"] <= 140


def test_summary_ambiguous_failures_do_not_promise_no_charge(client, monkeypatch):
    # 為什麼重要：請求可能已送出（讀取中斷、通訊協定錯誤）、或平台回 200 但內容讀不出摘要時，
    # 平台能力費可能已發生；畫面說「不會扣點」就是錯誤承諾。只有確定沒送出的連線失敗才可說不扣
    _real_summarize(monkeypatch)
    _save(client)
    cur = {}
    _patch_cap_transport(monkeypatch, lambda request: cur["h"](request))
    cases = []
    for exc in (httpx.ReadError("cut"), httpx.RemoteProtocolError("bad"), httpx.WriteError("w")):
        def raiser(request, exc=exc):
            raise exc

        cases.append((type(exc).__name__, raiser))
    for body in ({"usage": {}}, {"output_text": None}):
        cases.append((str(body), _cap_handler([], 200, body)))
    for name, handler in cases:
        cur["h"] = handler
        r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
        assert "可能已扣" in r.json()["detail"], name
        assert "不會扣點" not in r.json()["detail"], name


@pytest.mark.parametrize("output_text", ["", "   ", " \n\t \n"])
def test_summary_blank_output_is_no_result(client, monkeypatch, output_text):
    # 為什麼重要：平台回 200 但摘要是空的，這支 paid 端點照收項目費；回 200 空摘要＝畫面空白又被收費。
    # 視同 no_result：502，並說「可能已扣少量點數」（不能承諾不扣）
    _real_summarize(monkeypatch)
    _save(client)
    _patch_cap_transport(monkeypatch, _cap_handler([], 200, {"output_text": output_text, "usage": {}}))
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 502
    assert "可能已扣" in r.json()["detail"]
    assert "不會扣點" not in r.json()["detail"]


def test_summary_connect_error_means_not_sent(client, monkeypatch):
    # 連線都沒建立＝請求沒送出，才能說不會扣點
    _real_summarize(monkeypatch)

    def handler(request):
        raise httpx.ConnectError("refused")

    _patch_cap_transport(monkeypatch, handler)
    _save(client)
    r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 503
    assert "不會扣點" in r.json()["detail"]


def test_summary_without_callback_logs_names_not_values(client, monkeypatch, caplog):
    # 為什麼重要：畫面只說「暫時無法使用」，維運得在 log 看到缺什麼；token 值不能出現在 log 或回應
    monkeypatch.setattr(router_mod, "summarize", summary_mod.summarize)
    monkeypatch.delenv("AIP_CALLBACK_URL", raising=False)
    _save(client)
    with caplog.at_level("ERROR", logger="daily_note"):
        r = client.post("/summary", json={"day": "2026-12-06"}, headers=H)
    assert r.status_code == 503
    assert "不會扣點" in r.json()["detail"]
    assert "AIP_CALLBACK_URL" in caplog.text
    assert "tok-1" not in caplog.text + r.text


def test_ops_cap_est_usd_matches_llm_worst_case():
    # 為什麼重要：cap_est_usd 是預扣與確認框點數的依據；要等於 llm 單次上限估價（最大輸入 60000 字＋固定輸出上限）
    # 單價取自平台能力表 gpt-5.6-luna：input 0.2、output 1.2（美元／1M tokens）
    ops = (Path(__file__).resolve().parent.parent / "ops.yaml").read_text(encoding="utf-8")
    m = re.search(r"path: /summary,.*cap_est_usd: ([0-9.]+)", ops)
    assert m, "POST /summary 要宣告 cap_est_usd"
    expect = 60000 * 0.2 / 1e6 + summary_mod.MAX_OUTPUT_TOKENS * 1.2 / 1e6
    assert abs(float(m.group(1)) - expect) < 1e-9
