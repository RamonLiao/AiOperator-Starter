"""平台 KV 的薄封裝：經回呼讀寫，資料範圍（項目＋公司＋員工）由這次請求的 token 決定。"""
import os
from typing import Any
from urllib.parse import quote

import httpx
from fastapi import Request


class KVError(Exception):
    """平台回 4xx 時丟出；code 取自回應的 error 欄。5xx 與連線失敗用 code="platform_error"。"""

    def __init__(self, code: str):
        super().__init__(code)
        self.code = code


class KV:
    def __init__(self, request: Request):
        self._base = os.environ.get("AIP_CALLBACK_URL", "").rstrip("/")
        self._headers = {}
        token = request.headers.get("X-Aip-Callback-Token")
        if token:
            self._headers["X-Aip-Callback-Token"] = token

    async def _send(self, method: str, path: str, **kwargs) -> httpx.Response:
        if not self._base:
            raise KVError("platform_error")
        try:
            async with httpx.AsyncClient(timeout=10) as client:
                resp = await client.request(
                    method, self._base + path, headers=self._headers, **kwargs
                )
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

    async def get(self, key: str) -> Any | None:
        resp = await self._send("GET", f"/kv/{quote(key, safe=':')}")
        if resp.status_code == 404:
            return None
        self._raise_for_error(resp)
        return resp.json()

    async def put(self, key: str, value: Any) -> None:
        resp = await self._send("PUT", f"/kv/{quote(key, safe=':')}", json=value)
        self._raise_for_error(resp)

    async def delete(self, key: str) -> None:
        resp = await self._send("DELETE", f"/kv/{quote(key, safe=':')}")
        self._raise_for_error(resp)

    async def keys(self, prefix: str = "") -> list[str]:
        resp = await self._send("GET", "/kv", params={"prefix": prefix} if prefix else None)
        self._raise_for_error(resp)
        return resp.json()["keys"]
