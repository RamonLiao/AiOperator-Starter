"""平台工具接進 /chat：停下等確認、確認後接著跑、取消告訴模型。
為什麼重要：寫入與扣點由平台把關；項目這邊做錯的話，使用者會以為沒做其實做了（然後重做一次），或反過來。"""
import asyncio
import json

import httpx
import pytest

from backend import platform_tools
from conftest import H, call, say

LIST = {"type": "function", "name": "aip_card_list", "description": "讀通訊錄", "parameters": {"type": "object"},
        "title": "讀通訊錄", "item": "business_card_contacts", "confirm": False, "input": "json"}
APPEND = {**LIST, "name": "aip_card_append", "title": "存進通訊錄", "confirm": True}
PHOTOS = {**LIST, "name": "aip_card_read_photos", "title": "讀名片照片", "confirm": True, "input": "files"}
FILE_ID = "12345678-1234-4234-8234-123456789012"


@pytest.fixture
def tools(platform):
    platform.tools = [LIST, APPEND, PHOTOS]
    return platform


@pytest.fixture
def naps(monkeypatch):
    slept = []

    async def nap(seconds):
        slept.append(seconds)
    monkeypatch.setattr(platform_tools.asyncio, "sleep", nap)
    return slept


def _post(client, **body):
    return client.post("/chat", headers=H, json=body)


def _outputs(history):
    return {i["call_id"]: json.loads(i["output"]) for i in history if i.get("type") == "function_call_output"}


def _ask(tools, client, *calls):
    tools.turns = [list(calls)]
    r = _post(client, history=[], message="做一下").json()
    assert r["confirm"], r
    return r


def _resume(client, r):
    return _post(client, history=r["history"], resume=r["confirm"]).json()


def test_definitions_sent_to_llm_keep_only_four_fields(tools, client):
    tools.turns = [[say("好")]]
    _post(client, history=[], message="hi")
    sent = tools.llm_bodies[0]["tools"]
    assert [t["name"] for t in sent] == ["notes_search", "note_add", "aip_card_list", "aip_card_append", "aip_card_read_photos"]
    assert set(sent[2]) == {"type", "name", "description", "parameters"}


def test_read_tool_runs_directly_and_long_result_is_truncated(tools, client):
    """截斷要讓模型知道後面還有，不然它會把「沒看到」當成「沒有」。"""
    tools.results["aip_card_list"] = {"ok": True, "data": "名片" * 3000}
    tools.turns = [[call("aip_card_list")], [say("查到了")]]
    r = _post(client, history=[], message="查名片").json()
    assert r["reply"] == "查到了" and r["confirm"] is None and tools.ran == ["aip_card_list"]
    output = next(i for i in r["history"] if i.get("type") == "function_call_output")["output"]
    assert len(output) < 4100 and output.endswith("（內容太長，後面還有）")


COLUMNS = ("姓名", "公司", "職稱", "電話", "電子郵件", "地址", "網站", "統編", "備註", "標籤", "分類", "拜訪狀態", "登錄時間")


def _book(count: int, **rows_at) -> dict:
    rows = []
    for i in range(count):
        row = dict.fromkeys(COLUMNS, "") | {"姓名": f"客戶{i:03d}", "公司": "測試股份有限公司", "電話": f"02-0000-{i:04d}",
                                            "登錄時間": f"2026-01-01 {i // 60:02d}:{i % 60:02d}", "_row": i + 2}
        rows.append(row)
    for index, over in rows_at.items():
        rows[int(index[1:])].update(over)
    return {"ok": True, "data": {"title": "名片通訊錄", "owner": "", "headers": list(COLUMNS), "rows": rows}}


def _listed(tools, client, book: dict, message: str) -> dict:
    tools.results["aip_card_list"] = book
    tools.turns = [[call("aip_card_list")], [say("好")]]
    _post(client, history=[], message=message)
    text = tools.llm_bodies[-1]["input"][-1]["output"]
    assert len(text) <= 4000
    return json.loads(text)["data"]           # 整列整列地放，一定還是合法的 JSON


@pytest.mark.parametrize("count", [40, 200])
def test_long_contact_book_keeps_whole_rows_and_the_newest(tools, client, count):
    """剛存的那一筆在最後面：從頭截斷的話模型會回「查無此人」，使用者就再存一次。"""
    book = _book(count, **{f"i{count - 1}": {"姓名": "剛存的林大華"}})
    data = _listed(tools, client, book, "幫我查剛存的林大華")
    names = [r["姓名"] for r in data["rows"]]
    assert names[-1] == "剛存的林大華" and 5 < len(names) < count
    assert data["note"] == f"共 {count} 筆，只列出 {len(names)} 筆；沒列出不代表沒有"
    assert all("" not in r.values() and r["_row"] for r in data["rows"])     # 空欄去掉、列號要留
    assert [r["_row"] for r in data["rows"]] == sorted(r["_row"] for r in data["rows"])


@pytest.mark.parametrize("message", ["王小明的電話是多少", "幫我找王先生"])
def test_long_contact_book_prefers_rows_matching_the_question(tools, client, message):
    book = _book(200, i3={"姓名": "王小明"})
    data = _listed(tools, client, book, message)
    assert "王小明" in [r["姓名"] for r in data["rows"]] and data["rows"][-1]["姓名"] == "客戶199"


def test_short_contact_book_is_complete_without_note(tools, client):
    data = _listed(tools, client, _book(3), "查名片")
    assert len(data["rows"]) == 3 and "note" not in data


def test_one_huge_cell_does_not_hide_the_other_rows(tools, client):
    data = _listed(tools, client, _book(30, i29={"備註": "很長" * 1000}), "查客戶029")
    assert data["rows"][-1]["姓名"] == "客戶029" and data["rows"][-1]["備註"].endswith("…")


def test_two_confirms_ask_one_by_one_cancel_first_approve_second(tools, client):
    r = _ask(tools, client, call("aip_card_append", {"cards": []}, "c1"), call("aip_card_append", {"cards": []}, "c2"))
    assert r["confirm"]["call_id"] == "c1" and len(tools.tickets) == 1 and tools.ran == []
    tools.decide(r["confirm"]["confirm_id"], False)
    second = _resume(client, r)
    assert second["confirm"]["call_id"] == "c2" and len(tools.llm_bodies) == 1     # 還沒輪到模型
    tools.decide(second["confirm"]["confirm_id"], True)
    tools.turns = [[say("一筆取消、一筆完成")]]
    done = _resume(client, second)
    assert done["confirm"] is None and tools.ran == ["aip_card_append"]
    got = _outputs(tools.llm_bodies[-1]["input"])
    assert "使用者取消" in got["c1"]["error"]["message"] and got["c2"]["ok"] is True


def test_page_cannot_claim_approval(tools, client):
    """頁面送 resume 不代表使用者按過確認：以平台回應為準。"""
    r = _ask(tools, client, call("aip_card_append"))
    tools.turns = [[say("沒有確認")]]
    done = _resume(client, r)
    assert tools.ran == [] and _outputs(done["history"])["call_1"]["error"]["code"] == "not_confirmed"


EXPIRED = (410, {"error": "confirm_expired", "message": "確認單過期或不存在，請重新操作"})
BUSY = (429, {"error": "busy", "message": "工具忙碌中，請稍後再試"})
DOWN = (503, {"error": "unavailable", "message": "暫時無法確認項目權限，請稍後再試"})
RUNNING = (409, {"error": "in_progress", "message": "正在執行中"})


def test_expired_says_check_before_redoing(tools, client):
    """查不到單，不代表沒做過（確認後斷線、結果只留 10 分鐘）：不能交給模型說「沒有執行」。"""
    r = _ask(tools, client, call("aip_card_append"))
    tools.tickets.clear()
    models = len(tools.llm_bodies)
    done = _resume(client, r)
    assert done["reply"] == "查不到這筆動作，可能已過期。如果剛才按過確認，請先查看有沒有完成，再決定要不要重做。"
    assert len(tools.llm_bodies) == models and done["confirm"] is None


@pytest.mark.parametrize("replies", [
    [httpx.ReadTimeout("x"), EXPIRED],
    [RUNNING, EXPIRED],
    [httpx.ReadTimeout("x"), (403, {"error": "tools_disabled", "message": "停用"})],
    [RUNNING, (409, {"error": "files_changed", "message": "x"})],
    [(500, {"error": "internal"}), EXPIRED],
    [httpx.ReadTimeout("x")] + [BUSY] * 40,
    [httpx.ReadTimeout("x")] + [DOWN] * 40,
    [httpx.ReadTimeout("x")] * 41,
])
def test_after_a_lost_or_running_answer_nothing_else_means_not_done(tools, client, naps, replies):
    """第一次可能已經做完了：之後問不到最終結果，一律當「結果不明」。"""
    r = _ask(tools, client, call("aip_card_append"))
    tools.tool_replies = list(replies)
    models = len(tools.llm_bodies)
    done = _resume(client, r)
    assert done["reply"].startswith("不確定這個動作有沒有完成")
    assert len(tools.llm_bodies) == models
    assert _outputs(done["history"])["call_1"]["error"]["code"] == "result_unknown"


@pytest.mark.parametrize("first", [BUSY, DOWN])
def test_busy_or_unavailable_on_first_redeem_is_retried(tools, client, naps, first):
    """使用者已經按了確認：一時忙碌就放棄的話，他得重做一次。"""
    r = _ask(tools, client, call("aip_card_append"))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.tool_replies = [first, first]
    tools.turns = [[say("完成")]]
    assert _resume(client, r)["reply"] == "完成" and naps == [3, 3] and tools.ran == ["aip_card_append"]


def test_busy_all_the_way_is_reported_as_busy(tools, client, naps):
    """平台每次都明說還沒開始：照實回報忙碌，不說結果不明。"""
    r = _ask(tools, client, call("aip_card_append"))
    tools.tool_replies = [BUSY] * 41
    tools.turns = [[say("忙碌中")]]
    done = _resume(client, r)
    assert done["reply"] == "忙碌中" and len(naps) == 40
    assert _outputs(done["history"])["call_1"]["error"]["code"] == "busy"


def test_resume_only_takes_a_waiting_platform_call(tools, client):
    r = _ask(tools, client, call("aip_card_append"))
    for confirm in ({"call_id": "nope", "confirm_id": r["confirm"]["confirm_id"]},):
        assert _post(client, history=r["history"], resume=confirm).status_code == 409
    for bad in ({"call_id": "call_1"}, "x", {**r["confirm"], "approved": True}):
        assert _post(client, history=r["history"], resume=bad).status_code == 400
    assert _post(client, history=r["history"], resume=r["confirm"], message="x").status_code == 400


def test_new_message_instead_of_confirming_never_runs(tools, client):
    r = _ask(tools, client, call("aip_card_append"))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.turns = [[say("好")]]
    _post(client, history=r["history"], message="先聊別的")
    assert tools.ran == []


def test_in_progress_polls_every_3_seconds_at_most_40_times(tools, client, naps):
    r = _ask(tools, client, call("aip_card_append"))
    tools.tool_replies = [(409, {"error": "in_progress", "message": "正在執行中"})] * 50
    calls, models = len(tools.tool_bodies), len(tools.llm_bodies)
    done = _resume(client, r)
    assert len(tools.tool_bodies) - calls == 41 and naps == [3] * 40
    assert "還在執行中" in done["reply"] and "不要重做" in done["reply"] and len(tools.llm_bodies) == models


def test_in_progress_then_result(tools, client, naps):
    r = _ask(tools, client, call("aip_card_append"))
    tools.tool_replies = [(409, {"error": "in_progress", "message": "x"}), httpx.ReadTimeout("x"), (200, {"ok": True, "data": 1})]
    tools.turns = [[say("完成")]]
    assert _resume(client, r)["reply"] == "完成" and naps == [3, 3]


@pytest.mark.parametrize("reply,word", [
    ((200, {"ok": False, "error": {"code": "result_unknown", "message": "x"}}), "不確定"),
    ((409, {"error": "content_changed", "message": "x"}), "重新操作"),
])
def test_uncertain_or_changed_result_is_fixed_text_not_the_model(tools, client, reply, word):
    """模型不得有機會說「成功了」或自己再叫一次。"""
    r = _ask(tools, client, call("aip_card_append", call_id="c1"), call("aip_card_append", call_id="c2"))
    tools.tool_replies = [reply]
    models, calls = len(tools.llm_bodies), len(tools.tool_bodies)
    done = _resume(client, r)
    assert word in done["reply"] and done["confirm"] is None
    assert len(tools.llm_bodies) == models and len(tools.tool_bodies) == calls + 1
    assert "沒有執行" in _outputs(done["history"])["c2"]["error"]


def test_reply_failure_after_platform_action_still_reports_it(tools, client):
    r = _ask(tools, client, call("aip_card_append"))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.turns = [(402, "insufficient_points")]
    resp = _post(client, history=r["history"], resume=r["confirm"])
    assert resp.status_code == 200 and "已完成" in resp.json()["reply"]


def test_photos_are_sent_on_both_calls(tools, client):
    tools.files[FILE_ID] = b"PHOTO-BYTES"
    tools.turns = [[call("aip_card_read_photos", {"file_ids": [FILE_ID]})]]
    r = _post(client, history=[], message="讀名片", files=[{"file_id": FILE_ID, "name": "a.jpg"}]).json()
    assert FILE_ID in tools.llm_bodies[0]["input"][-1]["content"]
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.turns = [[say("讀好了")]]
    assert _resume(client, r)["reply"] == "讀好了"
    assert len(tools.tool_bodies) == 2 and all(b"PHOTO-BYTES" in b for b in tools.tool_bodies)
    assert b"confirm_id" in tools.tool_bodies[1] and b'name="args"' not in tools.tool_bodies[1]


class Chunks(httpx.AsyncByteStream):
    """分段給的回應；sent 記實際被讀走幾段。"""

    def __init__(self, count: int, size: int = 1000):
        self.count, self.size, self.sent = count, size, 0

    async def __aiter__(self):
        for _ in range(self.count):
            self.sent += 1
            yield b"x" * self.size


def _read(tools, client, *file_ids):
    tools.turns = [[call("aip_card_read_photos", {"file_ids": list(file_ids)})], [say("讀不到")]]
    return _post(client, history=[], message="讀名片").json()


@pytest.mark.parametrize("headers,read", [({"content-length": "100000"}, 0), ({}, 4)])
def test_oversized_photo_stops_downloading(tools, client, monkeypatch, headers, read):
    """容器只有 256MB：超過上限要立刻停，不能整個收完才丟掉。"""
    monkeypatch.setattr(platform_tools, "PHOTO_BYTES", 3000)
    stream = Chunks(100)
    tools.files[FILE_ID] = (headers, stream)
    r = _read(tools, client, FILE_ID)
    assert stream.sent == read and tools.tool_bodies == [] and r["confirm"] is None


def test_photos_have_a_total_limit(tools, client, monkeypatch):
    monkeypatch.setattr(platform_tools, "PHOTO_TOTAL_BYTES", 3000)
    other = FILE_ID[:-1] + "3"
    stream = Chunks(100)
    tools.files.update({FILE_ID: b"x" * 2000, other: ({}, stream)})
    r = _read(tools, client, FILE_ID, other)
    assert stream.sent == 2 and tools.tool_bodies == [] and r["confirm"] is None


def test_photos_are_downloaded_once_per_redeem(tools, client, naps):
    tools.files[FILE_ID] = b"PHOTO-BYTES"
    r = _ask(tools, client, call("aip_card_read_photos", {"file_ids": [FILE_ID]}))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.tool_replies = [RUNNING, RUNNING, RUNNING]
    tools.turns = [[say("讀好了")]]
    before = tools.paths.count("/files/content")
    assert _resume(client, r)["reply"] == "讀好了" and len(naps) == 3
    assert tools.paths.count("/files/content") - before == 1


@pytest.mark.parametrize("file_ids", [["../../kv/x"], [FILE_ID] * 6, []])
def test_bad_file_ids_never_reach_the_platform(tools, client, file_ids):
    tools.turns = [[call("aip_card_read_photos", {"file_ids": file_ids})], [say("好")]]
    r = _post(client, history=[], message="讀").json()
    assert tools.tool_bodies == [] and r["confirm"] is None and not any(p.startswith("/kv/") for p in tools.paths)


def test_without_platform_tools_the_chat_still_works(platform, client):
    platform.turns = [[call("aip_card_list")], [say("沒辦法")]]
    r = _post(client, history=[], message="查名片").json()
    assert _outputs(r["history"])["call_1"] == {"error": "沒有這個工具。"} and platform.ran == []


# ---- 結果列：做了沒有，由程式照實寫，不靠模型 ----


def _card(name: str) -> dict:
    return {"cards": [{"values": {"姓名": name}}]}


def test_each_platform_tool_gets_its_own_result_line(tools, client):
    r = _ask(tools, client, call("aip_card_append", _card("甲先生"), "c1"), call("aip_card_append", _card("乙小姐"), "c2"))
    assert r["notes"] == []                                   # 還沒確認，什麼都沒做
    tools.decide(r["confirm"]["confirm_id"], False)
    second = _resume(client, r)
    assert second["notes"] == ["已取消：存進通訊錄（甲先生）（沒有執行）"]
    tools.decide(second["confirm"]["confirm_id"], True)
    tools.turns = [[say("好")]]
    assert _resume(client, second)["notes"] == ["✓ 已完成：存進通訊錄（乙小姐）"]


def test_read_tool_also_gets_a_line(tools, client):
    tools.turns = [[call("aip_card_list")], [say("查到了")]]
    assert _post(client, history=[], message="查名片").json()["notes"] == ["✓ 已完成：讀通訊錄"]


@pytest.mark.parametrize("reply,line", [
    ((200, {"ok": False, "error": {"code": "result_unknown", "message": "x"}}), "結果不明：存進通訊錄（王小明）。請先查看資料有沒有更新"),
    ((410, {"error": "confirm_expired", "message": "x"}), "結果不明：存進通訊錄（王小明）。請先查看資料有沒有更新"),
    ((403, {"error": "tools_disabled", "message": "平台工具目前停用中"}), "沒有執行：存進通訊錄（王小明）。平台工具目前停用中"),
    ((200, {"ok": False, "error": {"code": "demo_only", "message": "本機預覽沒有示範資料"}}),
     "沒有執行：存進通訊錄（王小明）。本機預覽沒有示範資料"),
])
def test_result_line_says_what_happened_without_codes(tools, client, reply, line):
    r = _ask(tools, client, call("aip_card_append", _card("王小明")))
    tools.tool_replies = [reply]
    tools.turns = [[say("好")]]
    assert _resume(client, r)["notes"] == [line]


def test_skipped_calls_get_a_line_too(tools, client):
    r = _ask(tools, client, call("aip_card_append", _card("甲"), "c1"), call("aip_card_append", _card("乙"), "c2"))
    tools.tool_replies = [(200, {"ok": False, "error": {"code": "result_unknown", "message": "x"}})]
    assert _resume(client, r)["notes"][1] == "沒有執行：存進通訊錄（乙）。前一個動作沒有確定完成"


def test_names_in_the_line_are_plain_and_short(tools, client):
    """名稱是模型給的字：換行、方向控制字元會讓人看錯是哪一行。"""
    cards = [{"values": {"姓名": "壞\u202e\n✓ 已完成：" + "長" * 100}}] + [{"values": {"公司": f"公司{i}"}} for i in range(5)]
    r = _ask(tools, client, call("aip_card_append", {"cards": cards}))
    tools.decide(r["confirm"]["confirm_id"], False)
    tools.turns = [[say("好")]]
    (line,) = _resume(client, r)["notes"]
    assert "\n" not in line and "\u202e" not in line and len(line) < 100 and "等 6 筆" in line


# ---- 回應很長（存很多張、舊版平台回整本）----


def _done_output(tools, client, name: str, args: dict, book: dict) -> dict:
    tools.results[name] = book
    r = _ask(tools, client, call(name, args))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.turns = [[say("好")]]
    done = _resume(client, r)
    text = next(i for i in done["history"] if i.get("type") == "function_call_output")["output"]
    assert len(text) <= 4000
    return json.loads(text)["data"], done["notes"]


def _crowded(**rows_at) -> dict:
    """舊的每一列都跟使用者那句話（_ask 送的「做一下」）對得上、又排得下很多：剛動到的那筆靠「對得上、最新」挑不到。"""
    book = _book(200)
    for row in book["data"]["rows"]:
        row["備註"] = "做一下"
    for index, over in rows_at.items():
        book["data"]["rows"][int(index[1:])].update({"備註": "很長" * 150} | over)
    return book


def test_appended_rows_survive_a_long_book(tools, client):
    book = _crowded(i198={"姓名": "新甲"}, i199={"姓名": "新乙"})
    book["data"]["added"] = 2
    data, _ = _done_output(tools, client, "aip_card_append", _card("新甲"), book)
    assert data["added"] == 2 and [r["姓名"] for r in data["rows"][-2:]] == ["新甲", "新乙"]
    assert data["note"].startswith("共 200 筆")


def test_updated_row_survives_a_long_book_and_is_named(tools, client):
    tools.tools = tools.tools + [{**APPEND, "name": "aip_card_update_row", "title": "改通訊錄的一筆"}]
    book = _crowded(i3={"姓名": "被改的人", "登錄時間": ""})
    data, notes = _done_output(tools, client, "aip_card_update_row", {"row_number": 5, "values": {"電話": "02"}}, book)
    assert "被改的人" in [r["姓名"] for r in data["rows"]]
    assert notes == ["✓ 已完成：改通訊錄的一筆（被改的人）"]


# ---- 只附照片、兌換時照片讀不到 ----


def test_photos_alone_are_enough(tools, client):
    tools.turns = [[say("好")]]
    r = _post(client, history=[], message="", files=[{"file_id": FILE_ID, "name": "a.jpg"}])
    assert r.status_code == 200
    content = tools.llm_bodies[0]["input"][-1]["content"]
    assert content.startswith("請讀這些名片照片。") and FILE_ID in content
    assert _post(client, history=[], message="", files=[]).status_code == 400


def test_photos_gone_on_redeem_is_unknown_not_not_done(tools, client, naps):
    """第一次兌換沒收到回應（可能已經讀了、扣了點），第二次照片讀不到：不能叫人重新附上再做一次。"""
    tools.files[FILE_ID] = b"PHOTO"
    r = _ask(tools, client, call("aip_card_read_photos", {"file_ids": [FILE_ID]}))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.tool_replies = [httpx.ReadTimeout("x")] * 41
    _resume(client, r)                                        # 這個回應沒送到瀏覽器
    tools.files.clear()
    done = _resume(client, r)
    assert done["reply"].startswith("不確定這個動作有沒有完成") and "重新附上" not in json.dumps(done, ensure_ascii=False)
    assert done["notes"] == ["結果不明：讀名片照片。請先查看資料有沒有更新"]


# ---- 本機預覽做不出來的情況：用假回應測，照抄下面兩種寫法（清單見 README〈本機測不到的情況〉）----
# tools.tool_replies 依序指定接下來每一次 /v1/tools/call 回什麼：(狀態碼, 內容) 或一個 httpx 例外。


@pytest.mark.parametrize("status,code", [
    (403, "tools_disabled"),       # 平台停用
    (403, "item_not_enabled"),     # 公司沒開通
    (429, "too_many_confirms"),    # 超過上限（含每家公司、全平台）
])
def test_refused_when_asking_is_told_to_the_model(tools, client, status, code):
    """寫法一：開單時就被拒。不跳框，把代碼交給模型照實說。"""
    tools.tool_replies = [(status, {"error": code, "message": "中文說明"})]
    tools.turns = [[call("aip_card_append")], [say("現在沒辦法")]]
    r = _post(client, history=[], message="存名片").json()
    assert r["confirm"] is None and _outputs(r["history"])["call_1"]["error"]["code"] == code


def test_recheck_failed_after_approval(tools, client):
    """寫法二：先照常開單，再指定「確認後那一次呼叫」的回應（執行前重查不過、內容已變、結果不明…）。"""
    r = _ask(tools, client, call("aip_card_append"))
    tools.tool_replies = [(403, {"error": "tools_disabled", "message": "平台工具目前停用中"})]
    tools.turns = [[say("停用了，沒有執行")]]
    done = _resume(client, r)
    assert done["reply"] == "停用了，沒有執行"
    assert _outputs(done["history"])["call_1"]["error"]["code"] == "tools_disabled"


# ---- 要確認的工具執行後：平台的結果摘要 ----


def _summarized(tools, client, result: dict, args: dict | None = None):
    """開單、按確認、讓那一次執行回 result。回 (回應, 之後模型被叫了幾次)。"""
    tools.results["aip_card_append"] = result
    r = _ask(tools, client, call("aip_card_append", args or _card("王小明")))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.turns = [[say("好")]]
    models = len(tools.llm_bodies)
    done = _resume(client, r)
    return done, len(tools.llm_bodies) - models


def _said(status: str, text: str, **extra) -> dict:
    return {"ok": True, "data": {"added": 1}, "summary": {"status": status, "text": text}} | extra


@pytest.mark.parametrize("status,text,line", [
    ("done", "已存 1 張", "✓ 已完成：存進通訊錄（王小明）。已存 1 張"),
    ("partial", "已寄 3 封、失敗 1 封", "部分完成：存進通訊錄（王小明）。已寄 3 封、失敗 1 封"),
    ("none", "失敗 2 封", "沒有完成：存進通訊錄（王小明）。失敗 2 封"),
    ("unknown", "不確定 1 封", "結果不明：存進通訊錄（王小明）。不確定 1 封"),
    ("later_added", "什麼", "結果不明：存進通訊錄（王小明）。什麼"),
])
def test_result_line_follows_the_platform_summary(tools, client, status, text, line):
    """ok 是 true 也可能一封都沒寄出：結果列不能自己猜。"""
    done, _ = _summarized(tools, client, _said(status, text))
    assert done["notes"] == [line]


def test_unknown_summary_is_not_left_to_the_model(tools, client):
    done, models = _summarized(tools, client, _said("unknown", "不確定 1 封"))
    assert models == 0 and done["reply"].startswith("不確定這個動作有沒有完成")


NO_CONTENT = "已完成，但內容無法顯示，請到原本的地方查看，不要重做。"


@pytest.mark.parametrize("status,reply", [
    ("done", NO_CONTENT), ("partial", "已寄 1 封、還剩 2 封。內容無法顯示，請到原本的地方查看，不要重做。")])
def test_done_without_content_is_told_directly_not_to_the_model_as_an_error(tools, client, status, reply):
    result = {"ok": True, "error": {"code": "result_too_large", "message": "內容太長，完整結果沒有保留"},
              "summary": {"status": status, "text": "已寄 1 封、還剩 2 封"}}
    done, models = _summarized(tools, client, result)
    assert models == 0 and done["reply"] == reply and done["confirm"] is None
    assert "不要重做" in _outputs(done["history"])["call_1"]["note"]
    assert "error" not in _outputs(done["history"])["call_1"]


@pytest.mark.parametrize("result", [
    {"ok": False, "error": {"code": "invalid_args", "message": "參數不正確：'x' is not of type 'integer'"}},
    {"ok": False, "error": {"code": "invalid_args", "message": "參數不正確：'x'"},
     "summary": {"status": "none", "text": "參數不正確：'x'"}},
])
def test_invalid_args_detail_is_for_the_model_only(tools, client, result):
    done, _ = _summarized(tools, client, result)
    (line,) = done["notes"]
    assert line.endswith("存進通訊錄（王小明）。參數不正確") and "'x'" not in line
    assert "'x'" in _outputs(done["history"])["call_1"]["error"]["message"]


@pytest.mark.parametrize("body", [{"error": "brand_new"}, {"error": "brand_new", "message": None},
                                  {"error": "brand_new", "message": ""}])
def test_platform_error_without_message_has_a_chinese_one(tools, client, body):
    r = _ask(tools, client, call("aip_card_append", _card("王小明")))
    tools.tool_replies = [(403, body)]
    tools.turns = [[say("好")]]
    assert _resume(client, r)["notes"] == ["沒有執行：存進通訊錄（王小明）。工具暫時無法使用"]


@pytest.mark.parametrize("status,report", [("partial", "剛才的動作只完成一部分。"), ("none", "剛才的動作沒有完成。")])
def test_reply_failure_does_not_call_a_partial_action_finished(tools, client, status, report):
    tools.results["aip_card_append"] = _said(status, "x")
    r = _ask(tools, client, call("aip_card_append"))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.turns = [(402, "insufficient_points")]
    assert _resume(client, r)["reply"].startswith(report)


@pytest.mark.parametrize("broken", [
    httpx.ReadTimeout("x"), (503, {"error": "unavailable"}), (429, {"error": "busy"}), (200, {"nope": 1})])
def test_resume_while_the_list_is_unreadable_keeps_the_card(tools, client, broken):
    """清單一時讀不到不等於停用：回 409 的話頁面會收掉「繼續」，使用者就查不到做了沒有。"""
    r = _ask(tools, client, call("aip_card_append"))
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.list_reply = broken
    again = _post(client, history=r["history"], resume=r["confirm"])
    assert again.status_code == 503 and tools.ran == []
    tools.list_reply, tools.turns = None, [[say("完成")]]
    assert _resume(client, r)["reply"] == "完成" and tools.ran == ["aip_card_append"]


@pytest.mark.parametrize("list_reply", [(403, {"error": "tools_disabled"}), (200, {"tools": []})])
def test_resume_of_a_really_disabled_tool_is_409(tools, client, list_reply):
    r = _ask(tools, client, call("aip_card_append"))
    tools.list_reply = list_reply
    assert _post(client, history=r["history"], resume=r["confirm"]).status_code == 409


def test_hidden_characters_in_names_are_marked_not_dropped(tools, client):
    """默默拿掉的話，結果列上的名字和實際寫入的不同（確認框用同一個記號）。"""
    name = "王\u200b小\u202e明\x1c\u3164"
    done, _ = _summarized(tools, client, _said("done", "已存 1 張"), _card(name))
    assert done["notes"] == ["✓ 已完成：存進通訊錄（王⍰小⍰明⍰⍰）。已存 1 張"]


def test_ordinary_emoji_and_name_variants_are_not_marked(tools, client):
    name = "葛\U000e0100 👨\u200d💻 ❤\ufe0f"
    done, _ = _summarized(tools, client, _said("done", "已存 1 張"), _card(name))
    assert "⍰" not in done["notes"][0] and name in done["notes"][0]


def test_long_history_is_trimmed_before_it_goes_back_to_the_page(tools, client):
    """工具頁到後端的 body 上限 256KB：回給頁面的歷史要先裁掉最舊的完整回合。"""
    old = [{"type": "message", "role": "user", "content": "舊" * 30_000},
           {"type": "message", "role": "assistant", "content": [{"type": "output_text", "text": "好"}]}]
    tools.turns = [[say("好")]]
    r = _post(client, history=old * 2, message="新的一句").json()
    assert len(json.dumps(r["history"], ensure_ascii=False).encode()) < 200_000
    assert r["history"][0]["role"] == "user" and r["history"][-2]["content"] == "新的一句"


def test_missing_photos_is_not_reported_as_bad_arguments(tools, client):
    """「參數不正確」是給模型修參數的；使用者要知道的是該附照片。"""
    tools.turns = [[call("aip_card_read_photos", {"file_ids": []})], [say("好")]]
    r = _post(client, history=[], message="讀").json()
    assert r["notes"] == ["沒有執行：讀名片照片。請先附上照片。"]


def test_unknown_line_does_not_say_it_twice(tools, client):
    done, _ = _summarized(tools, client, _said("unknown", "結果不明，請先查看資料有沒有更新"))
    assert done["notes"] == ["結果不明：存進通訊錄（王小明）。請先查看資料有沒有更新"]


# ---- 工具頁上次沒收到回應：續查是新請求，後端只能靠頁面帶的 lost 知道 ----


def _again(tools, client, reply, **resume_extra):
    """開單後（假設上一次續查的回應遺失），帶著 resume_extra 再查一次，平台回 reply。"""
    r = _ask(tools, client, call("aip_card_append", _card("王小明")))
    tools.tool_replies = [reply]
    tools.turns = [[say("好")]]
    return _post(client, history=r["history"], resume={**r["confirm"], **resume_extra}).json()


NOT_FINAL = [
    (403, {"error": "tools_disabled", "message": "平台工具目前停用中"}),
    (403, {"error": "item_not_enabled", "message": "公司沒有開通這個工具所屬的項目"}),
    (404, {"error": "unknown_tool", "message": "沒有這個工具"}),
    (409, {"error": "files_changed", "message": "帶的檔案跟開單時不同"}),
    EXPIRED,
]


@pytest.mark.parametrize("reply", NOT_FINAL, ids=lambda r: r[1]["error"])
def test_after_the_page_lost_an_answer_a_refusal_does_not_mean_not_done(tools, client, reply):
    done = _again(tools, client, reply, lost=True)
    assert done["reply"].startswith("不確定這個動作有沒有完成")
    assert done["notes"] == ["結果不明：存進通訊錄（王小明）。請先查看資料有沒有更新"]


@pytest.mark.parametrize("extra", [{}, {"lost": False}])
def test_without_a_lost_answer_the_platform_reason_is_told(tools, client, extra):
    done = _again(tools, client, NOT_FINAL[0], **extra)
    assert done["notes"] == ["沒有執行：存進通訊錄（王小明）。平台工具目前停用中"]


@pytest.mark.parametrize("reply,line", [
    ((200, {"ok": True, "data": {}, "summary": {"status": "done", "text": "已存 1 張"}}),
     "✓ 已完成：存進通訊錄（王小明）。已存 1 張"),
    ((200, {"ok": False, "error": {"code": "insufficient_points", "message": "點數不足"},
            "summary": {"status": "none", "text": "點數不足"}}), "沒有完成：存進通訊錄（王小明）。點數不足"),
    ((409, {"error": "content_changed", "message": "內容有變動"}), "沒有執行：存進通訊錄（王小明）。內容有變動"),
    ((409, {"error": "declined", "message": "使用者取消了"}), "已取消：存進通訊錄（王小明）（沒有執行）"),
])
def test_a_final_answer_is_shown_as_it_is_even_after_a_lost_one(tools, client, reply, line):
    assert _again(tools, client, reply, lost=True)["notes"] == [line]


def test_lost_and_busy_all_the_way_is_unknown(tools, client, naps):
    r = _ask(tools, client, call("aip_card_append"))
    tools.tool_replies = [BUSY] * 41
    done = _post(client, history=r["history"], resume={**r["confirm"], "lost": True}).json()
    assert done["reply"].startswith("不確定這個動作有沒有完成")


def test_claiming_lost_never_runs_anything_twice_or_without_approval(tools, client):
    """lost 是頁面給的：只能讓說法更保守，碰不到執行。"""
    r = _ask(tools, client, call("aip_card_append"))
    resume = {**r["confirm"], "lost": True}
    tools.turns = [[say("還沒確認")]]
    _post(client, history=r["history"], resume=resume)             # 沒按確認
    assert tools.ran == []
    tools.decide(r["confirm"]["confirm_id"], True)
    tools.turns = [[say("好")], [say("好")]]
    for _ in range(2):
        assert _post(client, history=r["history"], resume=resume).status_code == 200
    assert tools.ran == ["aip_card_append"]


@pytest.mark.parametrize("bad", ["true", 1, None])
def test_lost_must_be_a_boolean(tools, client, bad):
    r = _ask(tools, client, call("aip_card_append"))
    assert _post(client, history=r["history"], resume={**r["confirm"], "lost": bad}).status_code == 400
