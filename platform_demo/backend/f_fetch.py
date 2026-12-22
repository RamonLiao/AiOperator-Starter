"""網頁抓取（平台能力 fetch）。這個能力本身不收費，只收項目費；ops.yaml 不填 cap_est_usd，平台只等 60 秒，所以逾時用 50 秒。"""
from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .cap import cap, malformed


@router.post("/fetch")
async def fetch_page(request: Request):
    log_identity(request, "fetch_page")
    body = await json_body(request, {"url"})
    url = clean_text(body.get("url"), "網址", 2048)
    if not url.startswith(("http://", "https://")):
        raise HTTPException(400, "網址要以 http:// 或 https:// 開頭。請改成完整網址後再試。")
    data = await cap(request, "fetch", {"url": url}, 50.0)
    text, final_url, status = data.get("text"), data.get("final_url"), data.get("status")
    if not isinstance(text, str) or not isinstance(final_url, str) or not isinstance(status, int) or isinstance(status, bool):
        raise malformed("fetch")
    content_type = data.get("content_type")
    # 抓回的文字原樣回傳（可能含 HTML），前端一律當純文字顯示
    return {"final_url": final_url, "status": status, "content_type": content_type if isinstance(content_type, str) else "", "text": text}
