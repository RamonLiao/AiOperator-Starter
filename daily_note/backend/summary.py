"""把一天的記事交給平台的 LLM 能力整理成條列摘要。不自帶金鑰：呼叫 ${AIP_CALLBACK_URL}/cap/llm，帶這次請求的回呼 token。"""
import logging
import os

import httpx
from fastapi import Request

log = logging.getLogger("daily_note")

PROMPT = "你是行政助理。把使用者的工作記事整理成 3 到 7 點的條列摘要，用繁體中文，每點一行、以「- 」開頭，不要加前言。"
# 3 到 7 點條列用不到太多字；固定上限，ops.yaml 的 cap_est_usd 依這個值估價
MAX_OUTPUT_TOKENS = 1000


class CapError(Exception):
    """平台能力回非 200 時丟出；code 取自回應的 error 欄。連線失敗或回應讀不懂用 code="unavailable"。"""

    def __init__(self, status: int, code: str):
        super().__init__(f"{status} {code}")
        self.status = status
        self.code = code


async def summarize(request: Request, text: str) -> str:
    base = os.environ.get("AIP_CALLBACK_URL", "").rstrip("/")
    token = request.headers.get("X-Aip-Callback-Token")
    if not base or not token:
        # 畫面只說「暫時無法使用」；維運要在 log 看到缺什麼（只印名稱，不印值）
        log.error("缺少 AIP_CALLBACK_URL 或這次請求的 X-Aip-Callback-Token，無法呼叫平台 LLM 能力")
        raise CapError(503, "unavailable")
    try:
        # 填了 cap_est_usd 的端點，平台代理最多等 150 秒；呼叫端逾時設得比它短，
        # 後端才能先回帶「可能已扣少量點數」說明的 504，不會被代理的 504 搶先
        async with httpx.AsyncClient(timeout=140) as client:
            resp = await client.post(
                base + "/cap/llm",
                headers={"X-Aip-Callback-Token": token},
                json={"input": text, "instructions": PROMPT, "max_output_tokens": MAX_OUTPUT_TOKENS},
            )
    except httpx.TimeoutException:
        # 等不到回應：平台可能已替送出的呼叫估價，畫面上不能說「不會扣點」
        raise CapError(504, "timeout") from None
    except httpx.ConnectError:
        # 連線沒建立＝請求沒送出，沒有費用
        raise CapError(503, "unavailable") from None
    except httpx.HTTPError:
        # 讀取中斷、通訊協定錯誤等：請求可能已送出，不能說「不會扣點」
        raise CapError(502, "no_result") from None
    if resp.status_code != 200:
        try:
            code = str(resp.json().get("error", "unknown"))
        except (ValueError, AttributeError):
            code = "unknown"
        raise CapError(resp.status_code, code)
    try:
        summary = resp.json()["output_text"].strip()
    except (ValueError, KeyError, AttributeError, TypeError):
        # 平台回 200 但讀不出摘要：能力費可能已發生
        raise CapError(502, "no_result") from None
    if not summary:
        # 200 但摘要是空字串或全空白：畫面會是空白，項目費照收，視同讀不出摘要
        raise CapError(502, "no_result")
    return summary
