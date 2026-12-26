"""平台工具（名稱 aip_ 開頭）：向平台列清單、呼叫、確認後接著跑。manifest.yaml 要宣告 platform_tools。

改資料、寄信、扣點的工具分兩步：call() 只開一張確認單（NeedsConfirm），不會執行；
頁面用 aiop.confirmTool 請使用者確認後，resume() 帶同一個 confirm_id 執行一次。
有沒有確認一律以平台的回應為準，不看頁面傳來的說法。重送同一個 confirm_id 只會拿到同一份結果。
"""
import asyncio
import json
import logging
import re
import time

import httpx
from fastapi import HTTPException, Request

from .platform import callback
from .tool_dispatch import Done, NeedsConfirm

log = logging.getLogger("chat_tools")

POLL_SEC = 3             # 回「執行中」時隔幾秒重查
POLL_MAX = 40            # 最多重查幾次
KEEP = ("type", "name", "description", "parameters")   # 只有這四欄能放進 llm 的 tools
PHOTO_MAX = 5            # 一次最多讀幾張（容器只有 256MB 記憶體）
PHOTO_BYTES = 10_000_000        # 單張上限
PHOTO_TOTAL_BYTES = 30_000_000  # 一次合計上限
RETRY = ("in_progress", "busy", "unavailable")            # 還沒有結果，隔幾秒用同一個編號再查
NOT_RUN = ("declined", "not_confirmed", "content_changed")  # 平台明說沒有執行，是最後結果
FILE_ID_RE = re.compile(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}")


def failed(code: str, message: str) -> Done:
    return Done({"ok": False, "error": {"code": code, "message": message}})


UNKNOWN = failed("result_unknown", "不確定有沒有完成。")
NO_PHOTOS = failed("files_unavailable", "照片讀不到或超過限制（一次最多 5 張、單張 10MB、合計 30MB），請重新附上照片。")


class HttpPlatformTools:
    def __init__(self, request: Request, deadline: float, tools: list[dict]):
        self._request, self._deadline, self._tools = request, deadline, {t["name"]: t for t in tools}
        self.unreadable = False      # 清單這次讀不到（不是停用）：等待確認的動作不能因此丟掉

    @classmethod
    async def load(cls, request: Request, deadline: float) -> "HttpPlatformTools":
        """讀這次請求能用的清單。讀不到就當作沒有平台工具，對話照常。"""
        self = cls(request, deadline, [])
        try:
            resp = await self._send("GET", "/v1/tools")
            tools = resp.json()["tools"] if resp.status_code == 200 else []
            self._tools = {t["name"]: t for t in tools}
            if resp.status_code != 200:
                log.warning("tools list: status=%s", resp.status_code)
                self.unreadable = resp.status_code != 403      # 403＝停用或沒宣告，是確定的答案
        except (httpx.HTTPError, HTTPException, ValueError, KeyError, TypeError) as e:
            log.warning("tools list failed: %s", type(e).__name__)
            self.unreadable = True
        return self

    def definitions(self) -> list[dict]:
        return [{k: t[k] for k in KEEP} for t in self._tools.values()]

    def title(self, name: str) -> str:
        return str(self._tools.get(name, {}).get("title") or "平台工具")

    async def _send(self, method: str, path: str, **kwargs) -> httpx.Response:
        base, headers = callback(self._request)
        timeout = max(1.0, self._deadline - time.monotonic())
        async with httpx.AsyncClient(timeout=timeout) as client:
            return await client.request(method, base + path, headers=headers, **kwargs)

    async def _photos(self, file_ids: list) -> list[tuple] | None:
        """模型給的是頁面上傳後拿到的 file_id：向平台讀回內容。讀不到或超過上限回 None。
        邊收邊算，超過就中斷：容器只有 256MB，不能整個收完才丟掉。"""
        if not 1 <= len(file_ids) <= PHOTO_MAX or not all(isinstance(i, str) and FILE_ID_RE.fullmatch(i) for i in file_ids):
            return None
        base, headers = callback(self._request)
        out, total = [], 0
        try:
            async with httpx.AsyncClient(timeout=max(1.0, self._deadline - time.monotonic())) as client:
                for file_id in file_ids:
                    limit = min(PHOTO_BYTES, PHOTO_TOTAL_BYTES - total)
                    async with client.stream("GET", base + "/files/content", params={"file_id": file_id},
                                             headers=headers) as resp:
                        declared = resp.headers.get("content-length", "")
                        if resp.status_code != 200 or (declared.isdigit() and int(declared) > limit):
                            return None
                        data = bytearray()
                        async for chunk in resp.aiter_bytes():
                            data += chunk
                            if len(data) > limit:
                                return None
                    total += len(data)
                    out.append(("files", (f"{file_id}.jpg", bytes(data), resp.headers.get("content-type", "image/jpeg"))))
        except httpx.HTTPError:
            return None
        return out

    async def _post(self, body: dict, photos: list) -> tuple[int, dict] | None:
        """回 (狀態碼, 回應)；None＝沒拿到看得懂的回應。帶檔案的工具用 multipart，兩次要帶同一批檔案。"""
        if photos:
            data = {k: v if isinstance(v, str) else json.dumps(v, ensure_ascii=False) for k, v in body.items()}
            kwargs = {"data": data, "files": photos}
        else:
            kwargs = {"json": body}
        try:
            resp = await self._send("POST", "/v1/tools/call", **kwargs)
            got = resp.json()
        except (httpx.HTTPError, ValueError):
            return None
        return (resp.status_code, got) if isinstance(got, dict) else None

    @staticmethod
    def _done(status: int, got: dict) -> Done:
        """成功與工具自己的失敗原樣往下傳；入口層的錯誤（{"error": 代碼, "message": 中文}）整理成同一個形狀。"""
        if status == 200 and "ok" in got:
            return Done(got)
        return failed(str(got.get("error", "unknown")), str(got.get("message") or "工具暫時無法使用"))

    async def call(self, name: str, args: dict, call_id: str) -> Done | NeedsConfirm:
        photos = []
        if self._tools.get(name, {}).get("input") == "files":
            file_ids = args.get("file_ids")
            if not isinstance(file_ids, list) or not file_ids:
                return failed("files_unavailable", "請先附上照片。")   # 不用 invalid_args：那個只顯示「參數不正確」
            photos = await self._photos(file_ids)
            if photos is None:
                return NO_PHOTOS
        got = await self._post({"name": name, "args": args}, photos)
        if got is None:
            return failed("unavailable", "工具暫時無法使用。")
        if got[1].get("confirm_required") is True:
            return NeedsConfirm(str(got[1].get("confirm_id", "")))
        return self._done(*got)

    async def resume(self, confirm_id: str, file_ids: list = (), lost_before: bool = False) -> Done:
        """執行已確認的單。忙碌、執行中或回應沒收到就用同一個編號重查，不會重做。

        只要有一次沒收到回應或收到 in_progress，這個動作就可能已經做了：之後除非拿到最後結果，
        一律回「結果不明」，不能說沒有執行（使用者聽到沒執行就會重做一次）。
        lost_before：工具頁先前那次續查沒收到回應，從「可能做了」開始。它只影響怎麼說，不影響執不執行。
        """
        photos = await self._photos(list(file_ids)) if file_ids else []
        if photos is None:
            return UNKNOWN      # 先前那次兌換可能已經做了：不能說沒執行、也不能請使用者重新附上再做一次
        maybe_ran = lost_before
        for attempt in range(POLL_MAX + 1):
            got = await self._post({"confirm_id": confirm_id}, photos)
            code = got[1].get("error") if got else None
            code = code if isinstance(code, str) else None
            lost = got is None or (got[0] >= 500 and code != "unavailable")
            if not lost and code not in RETRY:
                final = (got[0] == 200 and "ok" in got[1]) or code in NOT_RUN
                return self._done(*got) if final or not maybe_ran else UNKNOWN
            maybe_ran = maybe_ran or lost or code == "in_progress"
            if attempt == POLL_MAX or self._deadline - time.monotonic() <= POLL_SEC * 2:
                break
            await asyncio.sleep(POLL_SEC)
        if not lost and code == "in_progress":
            return failed("in_progress", "這個動作還在執行中。")
        return UNKNOWN if maybe_ran else self._done(*got)       # 一直忙碌：平台明說還沒開始
