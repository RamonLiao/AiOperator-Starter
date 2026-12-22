import csv
import io

import pytest
from conftest import H

from backend import f_states


def test_samples_ok_returns_three_rows(client):
    r = client.get("/samples?case=ok", headers=H)
    assert r.status_code == 200
    assert len(r.json()["rows"]) == 3


def test_samples_empty_returns_no_rows(client):
    # 為什麼重要：前端要能示範「空」畫面，空不是錯誤
    r = client.get("/samples?case=empty", headers=H)
    assert r.status_code == 200
    assert r.json()["rows"] == []


def test_samples_error_returns_503_with_chinese_detail(client):
    r = client.get("/samples?case=error", headers=H)
    assert r.status_code == 503
    detail = r.json()["detail"]
    assert isinstance(detail, str) and any("一" <= c <= "鿿" for c in detail)


@pytest.mark.parametrize("value", ["", "other", "OK", "ok,empty"])
def test_samples_unknown_case_is_400(client, value):
    assert client.get("/samples", params={"case": value}, headers=H).status_code == 400


def test_samples_missing_case_is_400(client):
    assert client.get("/samples", headers=H).status_code == 400


def test_export_headers_and_bom(client):
    r = client.get("/samples/export", headers=H)
    assert r.status_code == 200
    assert r.headers["content-type"] == "text/csv; charset=utf-8"
    assert "attachment" in r.headers["content-disposition"]
    assert r.content.startswith(b"\xef\xbb\xbf")  # Excel 靠 BOM 才會把中文當 UTF-8


@pytest.mark.parametrize("lead", ["=", "+", "-", "@", "\t", "\r"])
def test_export_neutralizes_formula_prefixes(client, monkeypatch, lead):
    # 為什麼重要：CSV 用 Excel 開啟時，= + - @ Tab CR 開頭的儲存格會被當成公式執行（CSV 注入）
    cell = lead + "1+1"
    monkeypatch.setattr(f_states, "SAMPLES", [{"sku": "A-1", "name": cell, "qty": 1, "note": "x"}])
    r = client.get("/samples/export", headers=H)
    rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"), newline="")))
    assert rows[1][1] == "'" + cell


@pytest.mark.parametrize(
    "cell",
    ["\n1+1", "\n=1+1", " =1+1", "  @SUM(1)", "\u3000=1+1", "\u200b=1+1", "\x00=1+1", "\x01 +1", "\ufeff-1",
     "＝1+1", "＋1", "－1", "＠1", " ＝1", "\u3000＝1", "\x01＠1"],
)
def test_csv_cell_neutralizes_hidden_and_fullwidth_leads(cell):
    # 為什麼重要：Excel 會略過前導空白與控制字元、並把全形 ＝＋－＠ 當公式開頭；廠商照抄 csv_cell 匯出客戶填的欄位時，外部的人就能夾帶公式
    assert f_states.csv_cell(cell) == "'" + cell


@pytest.mark.parametrize("text", ["一般文字", "A-001", "12", "", "a=b", "x@y.com", " 一般", "資料夾"])
def test_csv_cell_keeps_plain_text(text):
    assert f_states.csv_cell(text) == text


def test_csv_cell_none_is_empty():
    assert f_states.csv_cell(None) == ""


def test_export_keeps_normal_text(client, monkeypatch):
    monkeypatch.setattr(f_states, "SAMPLES", [{"sku": "A-1", "name": "一般文字", "qty": 5, "note": ""}])
    rows = list(csv.reader(io.StringIO(client.get("/samples/export", headers=H).content.decode("utf-8-sig"), newline="")))
    assert rows[1] == ["A-1", "一般文字", "5", ""]


def test_export_header_is_chinese_matching_screen(client):
    # 為什麼重要：畫面表頭是「編號／品名／數量／備註」，下載檔的表頭若是 sku／name 英文，同一份資料看起來像兩份
    r = client.get("/samples/export", headers=H)
    rows = list(csv.reader(io.StringIO(r.content.decode("utf-8-sig"), newline="")))
    assert rows[0] == ["編號", "品名", "數量", "備註"]
    assert len(rows) == 4


def test_export_keeps_crlf_newlines(client):
    # Excel 慣例；改表頭不能動到換行
    assert b"\r\n" in client.get("/samples/export", headers=H).content
