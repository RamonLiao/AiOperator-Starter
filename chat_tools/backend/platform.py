"""對平台的兩種回呼：llm 能力與 KV。都帶這次請求的 X-Aip-Callback-Token；本項目不自帶任何金鑰。

llm 失敗丟 HTTPException，訊息是中文、不含錯誤代碼、不轉出上游原文。
"""
import logging
import os
from typing import Any

import httpx
from fastapi import HTTPException, Request

log = logging.getLogger("chat_tools")

_MAYBE = "這次可能已扣少量點數"
_LLM_ERRORS = {
    "insufficient_points": (402, "點數不足，請先儲值後再試。"),
    "request_limit": (402, "這次對話的用量已達單次上限，請把問題拆小一點再問。"),
    "daily_limit": (402, "今天的平台用量已達每日上限，請明天再試，或聯絡管理員。"),
    "call_limit": (429, "這次的呼叫次數已用完，請稍後再試。"),
    "busy": (429, "目前使用人數較多，請稍後再試。"),
    "input_too_long": (400, "這段對話太長，請按「新對話」重新開始。"),
    "unavailable": (503, "服務暫時無法使用，請稍後再試。"),
    "timeout": (504, f"回應逾時，{_MAYBE}。請稍後再試。"),
}


def callback(request: Request) -> tuple[str, dict]:
    base = os.environ.get("AIP_CALLBACK_URL", "").rstrip("/")
    token = request.headers.get("X-Aip-Callback-Token", "")
    if not base or not token:
        log.error("callback unavailable")
        raise HTTPException(503, "平台連線暫時無法使用。請稍後再試。")
    return base, {"X-Aip-Callback-Token": token}


async def llm(request: Request, body: dict, timeout: float) -> dict:
    """POST ${AIP_CALLBACK_URL}/v1/capabilities/llm。回 {output_text, output, status, …}。"""
    base, headers = callback(request)
    try:
        async with httpx.AsyncClient(timeout=timeout) as client:
            resp = await client.post(f"{base}/v1/capabilities/llm", json=body, headers=headers)
    except httpx.TimeoutException:
        raise HTTPException(*_LLM_ERRORS["timeout"]) from None
    except httpx.HTTPError as exc:
        log.error("llm failed: %s", type(exc).__name__)
        raise HTTPException(502, f"服務暫時無法使用，{_MAYBE}。請稍後再試。") from None
    try:
        data = resp.json()
    except ValueError:
        data = None
    if resp.status_code != 200 or not isinstance(data, dict) or not isinstance(data.get("output"), list):
        code = str(data.get("error", "unknown")) if isinstance(data, dict) else "unknown"
        log.error("llm failed: status=%s code=%s", resp.status_code, code)
        raise HTTPException(*_LLM_ERRORS.get(code, (502, "服務暫時無法使用，請稍後再試。")))
    return data


class KVError(Exception):
    pass


async def kv(request: Request, method: str, path: str, **kwargs: Any) -> httpx.Response:
    base, headers = callback(request)
    headers.update(kwargs.pop("headers", {}))
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            resp = await client.request(method, f"{base}{path}", headers=headers, **kwargs)
    except httpx.HTTPError as exc:
        log.error("kv failed: %s", type(exc).__name__)
        raise KVError() from None
    return resp
