"""把一天的記事交給 OpenAI 整理成條列摘要。平台不提供 LLM client，金鑰自帶（OPENAI_API_KEY）。"""
import logging
import os

import httpx

log = logging.getLogger("daily_note")

MODEL = "gpt-4o-mini"
URL = "https://api.openai.com/v1/chat/completions"
PROMPT = "你是行政助理。把使用者的工作記事整理成 3 到 7 點的條列摘要，用繁體中文，每點一行、以「- 」開頭，不要加前言。"


async def summarize(text: str) -> str:
    api_key = os.environ.get("OPENAI_API_KEY", "")
    if not api_key:
        # 畫面只說「暫時無法使用」；維運要在 log 看到缺哪個變數（只印名稱，不印值）
        log.error("缺少環境變數 OPENAI_API_KEY，無法整理摘要")
        raise RuntimeError("OPENAI_API_KEY 未設定")
    async with httpx.AsyncClient(timeout=30) as client:
        resp = await client.post(
            URL,
            headers={"Authorization": f"Bearer {api_key}"},
            json={
                "model": MODEL,
                "messages": [
                    {"role": "system", "content": PROMPT},
                    {"role": "user", "content": text},
                ],
            },
        )
    resp.raise_for_status()
    return resp.json()["choices"][0]["message"]["content"].strip()
