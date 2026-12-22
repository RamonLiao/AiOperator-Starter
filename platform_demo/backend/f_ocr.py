"""圖片文字辨識（平台能力 ocr，資料送 OpenAI）。一次一張，deidentify 固定 true（先遮罩身分證字號、手機、Email）。
圖片與辨識結果是使用者內容，不寫 log、不存。"""
import base64
import binascii

from fastapi import HTTPException, Request

from .base import json_body, log_identity, router
from .cap import cap, malformed

MAX_B64 = 240_000  # 前端縮圖的上限，也是 256 KB 請求上限內的安全值
MIMES = {"image/jpeg", "image/png"}
BAD_IMAGE = "圖片格式不正確。請重新選擇一張 JPEG 或 PNG 圖片。"


@router.post("/ocr")
async def read_text(request: Request):
    log_identity(request, "read_text")
    body = await json_body(request, {"b64", "mime"})
    b64, mime = body.get("b64"), body.get("mime")
    if not isinstance(b64, str) or not isinstance(mime, str) or mime not in MIMES:  # 先查型別：陣列、物件不能拿去查集合
        raise HTTPException(400, BAD_IMAGE)
    if not b64 or len(b64) > MAX_B64:
        raise HTTPException(400, "圖片仍然太大，請裁切後再試。")
    try:
        base64.b64decode(b64, validate=True)  # 不可含換行或非 base64 字元（平台也不收）
    except (binascii.Error, ValueError):
        raise HTTPException(400, BAD_IMAGE) from None
    data = await cap(request, "ocr", {"images": [{"b64": b64, "mime": mime}], "deidentify": True}, 140.0)
    pages = data.get("pages")
    if not isinstance(pages, list) or not pages or not all(isinstance(p, dict) and isinstance(p.get("text"), str) for p in pages):
        raise malformed("ocr")
    return {"text": "\n".join(p["text"] for p in pages)}
