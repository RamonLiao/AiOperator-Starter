"""本項目自己的兩支工具：找記事（唯讀）、新增記事（寫入，要使用者確認）。記事存在平台 KV 的個人範圍。"""
import asyncio
import hashlib
from datetime import datetime, timezone

from fastapi import Request

from .platform import KVError, kv
from .tool_dispatch import Tool, ToolError

PREFIX = "note."
CONTENT_MAX = 500
LIST_MAX = 50
# 存記事失敗時平台回的 error → 給模型與使用者的說明（409 不只一種，只有 version_conflict 代表「已經存過」）
SAVE_ERRORS = {"too_many_keys": "記事已滿，無法再新增。", "busy": "平台忙碌中，沒有存成功，請稍後再試。"}


def _error_code(resp) -> str:
    try:
        return str(resp.json().get("error", ""))
    except (ValueError, AttributeError):
        return ""


def _check_search(args: dict) -> dict:
    keyword = args.get("keyword") or ""
    if set(args) - {"keyword"} or not isinstance(keyword, str) or len(keyword) > 100:
        raise ToolError("keyword 必須是 100 字以內的文字。")
    return {"keyword": keyword.strip()}


def _check_add(args: dict) -> dict:
    content = args.get("content")
    if set(args) - {"content"} or not isinstance(content, str) or not content.strip():
        raise ToolError("content 必須是非空的文字。")
    if len(content.strip()) > CONTENT_MAX:
        raise ToolError(f"記事最多 {CONTENT_MAX} 字。")
    return {"content": content.strip()}


def build_tools(request: Request) -> list[Tool]:
    async def search(args: dict, call_id: str) -> dict:
        try:
            resp = await kv(request, "GET", "/kv", params={"prefix": PREFIX})
            if resp.status_code != 200:
                raise KVError()
            keys = resp.json()["keys"][:LIST_MAX]
            found = await asyncio.gather(*[kv(request, "GET", f"/kv/{k}") for k in keys])
            notes = [r.json() for r in found if r.status_code == 200]
        except (KVError, KeyError, TypeError, ValueError):
            raise ToolError("讀不到記事，請稍後再試。") from None
        hit = [n for n in notes if args["keyword"].lower() in str(n.get("content", "")).lower()]
        hit.sort(key=lambda n: str(n.get("created_at", "")), reverse=True)
        return {"notes": hit[:10], "total": len(hit)}

    async def add(args: dict, call_id: str) -> dict:
        # key 由 call_id 決定＋只在不存在時建立：同一個確認重送兩次也只會存一筆
        key = PREFIX + hashlib.sha256(call_id.encode()).hexdigest()[:32]
        note = {"content": args["content"], "created_at": datetime.now(timezone.utc).isoformat(timespec="seconds")}
        try:
            resp = await kv(request, "PUT", f"/kv/{key}", json=note, headers={"If-None-Match": "*"})
        except KVError:
            raise ToolError("寫入結果不確定，請先查一下記事再決定要不要重做。") from None
        code = "" if resp.status_code == 204 else _error_code(resp)
        if resp.status_code != 204 and code != "version_conflict":     # version_conflict＝這個確認已經存過了
            raise ToolError(SAVE_ERRORS.get(code, "沒有存成功，請稍後再試。"))
        return {"saved": True, "content": args["content"]}

    return [
        Tool(name="notes_search", description="搜尋使用者的記事。keyword 留空字串代表全部，最新的在前。",
             parameters={"type": "object", "properties": {"keyword": {"type": "string"}}},
             run=search, check=_check_search, write=False),
        Tool(name="note_add", description="幫使用者新增一則記事。系統會先讓使用者按確認才寫入。",
             parameters={"type": "object", "properties": {"content": {"type": "string"}}, "required": ["content"]},
             run=add, check=_check_add, write=True, summary=lambda a: "新增記事：" + a["content"]),
    ]
