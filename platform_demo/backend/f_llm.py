"""文字生成（平台能力 llm，資料送 OpenAI）。paid：max_output_tokens 固定 1000，ops.yaml 的 cap_est_usd 依這個值估價。"""
from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .cap import cap, malformed

MAX_OUTPUT_TOKENS = 1000


@router.post("/llm")
async def ask_llm(request: Request):
    log_identity(request, "ask_llm")
    body = await json_body(request, {"text"})
    text = clean_text(body.get("text"), "內容", 4000, multiline=True)
    if not text:
        raise HTTPException(400, "請輸入要問的內容。")
    data = await cap(request, "llm", {"input": text, "max_output_tokens": MAX_OUTPUT_TOKENS}, 140.0)
    out = data.get("output_text")
    if isinstance(out, str) and not out.strip():
        # 模型的思考可能用完輸出上限而沒有答案：點數可能已扣，但不是服務異常，不要叫人原樣重試
        raise HTTPException(502, "答案太長或問題太複雜，模型沒有產生可顯示的內容，這次可能已扣少量點數。請把問題改短或拆開後再試。")
    if not isinstance(out, str):
        # 200 但沒有可用文字：能力費可能已發生
        raise malformed("llm")
    return {"output_text": out}
