import asyncio
import json
import logging
from urllib.parse import parse_qs

import httpx
import pytest

from backend import drive as drive_mod
from conftest import FOLDER, H, REAL_ASYNC_CLIENT, TOKEN


def _create(client, name="專案甲", headers=H):
    return client.post("/folders", json={"name": name}, headers=headers)


def _has_chinese(text: str) -> bool:
    return any("一" <= ch <= "鿿" for ch in text)


# ---- 建立 ----

def test_create_ok_calls_drive_with_expected_shape(client, google):
    # 為什麼重要：範例要讓開發商照抄，呼叫形狀（端點、欄位、標記、授權）必須正好是 Drive v3 要的
    google.handler = lambda r: httpx.Response(200, json=FOLDER)
    r = _create(client)
    assert r.status_code == 200
    assert r.json() == {
        "id": "fid-1",
        "name": "專案甲",
        "url": "https://drive.google.com/drive/folders/fid-1",
        "created_at": "2026-12-06T01:02:03.000Z",
    }
    (req,) = google.requests
    assert req.method == "POST"
    assert str(req.url).split("?")[0] == "https://www.googleapis.com/drive/v3/files"
    assert parse_qs(req.url.query.decode()) == {"fields": ["id,name,webViewLink,createdTime"]}
    assert req.headers["Authorization"] == "Bearer " + TOKEN
    assert json.loads(req.content) == {
        "name": "專案甲",
        "mimeType": "application/vnd.google-apps.folder",
        "appProperties": {"aip_item": "drive_folders"},
    }


def test_create_trims_name_before_sending(client, google):
    google.handler = lambda r: httpx.Response(200, json=FOLDER)
    _create(client, name="  專案甲  ")
    assert json.loads(google.requests[0].content)["name"] == "專案甲"


def test_create_without_link_falls_back_to_folder_url(client, google):
    google.handler = lambda r: httpx.Response(200, json={"id": "abc_-1", "name": "x", "createdTime": "t"})
    assert _create(client).json()["url"] == "https://drive.google.com/drive/folders/abc_-1"


# ---- 缺標頭 ----

@pytest.mark.parametrize("value", [None, "", "   "])
def test_missing_token_header_is_409_and_never_calls_google(client, google, value):
    # 為什麼重要：沒連結 Google 時不能拿空權杖去打 Google，也要給使用者能照做的訊息
    headers = {k: v for k, v in H.items() if k != "X-Aip-Conn-google"}
    if value is not None:
        headers["X-Aip-Conn-google"] = value
    for r in (_create(client, headers=headers), client.get("/folders", headers=headers)):
        assert r.status_code == 409
        assert r.json() == {"detail": "請先連結 Google"}
    assert google.requests == []


# ---- 名稱驗證 ----

@pytest.mark.parametrize(
    "name",
    ["", "   ", "\t\n", "a" * 101, "有換行\n的名稱", "有跳格\t的名稱", "含\x00空字元", "含\x7f刪除字元", "雙向‮控制", "行分隔 字元"],
)
def test_create_rejects_bad_names(client, google, name):
    r = _create(client, name=name)
    assert r.status_code == 400
    assert _has_chinese(r.json()["detail"])
    assert google.requests == []


@pytest.mark.parametrize("body", [{}, {"name": None}, {"name": 123}, {"name": ["a"]}, ["a"], "x"])
def test_create_rejects_non_string_name_or_body(client, google, body):
    r = client.post("/folders", json=body, headers=H)
    assert r.status_code == 400
    assert google.requests == []


def test_create_rejects_non_json_body(client, google):
    r = client.post("/folders", content=b"not json", headers=H)
    assert r.status_code == 400
    assert google.requests == []


def test_name_length_boundary(client, google):
    # 為什麼重要：頭尾空白不算長度；剛好 100 字要過、101 字要擋
    google.handler = lambda r: httpx.Response(200, json=FOLDER)
    assert _create(client, name="  " + "a" * 100 + "  ").status_code == 200
    assert _create(client, name="a" * 101).status_code == 400


def test_name_with_quotes_is_sent_as_json_data_only(client, google):
    # 名稱只會進 JSON body（資料），不會進任何查詢字串
    google.handler = lambda r: httpx.Response(200, json=FOLDER)
    evil = "x' or 1=1 or name = '"
    assert _create(client, name=evil).status_code == 200
    (req,) = google.requests
    assert json.loads(req.content)["name"] == evil
    assert "or 1=1" not in req.url.query.decode()


# ---- 列出 ----

def test_list_ok(client, google):
    google.handler = lambda r: httpx.Response(200, json={"files": [FOLDER, {**FOLDER, "id": "fid-2", "name": "專案乙"}]})
    r = client.get("/folders", headers=H)
    assert r.status_code == 200
    assert [f["id"] for f in r.json()["folders"]] == ["fid-1", "fid-2"]
    assert r.json()["folders"][0] == {
        "id": "fid-1",
        "name": "專案甲",
        "url": "https://drive.google.com/drive/folders/fid-1",
        "created_at": "2026-12-06T01:02:03.000Z",
    }
    (req,) = google.requests
    assert req.method == "GET"
    assert req.headers["Authorization"] == "Bearer " + TOKEN


def test_list_empty(client):
    assert client.get("/folders", headers=H).json() == {"folders": []}


def test_list_query_is_the_fixed_string(client, google):
    # 為什麼重要：q 是 Drive 的查詢語法，拼進使用者輸入就能改寫查詢範圍；必須逐字固定
    r = client.get("/folders", headers=H)
    assert r.status_code == 200
    q = parse_qs(google.requests[0].url.query.decode())
    assert q == {
        "q": [
            "mimeType = 'application/vnd.google-apps.folder' and trashed = false "
            "and appProperties has { key='aip_item' and value='drive_folders' }"
        ],
        "orderBy": ["createdTime desc"],
        "pageSize": ["20"],
        "fields": ["files(id,name,webViewLink,createdTime)"],
    }


def test_list_ignores_client_supplied_query_params(client, google):
    # 前端或惡意呼叫者在網址帶 q／name／pageSize 等，都不能影響送給 Google 的查詢
    client.get("/folders", headers=H)
    fixed = google.requests[0].url.query
    for qs in ["?q=trashed%3Dtrue", "?name=abc", "?name=x%27+or+1%3D1", "?pageSize=1000&orderBy=name", "?fields=*"]:
        client.get("/folders" + qs, headers=H)
        assert google.requests[-1].url.query == fixed, qs


def test_list_query_not_affected_by_previous_create(client, google):
    google.handler = lambda r: httpx.Response(200, json=FOLDER if r.method == "POST" else {"files": []})
    _create(client, name="x' or name contains '")
    client.get("/folders", headers=H)
    q = parse_qs(google.requests[-1].url.query.decode())["q"][0]
    assert "x'" not in q and "contains" not in q


@pytest.mark.parametrize("body", [{}, {"files": "x"}, {"files": None}])
def test_list_malformed_google_body_is_502(client, google, body):
    google.handler = lambda r: httpx.Response(200, json=body)
    assert client.get("/folders", headers=H).status_code == 502


def test_list_skips_entries_without_id(client, google):
    google.handler = lambda r: httpx.Response(200, json={"files": [{"name": "x"}, "bad", FOLDER]})
    assert [f["id"] for f in client.get("/folders", headers=H).json()["folders"]] == ["fid-1"]


# ---- Google 錯誤對應 ----

GOOGLE_BODY = '{"error":{"message":"SECRET-GOOGLE-TEXT should not leak","code":401}}'

CASES = [
    (401, 409, "Google 授權已失效，請重新連結 Google 後再試"),
    (403, 403, "Google 拒絕這次操作，請確認已同意雲端硬碟權限"),
    (429, 429, "Google 暫時限制呼叫次數，請稍後再試"),
    (400, 502, "Google 服務暫時無法使用，請稍後再試"),
    (404, 502, "Google 服務暫時無法使用，請稍後再試"),
    (500, 502, "Google 服務暫時無法使用，請稍後再試"),
    (503, 502, "Google 服務暫時無法使用，請稍後再試"),
]


@pytest.mark.parametrize("google_status,expect_status,expect_text", CASES)
@pytest.mark.parametrize("action", ["create", "list"])
def test_google_errors_map_to_chinese_and_do_not_leak_body(client, google, action, google_status, expect_status, expect_text):
    # 為什麼重要：Google 的錯誤內容是英文且可能帶內部資訊；使用者只該看到我們寫的中文原因與下一步
    google.handler = lambda r: httpx.Response(google_status, text=GOOGLE_BODY)
    r = _create(client) if action == "create" else client.get("/folders", headers=H)
    assert r.status_code == expect_status
    assert r.json() == {"detail": expect_text}
    assert "SECRET-GOOGLE-TEXT" not in r.text


def test_google_error_responses_are_all_distinguishable():
    # 前端與使用者說明靠「狀態碼＋訊息」區分「授權失效／沒權限／太頻繁／空間不足／Google 壞了／逾時」。
    # Google 401 用 409（平台全站的 401 是登入過期），所以 409 有兩種訊息：未連結、授權失效
    pairs = list(drive_mod.GOOGLE_ERRORS.values()) + [
        drive_mod.UNAVAILABLE, drive_mod.TIMEOUT, drive_mod.STORAGE_FULL, (409, "請先連結 Google"),
    ]
    assert len(pairs) == len(set(pairs))
    assert 401 not in {s for s, _ in pairs}  # 401 留給平台的「登入過期」
    # 同一狀態碼只有「同一組訊息」才可共用（限流類 403 與 429 本來就是同一句）
    by_status = {}
    for s, m in pairs:
        by_status.setdefault(s, set()).add(m)
    assert {s for s, ms in by_status.items() if len(ms) > 1} == {409}


def _google_error(status, reason=None, raw=None):
    body = raw if raw is not None else json.dumps(
        {"error": {"code": status, "message": "SECRET-GOOGLE-TEXT", "errors": [{"reason": reason, "message": "SECRET-GOOGLE-TEXT"}]}}
    )
    return lambda r: httpx.Response(status, text=body)


@pytest.mark.parametrize("reason", ["userRateLimitExceeded", "rateLimitExceeded", "dailyLimitExceeded"])
@pytest.mark.parametrize("action", ["create", "list"])
def test_403_rate_limit_reasons_map_like_429(client, google, action, reason):
    # 為什麼重要：Drive 的限流放在 403；若一律顯示「請確認已同意雲端硬碟權限」，使用者會白白重連 Google
    google.handler = _google_error(403, reason)
    r = _create(client) if action == "create" else client.get("/folders", headers=H)
    assert (r.status_code, r.json()) == (429, {"detail": "Google 暫時限制呼叫次數，請稍後再試"})
    assert "SECRET-GOOGLE-TEXT" not in r.text


def test_403_storage_quota_has_its_own_message(client, google):
    # 為什麼重要：空間不足要請使用者清空間，不是重新授權
    google.handler = _google_error(403, "storageQuotaExceeded")
    r = _create(client)
    assert (r.status_code, r.json()) == (507, {"detail": "Google 雲端硬碟空間不足，請清出空間後再試"})
    assert "SECRET-GOOGLE-TEXT" not in r.text


@pytest.mark.parametrize(
    "handler",
    [
        _google_error(403, "insufficientPermissions"),
        _google_error(403, "someNewReason"),
        _google_error(403, None),
        _google_error(403, raw='{"error":{"errors":[]}}'),
        _google_error(403, raw='{"error":{"errors":[{}]}}'),
        _google_error(403, raw='{"error":{"errors":[{"reason":["rateLimitExceeded"]}]}}'),
        _google_error(403, raw='{"error":{"errors":"x"}}'),
        _google_error(403, raw='{"error":"x"}'),
        _google_error(403, raw="[]"),
        _google_error(403, raw="<html>forbidden</html>"),
        _google_error(403, raw=""),
    ],
)
def test_other_403_keeps_the_generic_message(client, google, handler):
    # reason 缺、不認得、型別不對、body 不是 JSON → 都當一般 403，不能拋例外變 500
    google.handler = handler
    r = _create(client)
    assert (r.status_code, r.json()) == (403, {"detail": "Google 拒絕這次操作，請確認已同意雲端硬碟權限"})


def test_403_reason_is_only_matched_never_logged(client, google, caplog):
    caplog.set_level(logging.DEBUG)
    google.handler = _google_error(403, "totallyUnknownReasonSECRET")
    _create(client)
    assert "SECRET" not in caplog.text


def test_name_with_lone_surrogate_is_400_not_500(client, google):
    # 為什麼重要：JSON 的 "\ud800" 能解析成孤立代理字元，送出時編不成 UTF-8 會變 500；要在驗證階段就擋下（同一句 400）
    r = client.post("/folders", content=b'{"name":"a\\ud800b"}', headers={**H, "Content-Type": "application/json"})
    assert r.status_code == 400
    assert r.json() == {"detail": "資料夾名稱不能包含換行、跳格等控制字元，請改掉後再試。"}
    assert google.requests == []


def test_google_200_with_non_json_is_502(client, google):
    google.handler = lambda r: httpx.Response(200, text="<html>oops</html>")
    assert _create(client).status_code == 502


def test_google_create_response_without_id_is_502(client, google):
    google.handler = lambda r: httpx.Response(200, json={"name": "x"})
    assert _create(client).status_code == 502


@pytest.mark.parametrize("exc", [httpx.ConnectError("boom"), httpx.ReadError("boom"), httpx.RemoteProtocolError("boom")])
def test_connection_errors_are_502(client, google, exc):
    def handler(request):
        raise exc

    google.handler = handler
    r = _create(client)
    assert r.status_code == 502
    assert r.json() == {"detail": "Google 服務暫時無法使用，請稍後再試"}


@pytest.mark.parametrize("exc", [httpx.ReadTimeout("t"), httpx.ConnectTimeout("t")])
def test_httpx_timeouts_are_504(client, google, exc):
    def handler(request):
        raise exc

    google.handler = handler
    r = client.get("/folders", headers=H)
    assert r.status_code == 504
    assert r.json() == {"detail": "Google 回應逾時，請稍後再試"}


def test_total_time_limit_cuts_off_a_slow_google(client, google, monkeypatch):
    # 為什麼重要：每一段都沒逾時但整體很慢（滴水回應）時，也要在總時限內收手，不拖到平台的 60 秒
    monkeypatch.setattr(drive_mod, "TOTAL_TIMEOUT", 0.05)

    async def slow(request):
        await asyncio.sleep(5)
        return httpx.Response(200, json=FOLDER)

    google.handler = slow
    r = _create(client)
    assert r.status_code == 504
    assert r.json() == {"detail": "Google 回應逾時，請稍後再試"}


def test_http_client_always_has_timeouts(client, google, monkeypatch):
    seen = {}

    def make(**kw):
        seen.update(kw)
        return REAL_ASYNC_CLIENT(transport=httpx.MockTransport(google), **kw)

    monkeypatch.setattr(drive_mod.httpx, "AsyncClient", make)
    google.handler = lambda r: httpx.Response(200, json=FOLDER)
    _create(client)
    t = seen["timeout"]
    assert isinstance(t, httpx.Timeout)
    assert None not in (t.connect, t.read, t.write, t.pool)
    assert max(t.connect, t.read, t.write, t.pool) <= 15
    assert 0 < drive_mod.TOTAL_TIMEOUT <= 30  # 平台一般請求上限 60 秒，總時限要遠低於它


# ---- 權杖不外洩 ----

def test_token_never_in_responses_or_logs(client, google, caplog):
    caplog.set_level(logging.DEBUG)
    results = []
    google.handler = lambda r: httpx.Response(200, json=FOLDER)
    results.append(_create(client))
    google.handler = lambda r: httpx.Response(200, json={"files": [FOLDER]})
    results.append(client.get("/folders", headers=H))
    for status in (401, 403, 429, 500):
        google.handler = lambda r, s=status: httpx.Response(s, text=GOOGLE_BODY)
        results.append(_create(client))

    def boom(request):
        raise httpx.ConnectError("連線失敗 " + request.headers["Authorization"])

    google.handler = boom
    results.append(_create(client))
    for r in results:
        assert TOKEN not in r.text
        assert TOKEN not in json.dumps(dict(r.headers))
    assert TOKEN not in caplog.text
    assert "Bearer" not in caplog.text
