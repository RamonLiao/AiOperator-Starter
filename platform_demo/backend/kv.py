"""平台 KV 的薄封裝：經回呼讀寫，資料範圍（項目＋公司＋員工）由這次請求的 token 決定。

scope="staff" 是個人、"company" 是公司。get 回 (值, ETag 原字串)；put 可帶條件（If-Match／If-None-Match）。
"""
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import Request

from .base import callback


class KVError(Exception):
    """code 取自平台回應的 error 欄；5xx 與連線失敗是 platform_error，逾時是 timeout（寫入時可能已完成）。"""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class KV:
    def __init__(self, request: Request, scope: str):
        if scope not in ("staff", "company"):
            raise ValueError("scope 只能是 staff 或 company")
        self._base, self._headers = callback(request)
        self._params = {"scope": "company"} if scope == "company" else {}

    async def _send(self, method: str, key: str, **kwargs) -> httpx.Response:
        headers = {**self._headers, **kwargs.pop("headers", {})}
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                resp = await client.request(
                    method,
                    f"{self._base}/kv/{quote(key, safe=':')}",
                    params=self._params or None,
                    headers=headers,
                    **kwargs,
                )
        except httpx.TimeoutException:
            raise KVError("timeout") from None
        except httpx.HTTPError:
            raise KVError("platform_error") from None
        if resp.status_code >= 500:
            raise KVError("platform_error")
        return resp

    @staticmethod
    def _raise_for_error(resp: httpx.Response) -> None:
        if resp.status_code < 400:
            return
        try:
            code = resp.json().get("error", "unknown")
        except (ValueError, AttributeError):
            code = "unknown"
        raise KVError(str(code))

    async def get(self, key: str) -> tuple[Any, str] | None:
        resp = await self._send("GET", key)
        if resp.status_code == 404:
            return None
        self._raise_for_error(resp)
        try:
            return resp.json(), resp.headers.get("ETag", "")
        except ValueError:
            raise KVError("platform_error") from None

    async def put(self, key: str, value: Any, *, if_match: str | None = None, create: bool = False) -> str:
        """寫入並回傳新的 ETag。if_match 帶版本＝只在版本相符時寫；create=True＝只在不存在時建立；都不帶＝後寫蓋前寫。"""
        if if_match is not None and create:
            raise ValueError("if_match 與 create 不能同時使用")
        cond = {}
        if if_match is not None:
            cond["If-Match"] = if_match
        if create:
            cond["If-None-Match"] = "*"
        resp = await self._send("PUT", key, json=value, headers=cond)
        self._raise_for_error(resp)
        etag = resp.headers.get("ETag", "")
        if not etag:
            raise KVError("platform_error")
        return etag

    async def delete(self, key: str) -> None:
        resp = await self._send("DELETE", key)
        self._raise_for_error(resp)
