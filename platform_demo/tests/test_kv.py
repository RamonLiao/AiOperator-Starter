import logging

import httpx
import pytest
from conftest import H

ADMIN = {**H, "X-Aip-Company-Admin": "1"}
CONFLICT_TEXT = "這份公告已被別人更新，請重新載入後再儲存。"


def reply(status=200, body=None, etag='"3"'):
    headers = {"ETag": etag} if etag else {}
    if body is None:
        return httpx.Response(status, headers=headers)
    return httpx.Response(status, json=body, headers=headers)


def msg(r):
    d = r.json()["detail"]
    return d["message"] if isinstance(d, dict) else d


# ---- 範圍與 token ----

def test_personal_setting_has_no_company_scope_and_forwards_token(client, upstream):
    # 為什麼重要：個人資料誤帶 scope=company 會讀寫到全公司共用的那一份
    upstream.handler = lambda req: reply(200, {"schema_version": 1, "text": "深色"})
    r = client.get("/setting", headers=H)
    assert r.status_code == 200 and r.json() == {"text": "深色"}
    req = upstream.requests[0]
    assert req.url.path == "/kv/setting:default"
    assert "scope" not in req.url.params
    assert req.headers["X-Aip-Callback-Token"] == "tok-1"


def test_company_notice_uses_company_scope_and_this_requests_token(client, upstream):
    # 為什麼重要：token 只在該次請求有效，不能快取或沿用別次的
    upstream.handler = lambda req: reply(200, {"schema_version": 1, "text": "放假"}, '"7"')
    client.get("/notice", headers={**H, "X-Aip-Callback-Token": "tok-A"})
    client.get("/notice", headers={**H, "X-Aip-Callback-Token": "tok-B"})
    assert [q.url.params["scope"] for q in upstream.requests] == ["company", "company"]
    assert [q.headers["X-Aip-Callback-Token"] for q in upstream.requests] == ["tok-A", "tok-B"]
    assert upstream.requests[0].url.path == "/kv/notice:main"


def test_missing_callback_token_is_503_and_nothing_sent(client, upstream):
    upstream.handler = lambda req: reply(200, {})
    h = {k: v for k, v in H.items() if k != "X-Aip-Callback-Token"}
    assert client.get("/notice", headers=h).status_code == 503
    assert upstream.requests == []


def test_setting_put_and_delete(client, upstream):
    upstream.handler = lambda req: reply(204)
    r = client.put("/setting", json={"text": "淺色"}, headers=H)
    assert r.status_code == 200 and r.json() == {"ok": True}
    put = upstream.requests[0]
    assert put.method == "PUT" and "scope" not in put.url.params
    assert "If-Match" not in put.headers and "If-None-Match" not in put.headers
    import json
    assert json.loads(put.content) == {"schema_version": 1, "text": "淺色"}
    r = client.delete("/setting", headers=H)
    assert r.status_code == 200 and r.json() == {"ok": True}
    assert upstream.requests[1].method == "DELETE"


def test_setting_missing_is_empty_text(client, upstream):
    upstream.handler = lambda req: httpx.Response(404, json={"error": "not_found"})
    assert client.get("/setting", headers=H).json() == {"text": ""}


# ---- GET /notice ----

def test_notice_get_returns_text_version_and_can_edit(client, upstream):
    upstream.handler = lambda req: reply(200, {"schema_version": 1, "text": "年假"}, '"9"')
    assert client.get("/notice", headers=ADMIN).json() == {"text": "年假", "version": '"9"', "can_edit": True}
    assert client.get("/notice", headers=H).json()["can_edit"] is False


@pytest.mark.parametrize("value", ["0", "true", "", "2", " 1", "1 ", "yes"])
def test_can_edit_only_for_exact_1(client, upstream, value):
    # 為什麼重要：「是管理員」只認標頭恰為 1，寬鬆解析會讓 true／yes 之類變成可寫
    upstream.handler = lambda req: reply(200, {"schema_version": 1, "text": ""})
    assert client.get("/notice", headers={**H, "X-Aip-Company-Admin": value}).json()["can_edit"] is False


def test_notice_missing_has_null_version(client, upstream):
    upstream.handler = lambda req: httpx.Response(404, json={"error": "not_found"})
    assert client.get("/notice", headers=ADMIN).json() == {"text": "", "version": None, "can_edit": True}


def test_legacy_plain_string_value_still_shows(client, upstream):
    # 為什麼重要：舊版直接存字串；改格式後讀不回來，使用者的公告就消失
    upstream.handler = lambda req: reply(200, "舊公告文字", '"2"')
    assert client.get("/notice", headers=H).json()["text"] == "舊公告文字"
    assert client.get("/setting", headers=H).json()["text"] == "舊公告文字"


def test_unreadable_value_shape_shows_empty(client, upstream):
    upstream.handler = lambda req: reply(200, [1, 2], '"2"')
    assert client.get("/notice", headers=H).json()["text"] == ""


# ---- PUT /notice：只有管理員 ----

@pytest.mark.parametrize("value", ["0", "true", None, "", "2", "TRUE"])
def test_put_notice_non_admin_is_403_and_nothing_sent(client, upstream, value):
    # 為什麼重要：平台不分管理員，只有這道檢查擋住一般員工改公司公告
    upstream.handler = lambda req: reply(204)
    h = dict(H)
    if value is not None:
        h["X-Aip-Company-Admin"] = value
    r = client.put("/notice", json={"text": "x", "version": None}, headers=h)
    assert r.status_code == 403
    assert upstream.requests == []


def test_put_notice_rejects_admin_field_in_body(client, upstream):
    # 為什麼重要：身分只看標頭，body 帶的 admin 一律不採信
    upstream.handler = lambda req: reply(204)
    r = client.put("/notice", json={"text": "x", "version": None, "admin": True}, headers=ADMIN)
    assert r.status_code == 400
    assert upstream.requests == []
    r = client.put("/notice", json={"text": "x", "version": None, "admin": True}, headers=H)
    assert r.status_code in (400, 403) and upstream.requests == []


def test_put_notice_create_uses_if_none_match(client, upstream):
    upstream.handler = lambda req: reply(204, etag='"1"')
    r = client.put("/notice", json={"text": "新公告", "version": None}, headers=ADMIN)
    assert r.status_code == 200 and r.json() == {"text": "新公告", "version": '"1"', "can_edit": True}
    req = upstream.requests[0]
    assert req.headers["If-None-Match"] == "*" and "If-Match" not in req.headers
    assert req.url.params["scope"] == "company"


def test_put_notice_update_uses_if_match_with_version_verbatim(client, upstream):
    upstream.handler = lambda req: reply(204, etag='"4"')
    r = client.put("/notice", json={"text": "改過", "version": '"3"'}, headers=ADMIN)
    assert r.json()["version"] == '"4"'
    req = upstream.requests[0]
    assert req.headers["If-Match"] == '"3"' and "If-None-Match" not in req.headers


@pytest.mark.parametrize("version", ["*", 'W/"3"', '"3"\n', '"a\nb"', "3", '""', '"*"', '"a" "b"', '"3"x', 3, True, ["x"], '"' + "a" * 200 + '"'])
def test_put_notice_bad_version_is_400_and_nothing_sent(client, upstream, version):
    # 為什麼重要：版本進的是 If-Match 標頭；換行會注入標頭，* 與 W/ 會讓條件寫入失去保護
    upstream.handler = lambda req: reply(204)
    r = client.put("/notice", json={"text": "x", "version": version}, headers=ADMIN)
    assert r.status_code == 400
    assert upstream.requests == []


def test_put_notice_missing_version_field_is_400(client, upstream):
    upstream.handler = lambda req: reply(204)
    assert client.put("/notice", json={"text": "x"}, headers=ADMIN).status_code == 400
    assert upstream.requests == []


@pytest.mark.parametrize("text", ["a" * 501, "含\x00控制", "零寬​字", 123, None])
def test_put_notice_bad_text_is_400(client, upstream, text):
    upstream.handler = lambda req: reply(204)
    r = client.put("/notice", json={"text": text, "version": None}, headers=ADMIN)
    assert r.status_code == 400
    assert upstream.requests == []


def test_put_notice_500_chars_ok_and_newlines_ok(client, upstream):
    upstream.handler = lambda req: reply(204)
    assert client.put("/notice", json={"text": "a" * 498 + "\n" + "b", "version": None}, headers=ADMIN).status_code == 200


def test_put_notice_without_etag_in_reply_is_503(client, upstream):
    # 為什麼重要：沒有新版本就無法讓使用者繼續編輯，不能回一個假的 version
    upstream.handler = lambda req: reply(204, etag=None)
    assert client.put("/notice", json={"text": "x", "version": None}, headers=ADMIN).status_code == 503


# ---- 平台錯誤 → 中文說明 ----

def test_version_conflict_is_409_with_chinese_message(client, upstream):
    # 為什麼重要：兩位管理員同時改，後存的人要看到「已被別人更新」而不是通用錯誤
    upstream.handler = lambda req: httpx.Response(409, json={"error": "version_conflict"})
    r = client.put("/notice", json={"text": "x", "version": '"3"'}, headers=ADMIN)
    assert r.status_code == 409
    assert msg(r) == CONFLICT_TEXT
    assert r.json()["detail"]["reason"] == "version_conflict"


@pytest.mark.parametrize(
    "status,code,expect_status,keyword",
    [
        (409, "too_many_keys", 409, "上限"),
        (413, "value_too_large", 413, "太大"),
        (401, "invalid_token", 503, "登入狀態已過期，請重新整理頁面後再操作一次"),
        (409, "busy", 503, "忙碌"),
        (400, "bad_key", 503, "暫時無法"),
        (400, "bad_if_match", 503, "暫時無法"),
    ],
)
def test_platform_errors_have_chinese_messages(client, upstream, status, code, expect_status, keyword):
    upstream.handler = lambda req: httpx.Response(status, json={"error": code})
    r = client.put("/notice", json={"text": "x", "version": None}, headers=ADMIN)
    assert r.status_code == expect_status
    assert keyword in msg(r)
    assert code not in r.text or code in ("version_conflict",)  # 平台代碼不轉給使用者（reason 除外在別的測試）


def test_platform_error_body_is_not_forwarded(client, upstream):
    # 為什麼重要：上游錯誤原文可能含內部資訊
    upstream.handler = lambda req: httpx.Response(500, text="Traceback secret-internal-host")
    r = client.get("/notice", headers=H)
    assert r.status_code == 503 and "secret-internal-host" not in r.text


UNCERTAIN_TEXT = "無法確定這次儲存是否完成。請按「載入目前已存的內容」確認，再決定要不要重存。"


def _cases():
    def timeout(req):
        raise httpx.ReadTimeout("slow", request=req)

    def down(req):
        raise httpx.ConnectError("down", request=req)

    return [
        lambda req: httpx.Response(500, json={"error": "x"}),
        lambda req: httpx.Response(502, json={"error": "x"}),
        timeout,
        down,
    ]


@pytest.mark.parametrize("i", range(4))
def test_write_with_unknown_result_says_cannot_be_sure(client, upstream, i):
    # 為什麼重要：5xx、斷線、逾時時平台可能已寫入；說「失敗」會讓使用者直接重存而誤判
    upstream.handler = _cases()[i]
    for r in (
        client.put("/notice", json={"text": "x", "version": None}, headers=ADMIN),
        client.put("/setting", json={"text": "x"}, headers=H),
        client.delete("/setting", headers=H),
    ):
        assert r.status_code == 503
        assert msg(r) == UNCERTAIN_TEXT
        assert r.json()["detail"]["reason"] == "write_uncertain"  # 前端靠 reason 判斷，不比對文字
        assert "失敗" not in msg(r) and "沒有成功" not in msg(r)


@pytest.mark.parametrize("i", range(2))
def test_read_5xx_keeps_try_later(client, upstream, i):
    upstream.handler = _cases()[i]
    for path in ("/setting", "/notice"):
        r = client.get(path, headers=H)
        assert r.status_code == 503 and "請稍後再試" in msg(r) and "無法確定" not in msg(r)
        assert not isinstance(r.json()["detail"], dict) or r.json()["detail"].get("reason") != "write_uncertain"


def test_write_invalid_token_still_r13(client, upstream):
    upstream.handler = lambda req: httpx.Response(401, json={"error": "invalid_token"})
    r = client.put("/setting", json={"text": "x"}, headers=H)
    assert r.status_code == 503 and msg(r) == "登入狀態已過期，請重新整理頁面後再操作一次。"


def test_read_timeout_does_not_claim_completed(client, upstream):
    def boom(req):
        raise httpx.ReadTimeout("slow", request=req)

    upstream.handler = boom
    r = client.get("/notice", headers=H)
    assert r.status_code == 503 and "可能已完成" not in msg(r)


def test_connection_failure_is_503(client, upstream):
    def boom(req):
        raise httpx.ConnectError("down", request=req)

    upstream.handler = boom
    assert client.get("/notice", headers=H).status_code == 503


# ---- log ----

def test_logs_do_not_contain_user_input_or_token(client, upstream, caplog):
    # 為什麼重要：公告與設定內容、token 不得出現在 log；httpx 會把請求網址印進 INFO log
    caplog.set_level(logging.DEBUG)
    upstream.handler = lambda req: reply(204)
    client.put("/notice", json={"text": "機密公告內容-XYZ", "version": None}, headers=ADMIN)
    client.put("/setting", json={"text": "機密設定-XYZ"}, headers=H)
    upstream.handler = lambda req: httpx.Response(409, json={"error": "version_conflict"})
    client.put("/notice", json={"text": "機密公告內容-XYZ", "version": '"1"'}, headers=ADMIN)
    assert "XYZ" not in caplog.text
    assert "tok-1" not in caplog.text
