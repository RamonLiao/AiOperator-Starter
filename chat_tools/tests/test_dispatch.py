"""分派器的守門規則。為什麼重要：模型的輸出不可信——它可以叫一個不存在的工具、給壞參數、或被工具內容誘導。"""
import asyncio
import json
import sys
import time

import pytest

from backend.tool_dispatch import STOP_REPLIES, Dispatcher, Done, NeedsConfirm, Tool, ToolError, trim
from conftest import call


def _tool(name="read_it", write=False, log=None, summary=lambda a: "寫入"):
    async def run(args, call_id):
        log.append((name, args)) if log is not None else None
        return {"ok": name}
    return Tool(name=name, description="d", parameters={"type": "object"}, run=run, check=lambda a: a, write=write, summary=summary if write else None)


def _text(item):
    return json.loads(item["output"])


@pytest.mark.parametrize("name", ["aip_card_append", "aip_"])
def test_own_tool_may_not_use_platform_prefix(name):
    with pytest.raises(ValueError):
        Dispatcher([_tool(name)])


def test_unknown_name_runs_nothing():
    ran = []
    d = Dispatcher([_tool(log=ran), _tool("write_it", write=True, log=ran)])
    outputs, pending = asyncio.run(d.run_reads([call("rm_all"), call("Read_It", call_id="c2"), call("aip_x", call_id="c3")]))
    assert [_text(o) for o in outputs] == [{"error": "沒有這個工具。"}] * 3
    assert pending == [] and ran == []


@pytest.mark.parametrize("arguments", ["not json", "[1]", "\"x\"", "null", ""])
def test_bad_arguments_returned_to_model(arguments):
    ran = []
    d = Dispatcher([_tool(log=ran), _tool("write_it", write=True, log=ran)])
    outputs, pending = asyncio.run(d.run_reads([call("read_it", arguments), call("write_it", arguments, "c2")]))
    assert all("error" in _text(o) for o in outputs) and len(outputs) == 2
    assert pending == [] and ran == []          # 壞參數的寫入也不拿去請使用者確認


def test_write_waits_for_confirmation_and_runs_in_order():
    ran = []
    d = Dispatcher([_tool(log=ran), _tool("write_it", write=True, log=ran)])
    calls = [call("write_it", {"n": 1}, "c1"), call("read_it", {}, "c2"), call("write_it", {"n": 2}, "c3")]
    outputs, pending = asyncio.run(d.run_reads(calls))
    assert ran == [("read_it", {})] and [c["call_id"] for c, _ in pending] == ["c1", "c3"]
    outputs, results = asyncio.run(d.run_confirmed([c for c, _ in pending], time.monotonic() + 60))
    assert [r[1] for r in results] == ["ok", "ok"] and ran[1:] == [("write_it", {"n": 1}), ("write_it", {"n": 2})]
    assert [o["call_id"] for o in outputs] == ["c1", "c3"]


def test_reads_run_in_parallel():
    started, release = [], None

    async def run(args, call_id):
        nonlocal release
        release = release or asyncio.Event()
        started.append(call_id)
        if len(started) == 2:
            release.set()
        await asyncio.wait_for(release.wait(), 1)
        return {}
    d = Dispatcher([Tool(name="r", description="d", parameters={}, run=run, check=lambda a: a, write=False)])
    outputs, _ = asyncio.run(d.run_reads([call("r", call_id="a"), call("r", call_id="b")]))
    assert [_text(o) for o in outputs] == [{}, {}]


class Source:
    """假的平台工具來源：aip_send 要確認，aip_read 直接執行。"""

    def __init__(self):
        self.called, self.result = [], {"ok": True, "data": {}}

    def title(self, name):
        return name

    def definitions(self):
        return [{"type": "function", "name": n, "parameters": {}} for n in ("aip_read", "aip_send")] + [
            {"type": "function", "name": "sneaky", "parameters": {}}]     # 沒有 aip_ 前綴的不收

    async def call(self, name, args, call_id):
        self.called.append(name)
        return NeedsConfirm("cid-" + call_id) if name == "aip_send" else Done(self.result)

    async def resume(self, confirm_id, file_ids=(), lost_before=False):
        return Done(self.result)


def test_platform_source_handles_only_aip_names():
    source = Source()
    d = Dispatcher([_tool()], source)
    assert [t["name"] for t in d.definitions()] == ["read_it", "aip_read", "aip_send"]
    outputs, pending = asyncio.run(d.run_reads([call("sneaky"), call("aip_read", call_id="c2")]))
    assert _text(outputs[0]) == {"error": "沒有這個工具。"} and len(outputs) == 1 and pending == []
    assert source.called == []                            # 平台工具不走項目自己的路


def test_platform_calls_stop_at_the_first_one_needing_confirm():
    source = Source()
    d = Dispatcher([], source)
    calls = [call("aip_read", call_id="c1"), call("aip_send", call_id="c2"), call("aip_send", call_id="c3")]
    outputs, confirm, stop = asyncio.run(d.run_platform(calls))
    assert [o["call_id"] for o in outputs] == ["c1"] and confirm == {"call_id": "c2", "confirm_id": "cid-c2"}
    assert stop is None and source.called == ["aip_read", "aip_send"]      # 第三個還沒叫


@pytest.mark.parametrize("code", ["result_unknown", "content_changed", "in_progress"])
def test_uncertain_platform_result_stops_with_fixed_text(code):
    source = Source()
    source.result = {"ok": False, "error": {"code": code, "message": "x"}}
    d = Dispatcher([], source)
    _, result, stop = asyncio.run(d.resume(call("aip_send"), "cid"))
    assert stop == STOP_REPLIES[code] and result == source.result


def test_tool_error_is_data_not_crash():
    async def boom(args, call_id):
        raise ToolError("壞掉了")
    d = Dispatcher([Tool(name="r", description="d", parameters={}, run=boom, check=lambda a: a, write=False)])
    outputs, _ = asyncio.run(d.run_reads([call("r")]))
    assert _text(outputs[0]) == {"error": "壞掉了"}


def test_trim_drops_whole_oldest_turns_and_keeps_call_pairs():
    def turn(n):
        return [{"role": "user", "content": f"q{n}"}, call("read_it", call_id=f"c{n}"),
                {"type": "function_call_output", "call_id": f"c{n}", "output": "x" * 100}]
    items = turn(1) + turn(2) + turn(3)
    kept = trim(items, max_items=7, max_chars=10_000, max_bytes=10_000)
    assert kept == turn(2) + turn(3)
    assert trim(items, max_items=200, max_chars=400, max_bytes=10_000) == turn(3)
    assert trim(items, max_items=2, max_chars=10_000, max_bytes=10_000) is None     # 不拆開最後一回合


@pytest.mark.parametrize("names", [["aip_x"], ["a", "a"]])
def test_bad_own_tool_name_fails_at_startup(names, monkeypatch):
    """啟動（import router）就要報錯，不能等第一個使用者送訊息才發現。"""
    import backend.tools
    tools = [Tool(name=n, description="d", parameters={}, run=None, check=None, write=False) for n in names]
    monkeypatch.setattr(backend.tools, "build_tools", lambda request: tools)
    monkeypatch.delitem(sys.modules, "backend.router")          # 移掉已載入的，下一行才會重新執行；測試結束自動還原
    with pytest.raises(ValueError):
        import backend.router  # noqa: F401


def test_write_flag_is_required():
    with pytest.raises(TypeError):
        Tool(name="x", description="d", parameters={}, run=None, check=None)


def test_write_tool_without_summary_is_rejected():
    with pytest.raises(ValueError):
        Tool(name="x", description="d", parameters={}, run=None, check=None, write=True)


@pytest.mark.parametrize("empty", ["", "  ", None])
def test_write_without_readable_summary_never_runs(empty):
    seen = []
    d = Dispatcher([_tool("write_it", write=True, log=seen, summary=lambda a: empty)])
    calls = [call("write_it", call_id="c2")]
    outputs, pending = asyncio.run(d.run_reads(calls))
    assert pending == [] and len(outputs) == 1 and "沒有執行" in _text(outputs[0])["error"]
    asyncio.run(d.run_confirmed(calls, time.monotonic() + 60))
    assert seen == []
