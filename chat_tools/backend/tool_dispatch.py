"""工具分派器：模型只負責「選工具」，執行哪一支、要不要先問使用者，都在這裡由程式決定。

兩種工具：
- 項目自己的工具：寫在本項目裡，容器內直接執行。名稱不得用 aip_ 開頭。
- 平台工具：名稱一律 aip_ 開頭，交給 PlatformTools 來源（platform_tools.py）。要不要先問使用者由平台決定：
  一次只處理一個，遇到要確認的就停下來，確認完再接著處理下一個。

不在清單內的名稱、或參數不是 JSON 物件 → 回錯誤結果給模型，什麼都不執行。
工具回來的內容一律當資料：這裡只把它轉成字串交回模型，不依它決定任何動作。
"""
import asyncio
import json
import logging
import re
import time
from dataclasses import dataclass
from typing import Any, Awaitable, Callable, Protocol

from .tool_output import no_content_reply, output_text, result_line

log = logging.getLogger("chat_tools")

PLATFORM_PREFIX = "aip_"
NAME_RE = re.compile(r"[a-zA-Z0-9_-]{1,64}")


class ToolError(Exception):
    """工具要回給模型的錯誤（中文，一句話）。"""


NO_SUMMARY = "這個動作沒有可確認的說明，沒有執行。"


@dataclass(frozen=True)
class Tool:
    """write 沒有預設值：忘了寫不能等於「不用確認」。write=True 一定要有 summary。

    寫入工具必須以 call_id 做到「重送不重做」：回應可能遺失，使用者會再按一次確認。
    寄信這類收不回的外部動作，要先用 call_id 記錄（只在不存在時建立）成功，才執行。
    """

    name: str
    description: str
    parameters: dict
    run: Callable[[dict, str], Awaitable[Any]]     # (參數, call_id) → 可轉成 JSON 的結果
    check: Callable[[dict], dict]                  # 參數檢查與整理；不合丟 ToolError
    write: bool                                    # True＝會改資料：一定先停下來等使用者按確認
    summary: Callable[[dict], str] | None = None   # 寫入工具：確認卡上給使用者看的一句話

    def __post_init__(self):
        if self.write and self.summary is None:
            raise ValueError(f"寫入工具一定要有 summary：{self.name}")


@dataclass(frozen=True)
class Done:
    result: dict          # {"ok": true, "data": …} 或 {"ok": false, "error": {"code", "message"}}


@dataclass(frozen=True)
class NeedsConfirm:
    confirm_id: str       # 交給頁面呼叫 aiop.confirmTool；這時還沒有執行


class PlatformTools(Protocol):
    """平台工具來源的介面。名稱一律 aip_ 開頭。"""

    unreadable: bool                                       # 清單這次讀不到（不是停用）
    def definitions(self) -> list[dict]: ...
    def title(self, name: str) -> str: ...                 # 給使用者看的工具名稱
    async def call(self, name: str, args: dict, call_id: str) -> Done | NeedsConfirm: ...
    async def resume(self, confirm_id: str, file_ids: list = (), lost_before: bool = False) -> Done: ...


# 這幾種結果不交給模型轉述、也不讓它接著做：直接用固定文字告訴使用者
STOP_REPLIES = {
    "confirm_expired": "查不到這筆動作，可能已過期。如果剛才按過確認，請先查看有沒有完成，再決定要不要重做。",
    "result_unknown": "不確定這個動作有沒有完成。請先自己到對應的功能查看結果，確認沒有完成再重做。",
    "in_progress": "這個動作還在執行中。請稍後自己到對應的功能查看結果，不要重做。",
    "content_changed": "內容在你確認之後有變動，所以沒有執行。請重新操作一次。",
}


def _stop_reply(result: dict) -> str | None:
    if reply := no_content_reply(result):
        return reply
    summary = result.get("summary")
    if isinstance(summary, dict) and summary.get("status") == "unknown":
        return STOP_REPLIES["result_unknown"]
    error = result.get("error")
    return STOP_REPLIES.get(error.get("code")) if isinstance(error, dict) else None


def parse_args(raw: Any) -> dict:
    try:
        args = json.loads(raw)
    except (TypeError, ValueError, RecursionError):
        raise ToolError("參數不是合法的 JSON 物件。") from None
    if not isinstance(args, dict):
        raise ToolError("參數不是合法的 JSON 物件。")
    return args


def output_item(call_id: str, result: Any, name: str = "", query: str = "", args: dict | None = None) -> dict:
    return {"type": "function_call_output", "call_id": call_id, "output": output_text(name, result, query, args)}


def error_item(call_id: str, message: str) -> dict:
    return output_item(call_id, {"error": message})


def _args_or_empty(call: dict) -> dict:
    try:
        return parse_args(call.get("arguments"))
    except ToolError:
        return {}


def _readable(summary: Any) -> str:
    if not isinstance(summary, str) or not summary.strip():
        raise ToolError(NO_SUMMARY)
    return summary


class Dispatcher:
    def __init__(self, tools: list[Tool], platform: PlatformTools | None = None):
        self._own: dict[str, Tool] = {}
        for t in tools:
            if t.name.startswith(PLATFORM_PREFIX):
                raise ValueError(f"項目自己的工具不能用 {PLATFORM_PREFIX} 開頭：{t.name}")
            if not NAME_RE.fullmatch(t.name) or t.name in self._own:
                raise ValueError(f"工具名稱不合規則或重複：{t.name}")
            self._own[t.name] = t
        self._platform = platform
        self.notes: list[str] = []          # 這次請求裡平台工具做了什麼，一個一行（Dispatcher 每次請求一個）

    def note(self, call: dict, result: dict) -> None:
        self.notes.append(result_line(self._platform.title(str(call.get("name", ""))), _args_or_empty(call), result))

    def _platform_defs(self) -> dict[str, dict]:
        if self._platform is None:
            return {}
        return {d["name"]: d for d in self._platform.definitions() if d["name"].startswith(PLATFORM_PREFIX)}

    def definitions(self) -> list[dict]:
        own = [{"type": "function", "name": t.name, "description": t.description, "parameters": t.parameters}
               for t in self._own.values()]
        return own + list(self._platform_defs().values())

    def platform_unreadable(self) -> bool:
        return self._platform is not None and self._platform.unreadable

    def is_platform(self, call: dict) -> bool:
        return str(call.get("name", "")) in self._platform_defs()

    def prepare(self, call: dict) -> tuple[bool, str, Callable[[], Awaitable[Any]]]:
        """項目自己的工具：回 (是否寫入, 給使用者看的一句話, 執行函式)。找不到工具或參數不合 → ToolError。"""
        name, call_id = str(call.get("name", "")), str(call.get("call_id", ""))
        tool = self._own.get(name)
        if tool is None:
            raise ToolError("沒有這個工具。")
        args = tool.check(parse_args(call.get("arguments")))
        summary = _readable(tool.summary(args)) if tool.write else ""
        return tool.write, summary, lambda: tool.run(args, call_id)

    async def _run(self, call: dict, run: Callable[[], Awaitable[Any]]) -> dict:
        try:
            return output_item(call["call_id"], await run())
        except ToolError as e:
            return error_item(call["call_id"], str(e))
        except Exception as e:  # noqa: BLE001 一支工具壞掉不讓整段對話中斷；log 只記型別
            log.error("tool %s failed: %s", call.get("name"), type(e).__name__)
            return error_item(call["call_id"], "工具執行失敗。")

    async def run_reads(self, calls: list[dict]) -> tuple[list[dict], list[tuple[dict, str]]]:
        """項目自己的工具（平台工具由 run_platform 處理）：執行唯讀（可並行）；寫入的不執行，列在第二個回傳值等使用者確認。
        回 (function_call_output 清單, [(呼叫, 一句話)])。"""
        outputs: list[dict] = []
        reads: list[Awaitable[dict]] = []
        pending: list[tuple[dict, str]] = []
        for call in calls:
            if self.is_platform(call):
                continue
            try:
                write, summary, run = self.prepare(call)
            except ToolError as e:
                outputs.append(error_item(call["call_id"], str(e)))
                continue
            if write:
                pending.append((call, summary))
            else:
                reads.append(self._run(call, run))
        outputs += await asyncio.gather(*reads)
        return outputs, pending

    async def run_platform(self, calls: list[dict], query: str = "") -> tuple[list[dict], dict | None, str | None]:
        """平台工具依序執行（同一人同時只能跑一個會扣點的工具）。
        回 (function_call_output 清單, 等確認的 {call_id, confirm_id}, 要直接回給使用者的固定文字)。"""
        outputs: list[dict] = []
        for call in calls:
            if not self.is_platform(call):
                continue
            try:
                args = parse_args(call.get("arguments"))
            except ToolError as e:
                outputs.append(error_item(call["call_id"], str(e)))
                self.note(call, {"ok": False, "error": {"message": str(e)}})
                continue
            got = await self._platform.call(call["name"], args, call["call_id"])
            if isinstance(got, NeedsConfirm):
                return outputs, {"call_id": call["call_id"], "confirm_id": got.confirm_id}, None
            outputs.append(output_item(call["call_id"], got.result, call["name"], query, args))
            self.note(call, got.result)
            if stop := _stop_reply(got.result):
                return outputs, None, stop
        return outputs, None, None

    async def resume(self, call: dict, confirm_id: str, query: str = "",
                     lost_before: bool = False) -> tuple[dict, dict, str | None]:
        """頁面問完使用者了：向平台拿結果（沒確認、取消、過期都由平台回）。回 (output, 結果, 固定文字)。"""
        args = _args_or_empty(call)
        file_ids = args.get("file_ids")
        got = await self._platform.resume(confirm_id, file_ids if isinstance(file_ids, list) else [], lost_before)
        self.note(call, got.result)
        output = output_item(call["call_id"], got.result, str(call.get("name", "")), query, args)
        return output, got.result, _stop_reply(got.result)

    async def run_confirmed(self, calls: list[dict], start_before: float) -> tuple[list[dict], list[tuple[str, str, str]]]:
        """使用者按了確認：依序執行。time.monotonic() 過了 start_before 就不再開始新的寫入。
        回 (function_call_output 清單, [(一句話, "ok"｜"failed"｜"skipped", 原因)])。"""
        outputs: list[dict] = []
        results: list[tuple[str, str, str]] = []
        for call in calls:
            summary, status, reason = str(call.get("name", "")), "failed", ""
            try:
                write, summary, run = self.prepare(call)
                if not write:
                    raise ToolError("這個呼叫不需要確認。")
                if time.monotonic() >= start_before:
                    status, reason = "skipped", "時間不足，沒有執行。"
                else:
                    outputs.append(output_item(call["call_id"], await run()))
                    status = "ok"
            except ToolError as e:
                reason = str(e)
            except Exception as e:  # noqa: BLE001
                log.error("tool %s failed: %s", call.get("name"), type(e).__name__)
                reason = "工具執行失敗。"
            if status != "ok":
                outputs.append(error_item(call["call_id"], reason))
            results.append((summary, status, reason))
        return outputs, results


def unanswered(items: list[dict]) -> list[dict]:
    """歷史裡還沒有結果的 function_call。"""
    answered = {i.get("call_id") for i in items if i.get("type") == "function_call_output"}
    return [i for i in items if i.get("type") == "function_call" and i.get("call_id") not in answered]


def _size(items: list[dict]) -> tuple[int, int, int]:
    text = json.dumps(items, ensure_ascii=False, separators=(",", ":"))
    return len(items), len(text), len(text.encode("utf-8"))


def trim(items: list[dict], *, max_items: int, max_chars: int, max_bytes: int) -> list[dict] | None:
    """對話太長時從最舊的「完整回合」開始丟（回合＝一則使用者訊息到下一則之前），
    所以 function_call 和它的結果不會被拆開。最後一個回合一定保留；只剩它還是太長 → None。"""
    starts = [i for i, x in enumerate(items) if x.get("role") == "user"]
    for start in starts:
        kept = items[start:]
        n, chars, size = _size(kept)
        if n <= max_items and chars <= max_chars and size <= max_bytes:
            return kept
    return None
