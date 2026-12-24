"""POST /chat 的迴圈：提問 → 模型要工具 → 執行 → 回答；寫入一定先經使用者確認。"""
import json
from types import SimpleNamespace

import pytest

from backend import router as router_mod
from backend import tool_dispatch as dispatch_mod
from conftest import H, call, say


def _post(client, **body):
    return client.post("/chat", headers=H, json=body)


def test_ask_tool_answer(platform, client):
    platform.kv["note.a"] = {"content": "週三開會", "created_at": "2026-12-01T00:00:00+00:00"}
    reasoning = {"type": "reasoning", "id": "rs_1", "summary": [], "encrypted_content": "ENC"}
    platform.turns = [[reasoning, call("notes_search", {"keyword": "開會"})], [say("週三要開會")]]
    r = _post(client, history=[], message="我什麼時候開會？")
    assert r.status_code == 200 and r.json()["reply"] == "週三要開會" and r.json()["pending"] == []
    second = platform.llm_bodies[1]["input"]
    assert [i.get("type") for i in second] == ["message", "reasoning", "function_call", "function_call_output"]
    assert json.loads(second[-1]["output"])["notes"][0]["content"] == "週三開會"
    assert [t["name"] for t in platform.llm_bodies[0]["tools"]] == ["notes_search", "note_add"]
    assert "/v1/capabilities/llm" in platform.paths


def test_write_stops_for_confirm_then_executes_once(platform, client):
    platform.turns = [[call("note_add", {"content": "買牛奶"})]]
    first = _post(client, history=[], message="幫我記買牛奶").json()
    assert first["pending"] == [{"call_id": "call_1", "summary": "新增記事：買牛奶"}]
    assert platform.kv == {} and len(platform.llm_bodies) == 1         # 沒按確認前什麼都沒寫
    platform.turns = [[say("記好了")], [say("記好了")]]
    done = _post(client, history=first["history"], confirm=True).json()
    assert done["reply"] == "記好了" and done["pending"] == []
    assert [n["content"] for n in platform.kv.values()] == ["買牛奶"]
    _post(client, history=first["history"], confirm=True)              # 同一個確認重送
    assert len(platform.kv) == 1


def test_cancel_writes_nothing_and_calls_no_model(platform, client):
    platform.turns = [[call("note_add", {"content": "買牛奶"})]]
    first = _post(client, history=[], message="記一下").json()
    r = _post(client, history=first["history"], confirm=False).json()
    assert "取消" in r["reply"] and platform.kv == {} and len(platform.llm_bodies) == 1
    assert r["history"][-1]["type"] == "function_call_output"
    assert _post(client, history=r["history"], confirm=True).status_code == 409     # 取消後不能再確認


def test_cancel_after_lost_confirm_does_not_deny_the_write(platform, client):
    """按過確認但回應沒送到，確認卡還在，使用者改按取消：資料其實已寫入，不能說「沒有寫入」。"""
    platform.turns = [[call("note_add", {"content": "買牛奶"})], [say("好")]]
    first = _post(client, history=[], message="記一下").json()
    _post(client, history=first["history"], confirm=True)            # 這次的回應使用者沒收到
    r = _post(client, history=first["history"], confirm=False).json()
    assert len(platform.kv) == 1
    assert "沒有寫入" not in r["reply"] and "先查" in r["reply"]
    assert "不確定" in r["history"][-1]["output"]


def test_new_message_while_pending_counts_as_not_approved(platform, client):
    platform.turns = [[call("note_add", {"content": "買牛奶"})], [say("好")]]
    first = _post(client, history=[], message="記一下").json()
    _post(client, history=first["history"], message="算了，聊別的")
    assert platform.kv == {}
    assert "沒有按確認" in platform.llm_bodies[1]["input"][-2]["output"]


def test_reply_failure_after_write_still_reports_success(platform, client):
    platform.turns = [[call("note_add", {"content": "買牛奶"})], (402, "insufficient_points")]
    first = _post(client, history=[], message="記一下").json()
    r = _post(client, history=first["history"], confirm=True)
    assert r.status_code == 200 and "已完成寫入" in r.json()["reply"] and len(platform.kv) == 1


def test_at_most_eight_rounds(platform, client):
    platform.turns = [[call("notes_search", call_id=f"c{i}")] for i in range(10)]
    r = _post(client, history=[], message="查").json()
    assert len(platform.llm_bodies) == 8 and "步驟太多" in r["reply"]
    calls = {i["call_id"] for i in r["history"] if i.get("type") == "function_call"}
    assert calls == {i["call_id"] for i in r["history"] if i.get("type") == "function_call_output"}


def test_platform_error_is_chinese(platform, client):
    platform.turns = [(402, "insufficient_points")]
    r = _post(client, history=[], message="hi")
    assert r.status_code == 402 and r.json()["detail"] == "點數不足，請先儲值後再試。"


def test_bad_requests(platform, client):
    for body in ({"history": []}, {"message": "x", "confirm": True}, {"message": ""}, {"message": "x" * 2001},
                 {"history": "x", "message": "a"}, {"history": [], "confirm": "yes"}):
        assert client.post("/chat", headers=H, json=body).status_code == 400, body
    assert platform.llm_bodies == []


def _pending(platform, client, *contents):
    platform.turns = [[call("note_add", {"content": c}, f"call_{i}") for i, c in enumerate(contents)]]
    return _post(client, history=[], message="記一下").json()["history"]


@pytest.mark.parametrize("code,word", [("too_many_keys", "已滿"), ("busy", "稍後再試")])
def test_409_other_than_version_conflict_is_not_saved(platform, client, code, word):
    history = _pending(platform, client, "買牛奶")
    platform.put_errors = [(409, code)]
    platform.turns = [[say("好")]]
    r = _post(client, history=history, confirm=True).json()
    result = json.loads(next(i for i in r["history"] if i.get("type") == "function_call_output")["output"])
    assert "saved" not in result and word in result["error"] and platform.kv == {}


def test_partial_write_then_reply_failure_reports_counts(platform, client):
    history = _pending(platform, client, "甲事", "乙事", "丙事")
    platform.put_errors = [None, (409, "too_many_keys"), None]
    platform.turns = [(402, "insufficient_points")]
    reply = _post(client, history=history, confirm=True).json()["reply"]
    assert "已完成寫入" not in reply
    assert "成功 2 筆" in reply and "失敗 1 筆" in reply
    assert "新增記事：乙事" in reply and "新增記事：甲事" not in reply and "新增記事：丙事" not in reply


def test_partial_write_reported_even_if_model_claims_success(platform, client):
    """模型說「都記好了」但其實有一筆沒存：以程式的回報為準。"""
    history = _pending(platform, client, "甲事", "乙事")
    platform.put_errors = [None, (409, "too_many_keys")]
    platform.turns = [[say("兩筆都記好了")]]
    reply = _post(client, history=history, confirm=True).json()["reply"]
    assert "成功 1 筆" in reply and "失敗 1 筆" in reply and "新增記事：乙事" in reply


def test_all_writes_failed_and_reply_failed_is_not_reported_as_done(platform, client):
    history = _pending(platform, client, "甲事")
    platform.put_errors = [(409, "busy")]
    platform.turns = [(402, "insufficient_points")]
    r = _post(client, history=history, confirm=True)
    assert r.status_code == 200 and "成功 0 筆" in r.json()["reply"] and "新增記事：甲事" in r.json()["reply"]


def test_lost_confirm_response_is_not_claimed_as_not_executed(platform, client):
    history = _pending(platform, client, "買牛奶")
    platform.turns = [[say("好")]]
    _post(client, history=history, confirm=True)          # 寫入了，但前端沒收到回應
    platform.turns = [[say("我先查一下")]]
    _post(client, history=history, message="剛剛有記嗎")
    output = platform.llm_bodies[-1]["input"][-2]["output"]
    assert "沒有執行" not in output and "不確定" in output and "查詢" in output


@pytest.fixture
def clock(monkeypatch):
    now = SimpleNamespace(t=1000.0)
    fake = SimpleNamespace(monotonic=lambda: now.t)
    monkeypatch.setattr(router_mod, "time", fake)
    monkeypatch.setattr(dispatch_mod, "time", fake, raising=False)
    return now


def _slow_put(platform, clock, seconds):
    original = platform.kv.__class__

    class SlowKV(original):
        def __setitem__(self, key, value):
            clock.t += seconds
            super().__setitem__(key, value)
    platform.kv = SlowKV()


def test_no_new_write_when_time_is_short(platform, client, clock):
    history = _pending(platform, client, "甲事", "乙事")
    _slow_put(platform, clock, 125)                        # 第一筆就用掉 125 秒，剩 10 秒
    platform.turns = [[say("好了")]]
    r = _post(client, history=history, confirm=True).json()
    assert [n["content"] for n in platform.kv.values()] == ["甲事"]
    assert "未執行 1 筆" in r["reply"] and "新增記事：乙事" in r["reply"]
    outputs = [json.loads(i["output"]) for i in r["history"] if i.get("type") == "function_call_output"]
    assert outputs[0]["saved"] is True and "沒有執行" in outputs[1]["error"]


def test_tool_time_counts_toward_total_limit(platform, client, clock):
    history = _pending(platform, client, "甲事")
    _slow_put(platform, clock, 200)                        # 寫入就超過整個請求的時限
    platform.turns = []                                    # 不得再呼叫模型
    calls_before = len(platform.llm_bodies)
    r = _post(client, history=history, confirm=True)
    assert r.status_code == 200 and len(platform.llm_bodies) == calls_before
    assert "已完成寫入" in r.json()["reply"]
