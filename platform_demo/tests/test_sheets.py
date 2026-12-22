import json
import logging
from urllib.parse import quote

import httpx
import pytest
from conftest import H

TOKEN = "ya.SECRET-TOKEN-VALUE-A"
GH = {**H, "X-Aip-Conn-Google": TOKEN}
SID = "1AaBbCcDdEeFfGgHhIiJjKkLlMm00"
URL = f"https://docs.google.com/spreadsheets/d/{SID}/edit#gid=0"
GOOGLE_TEXT = "SECRET-GOOGLE-ORIGINAL-TEXT"


def fake(sheet_name="工作表1", title="我的表", values=None, meta=None, updates=None):
    """假 Sheets：中繼資料 GET、values GET、append POST。"""
    def handler(r: httpx.Request):
        path = r.url.raw_path.decode().split("?")[0]
        if path.startswith("/v4/spreadsheets/") and "/" not in path[len("/v4/spreadsheets/"):]:
            return httpx.Response(200, json=meta if meta is not None else {
                "properties": {"title": title}, "sheets": [{"properties": {"title": sheet_name}}, {"properties": {"title": "第二張"}}]})
        if path.endswith(":append"):
            return httpx.Response(200, json={"updates": {} if updates is None else updates})
        if "/values/" in path:
            return httpx.Response(200, json={"values": values} if values is not None else {})
        raise AssertionError("未預期的請求 " + path)
    return handler


def ranges(upstream):
    return [r.url.raw_path.decode().split("?")[0].split("/values/")[1] for r in upstream.requests if "/values/" in r.url.raw_path.decode()]


# ---------- 網址檢查 ----------

@pytest.mark.parametrize("url", [
    f"https://docs.google.com/spreadsheets/d/{SID}",
    f"https://docs.google.com/spreadsheets/d/{SID}/edit",
    f"https://docs.google.com/spreadsheets/d/{SID}/edit?usp=sharing#gid=0",
    "https://docs.google.com/spreadsheets/d/" + "a" * 20,
    "https://docs.google.com/spreadsheets/d/" + "a" * 100 + "/edit",
])
def test_accepts_real_sheet_urls(client, upstream, url):
    upstream.handler = fake()
    assert client.post("/sheet/read", json={"url": url}, headers=GH).status_code == 200


@pytest.mark.parametrize("url", [
    "http://docs.google.com/spreadsheets/d/" + SID,
    "https://evil.example/spreadsheets/d/" + SID,
    "https://docs.google.com.evil.example/spreadsheets/d/" + SID,
    "https://docs.google.com@evil.example/spreadsheets/d/" + SID,
    "https://evil.example/@docs.google.com/spreadsheets/d/" + SID,
    f"https://docs.google.com/spreadsheets/d/{SID}/edit?next=a@b",
    "https://docs.google.com/spreadsheets/d/" + "a" * 19,
    "https://docs.google.com/spreadsheets/d/" + "a" * 101,
    "https://docs.google.com/spreadsheets/d/" + "a" * 20 + "x!y",
    "https://docs.google.com/spreadsheets/d/" + "a" * 20 + "%2f..",
    "https://docs.google.com/spreadsheets/u/0/d/" + SID,
    "https://docs.google.com/document/d/" + SID,
    "https://docs.google.com/spreadsheets/d/",
    "https://docs.google.com/spreadsheets/d/" + SID + "\n/edit",
    "https://docs.google.com/spreadsheets/d/" + SID + "/" + "x" * 2100,
    "docs.google.com/spreadsheets/d/" + SID, "", "   ", 5, None,
])
def test_rejects_other_urls_without_any_request(client, upstream, url):
    # 為什麼重要：網址裡取出的 id 要組進帶著使用者權杖的請求；主機或格式不對一律不發請求
    upstream.handler = fake()
    for path, extra in (("/sheet/read", {}), ("/sheet/append", {"cells": ["a"]})):
        r = client.post(path, json={"url": url, **extra}, headers=GH)
        assert r.status_code == 400, (path, r.text)
    assert upstream.requests == []


def test_requests_go_only_to_fixed_google_host_and_id_from_url(client, upstream):
    upstream.handler = fake()
    client.post("/sheet/read", json={"url": URL}, headers=GH)
    assert {r.url.host for r in upstream.requests} == {"sheets.googleapis.com"}
    assert all(r.url.scheme == "https" and r.headers["Authorization"] == "Bearer " + TOKEN for r in upstream.requests)
    assert upstream.requests[0].url.raw_path.decode().startswith(f"/v4/spreadsheets/{SID}")


# ---------- 讀取 ----------

def test_read_returns_title_and_rows_from_first_sheet(client, upstream):
    upstream.handler = fake(values=[["姓名", "數量"], ["小明", "3"]])
    r = client.post("/sheet/read", json={"url": URL}, headers=GH)
    assert r.json() == {"title": "我的表", "rows": [["姓名", "數量"], ["小明", "3"]]}
    assert ranges(upstream) == [quote("'工作表1'!A1:H10", safe="")]


@pytest.mark.parametrize("name", ["Sheet1", "a!b", "it's", "my sheet", "銷售 表", "a'!b", "''", "A1:B2", "x/y?z#w&q=1%41"])
def test_sheet_name_is_single_quoted_doubled_and_url_encoded(client, upstream, name):
    # 為什麼重要：名稱含 ! 或 ' 時不加引號會讀到別的範圍，或被拿去改寫 A1 範圍與網址
    upstream.handler = fake(sheet_name=name, values=[["x"]])
    assert client.post("/sheet/read", json={"url": URL}, headers=GH).status_code == 200
    expect = quote("'" + name.replace("'", "''") + "'!A1:H10", safe="")
    assert ranges(upstream) == [expect]
    raw = upstream.requests[-1].url.raw_path.decode()
    assert "'" not in raw and "!" not in raw and " " not in raw


def test_append_uses_same_quoting_for_range(client, upstream):
    upstream.handler = fake(sheet_name="it's a!b")
    assert client.post("/sheet/append", json={"url": URL, "cells": ["x"]}, headers=GH).status_code == 200
    # 先讀 A1:H50 確認資料從 A 欄開始，再 append
    assert ranges(upstream) == [quote("'it''s a!b'!A1:H50", safe=""), quote("'it''s a!b'!A:H", safe="") + ":append"]


def test_read_limits_rows_columns_and_cell_length_and_stringifies(client, upstream):
    # 為什麼重要：試算表內容是別人填的；數量、欄數、長度都要有上限，數字與空值要轉成字串
    big = "x" * 500
    rows = [[i, None, True, 1.5, big, "e", "f", "g", "h-extra", "i-extra"] for i in range(15)]
    rows[1] = "not-a-list"
    upstream.handler = fake(values=rows)
    body = client.post("/sheet/read", json={"url": URL}, headers=GH).json()
    assert len(body["rows"]) == 10
    assert all(len(r) <= 8 and all(isinstance(c, str) for c in r) for r in body["rows"])
    assert body["rows"][0][:4] == ["0", "", "True", "1.5"] and body["rows"][0][4] == "x" * 200
    assert body["rows"][1] == []


def test_read_empty_sheet_has_no_rows(client, upstream):
    upstream.handler = fake()
    assert client.post("/sheet/read", json={"url": URL}, headers=GH).json() == {"title": "我的表", "rows": []}


def test_read_returns_html_cells_untouched_as_strings(client, upstream):
    upstream.handler = fake(values=[["<img src=x onerror=alert(1)>"]])
    assert client.post("/sheet/read", json={"url": URL}, headers=GH).json()["rows"] == [["<img src=x onerror=alert(1)>"]]


@pytest.mark.parametrize("meta", [
    {}, {"properties": {"title": "t"}}, {"properties": {"title": "t"}, "sheets": []},
    {"properties": {"title": "t"}, "sheets": [{"properties": {}}]},
    {"properties": {"title": "t"}, "sheets": [{"properties": {"title": ""}}]},
    {"properties": {"title": "t"}, "sheets": [{"properties": {"title": "x" * 101}}]},
    {"properties": {"title": 5}, "sheets": [{"properties": {"title": "s"}}]},
    {"properties": {"title": "t"}, "sheets": "no"},
])
def test_unexpected_metadata_is_502_without_google_text(client, upstream, meta):
    upstream.handler = fake(meta=meta)
    r = client.post("/sheet/read", json={"url": URL}, headers=GH)
    assert r.status_code == 502


def test_values_with_wrong_shape_is_502(client, upstream):
    upstream.handler = fake(values="oops")
    assert client.post("/sheet/read", json={"url": URL}, headers=GH).status_code == 502


# ---------- 新增一列 ----------

def test_append_sends_raw_text_exactly_once(client, upstream):
    # 為什麼重要：RAW 才能讓「=1+1」存成文字；USER_ENTERED 會把它當公式執行（試算表公式注入）
    upstream.handler = fake()
    r = client.post("/sheet/append", json={"url": URL, "cells": ["=1+1", "+cmd", "@x", "ok"]}, headers=GH)
    assert r.status_code == 200 and r.json() == {"ok": True, "updated_range": None}
    posts = [x for x in upstream.requests if x.method == "POST"]
    assert len(posts) == 1
    assert posts[0].url.params["valueInputOption"] == "RAW"
    assert posts[0].url.params["insertDataOption"] == "INSERT_ROWS"
    assert json.loads(posts[0].content) == {"values": [["=1+1", "+cmd", "@x", "ok"]]}


@pytest.mark.parametrize("exc_or_status,status", [(httpx.ReadTimeout("x"), 504), (503, 502), (500, 502), (httpx.ReadError("x"), 502)])
def test_append_uncertain_failures_say_maybe_written_and_never_resend(client, upstream, exc_or_status, status):
    # 為什麼重要：append 沒有去重，重送會多出一列；逾時或 5xx 時 Google 可能已寫入，要使用者先確認
    base = fake()

    def handler(r):
        if r.method == "POST":
            if isinstance(exc_or_status, Exception):
                raise exc_or_status
            return httpx.Response(exc_or_status, text=GOOGLE_TEXT)
        return base(r)

    upstream.handler = handler
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    assert r.status_code == status
    assert "可能已經寫入" in r.json()["detail"] and GOOGLE_TEXT not in r.json()["detail"]
    assert len([x for x in upstream.requests if x.method == "POST"]) == 1


def test_timeout_before_writing_does_not_claim_written(client, upstream):
    # 還在查工作表名稱時逾時，什麼都還沒寫：不能叫使用者去確認有沒有寫入
    def handler(r):
        raise httpx.ReadTimeout("x")

    upstream.handler = handler
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    # 前端共用層對 504 不讀內容，看不到 reason；前置讀取逾時改回 502，訊息仍說逾時與沒有寫入
    d = r.json()["detail"]
    assert r.status_code == 502 and d["reason"] == "not_written"
    assert "逾時" in d["message"] and "可能已經寫入" not in d["message"] and "沒有寫入" in d["message"]
    assert not [x for x in upstream.requests if x.method == "POST"]


@pytest.mark.parametrize("cells", [
    [], [""] * 9, "abc", None, 5, ["a", 5], ["a", None], [["a"]], ["x" * 201], ["a\nb"], ["a\x00"], ["a‮b"],
])
def test_append_bad_cells_400_without_request(client, upstream, cells):
    upstream.handler = fake()
    assert client.post("/sheet/append", json={"url": URL, "cells": cells}, headers=GH).status_code == 400
    assert upstream.requests == []


def test_append_boundaries_accepted(client, upstream):
    upstream.handler = fake()
    assert client.post("/sheet/append", json={"url": URL, "cells": ["x" * 200] * 8}, headers=GH).status_code == 200
    assert client.post("/sheet/append", json={"url": URL, "cells": [""]}, headers=GH).status_code == 200


@pytest.mark.parametrize("body", [{"url": URL, "cells": ["a"], "mid": 1}, {"cells": ["a"]}, {"url": URL}, [], "x"])
def test_append_bad_body_400(client, upstream, body):
    upstream.handler = fake()
    assert client.post("/sheet/append", json=body, headers=GH).status_code == 400
    assert upstream.requests == []


# ---------- 權杖與錯誤 ----------

@pytest.mark.parametrize("path,extra", [("/sheet/read", {}), ("/sheet/append", {"cells": ["a"]})])
def test_missing_token_is_409_chinese_without_request(client, upstream, path, extra):
    upstream.handler = fake()
    r = client.post(path, json={"url": URL, **extra}, headers=H)
    assert r.status_code == 409 and r.json()["detail"] == "請先連結 Google"
    assert upstream.requests == []


@pytest.mark.parametrize("google,status", [(401, 409), (403, 403), (404, 404), (400, 400), (429, 429), (500, 502)])
def test_google_errors_map_and_never_leak(client, upstream, caplog, google, status):
    caplog.set_level(logging.DEBUG)
    upstream.handler = lambda r: httpx.Response(google, json={"error": {"message": GOOGLE_TEXT}})
    r = client.post("/sheet/read", json={"url": URL}, headers=GH)
    assert r.status_code == status
    for secret in (TOKEN, GOOGLE_TEXT, SID):
        assert secret not in r.text and secret not in caplog.text


# ---------- 寫入位置（updatedRange）與資料不從 A 欄開始 ----------

def test_append_returns_the_range_google_reports(client, upstream):
    # 為什麼重要：新列加在資料最下方，不在前 10 列；要讓使用者知道實際寫到哪裡，不能叫他去前 10 列找
    upstream.handler = fake(updates={"updatedRange": "'工作表1'!A12:C12", "updatedRows": 1})
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    assert r.json() == {"ok": True, "updated_range": "'工作表1'!A12:C12"}


@pytest.mark.parametrize("updates", [None, {}, {"updatedRange": 5}, {"updatedRange": ""}, {"updatedRange": "x" * 201}, "oops", {"updatedRange": "a\nb"}])
def test_append_without_a_usable_range_says_none(client, upstream, updates):
    # 為什麼重要：Google 沒回範圍時要照實說「不知道」，不能編一個
    upstream.handler = fake(updates=updates)
    assert client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH).json() == {"ok": True, "updated_range": None}


@pytest.mark.parametrize("values", [
    [["", "標題"], ["", "x"]],
    [[None, "標題"]],
    [[], ["", "", "資料"]],
    [["  ", "標題"]],
])
def test_append_refuses_when_data_does_not_start_at_column_a(client, upstream, values):
    # 為什麼重要：values.append 會從找到的表格第一欄開始寫；資料從 B 欄起時，寫進去的欄位會錯位
    upstream.handler = fake(values=values)
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    assert r.status_code == 409
    d = r.json()["detail"]
    # reason 讓前端分辨「這個 409 不是沒連結 Google」，不要補「到我的連線」的提示
    assert d["reason"] == "sheet_not_from_a"
    assert "不是從 A 欄開始" in d["message"] and "只支援從 A 欄開始" in d["message"]
    assert not [x for x in upstream.requests if x.method == "POST"]


@pytest.mark.parametrize("values", [None, [], [["a", "b"]], [["", ""], ["", ""]], [[], []], [["x"], ["", "y"]]])
def test_append_allowed_when_column_a_has_data_or_everything_is_empty(client, upstream, values):
    upstream.handler = fake(values=values)
    assert client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH).status_code == 200
    assert len([x for x in upstream.requests if x.method == "POST"]) == 1


@pytest.mark.parametrize("exc_or_status,status", [(httpx.ReadTimeout("x"), 502), (500, 502), (502, 502), (403, 403), (httpx.ReadError("x"), 502), (httpx.ConnectError("x"), 502), ("big", 502)])
def test_precheck_read_failure_means_no_write_and_says_so(client, upstream, exc_or_status, status):
    # 為什麼重要：前置讀取失敗時什麼都還沒寫，可以明說沒有寫入；不能叫使用者去找那一列
    base = fake()

    def handler(r):
        if "/values/" in r.url.raw_path.decode() and r.method == "GET":
            if isinstance(exc_or_status, Exception):
                raise exc_or_status
            if exc_or_status == "big":
                return httpx.Response(200, content=b"x" * 2_100_000)
            return httpx.Response(exc_or_status, text=GOOGLE_TEXT)
        return base(r)

    upstream.handler = handler
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    d = r.json()["detail"]
    # 前端靠 reason 分辨「確定沒寫」；status 不能是 504（共用層對 504 不讀內容）
    assert r.status_code == status and d["reason"] == "not_written"
    assert "可能已經寫入" not in d["message"] and "沒有寫入" in d["message"] and GOOGLE_TEXT not in d["message"]
    assert not [x for x in upstream.requests if x.method == "POST"]


@pytest.mark.parametrize("exc_or_status,status", [(httpx.ReadTimeout("x"), 502), (500, 502), (403, 403)])
def test_precheck_sheet_metadata_failure_also_says_not_written(client, upstream, exc_or_status, status):
    # 前置的第一步（查工作表名稱）失敗也是確定沒寫
    def handler(r):
        if isinstance(exc_or_status, Exception):
            raise exc_or_status
        return httpx.Response(exc_or_status, text=GOOGLE_TEXT)

    upstream.handler = handler
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    d = r.json()["detail"]
    assert r.status_code == status and d["reason"] == "not_written" and "沒有寫入" in d["message"] and GOOGLE_TEXT not in d["message"]


def test_write_step_timeout_stays_504_without_not_written(client, upstream):
    # 真正的寫入步驟逾時：維持 504＋「可能已經寫入」，不得帶 not_written
    base = fake()

    def handler(r):
        if r.method == "POST":
            raise httpx.ReadTimeout("x")
        return base(r)

    upstream.handler = handler
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    assert r.status_code == 504 and "可能已經寫入" in r.json()["detail"]


def test_precheck_reads_a1_h50_and_maybe_written_text_points_to_the_bottom(client, upstream):
    base = fake()

    def handler(r):
        return httpx.Response(503, text="x") if r.method == "POST" else base(r)

    upstream.handler = handler
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    d = r.json()["detail"]
    assert "最下面" in d and "前 10 列" not in d


def _too_big(base, on_values=True):
    def handler(r):
        if on_values and "/values/" in r.url.raw_path.decode() and r.method == "GET":
            return httpx.Response(200, content=b"x" * 2_100_000)
        return base(r)
    return handler


def test_precheck_too_large_gives_doable_next_step_and_says_not_written(client, upstream):
    # 為什麼重要：讀取範圍是固定的，畫面沒有範圍可選；「請縮小範圍」做不到。確定沒寫入，也不能說可能已寫入
    upstream.handler = _too_big(fake())
    r = client.post("/sheet/append", json={"url": URL, "cells": ["a"]}, headers=GH)
    d = r.json()["detail"]
    assert r.status_code == 502 and d["reason"] == "not_written"
    assert "太大" in d["message"] and "縮短試算表前幾列的儲存格內容" in d["message"]
    assert "縮小範圍" not in d["message"] and "沒有寫入" in d["message"] and "可能已經寫入" not in d["message"]
    assert not [x for x in upstream.requests if x.method == "POST"]


def test_read_too_large_gives_doable_next_step(client, upstream):
    upstream.handler = _too_big(fake())
    r = client.post("/sheet/read", json={"url": URL}, headers=GH)
    assert r.status_code == 502 and "縮短試算表前幾列的儲存格內容" in r.json()["detail"] and "縮小範圍" not in r.json()["detail"]


def test_shared_too_large_text_is_neutral():
    from backend.google_api import TOO_LARGE
    assert "縮小範圍" not in TOO_LARGE[1] and "減少資料內容" in TOO_LARGE[1] and "試算表" not in TOO_LARGE[1]
