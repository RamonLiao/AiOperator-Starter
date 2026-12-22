"""網頁搜尋（平台能力 search，資料送 Brave）。paid：確認後才送，只有平台回結果才收項目費。"""
from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .cap import cap, malformed


@router.post("/search")
async def web_search(request: Request):
    log_identity(request, "web_search")
    body = await json_body(request, {"q"})
    q = clean_text(body.get("q"), "搜尋關鍵字", 200)
    if not q:
        raise HTTPException(400, "請輸入搜尋關鍵字。")
    data = await cap(request, "search", {"q": q, "count": 5}, 140.0)
    hits = data.get("hits")
    if not isinstance(hits, list):
        raise malformed("search")
    out = []
    for h in hits:
        if not isinstance(h, dict) or not all(isinstance(h.get(k), str) for k in ("title", "url", "snippet")):
            raise malformed("search")
        out.append({"title": h["title"], "url": h["url"], "snippet": h["snippet"]})
    return {"hits": out}
