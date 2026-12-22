"""地點搜尋（平台能力 places，資料送 Google）。paid：確認後才送。"""
from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .cap import cap, malformed


def _str(v) -> str:
    return v if isinstance(v, str) else ""


def _num(v):
    return v if isinstance(v, (int, float)) and not isinstance(v, bool) else None


@router.post("/places")
async def search_places(request: Request):
    log_identity(request, "search_places")
    body = await json_body(request, {"keyword", "location"})
    keyword = clean_text(body.get("keyword"), "要找的地點", 100)
    location = clean_text(body.get("location"), "地區", 200)
    if not keyword:
        raise HTTPException(400, "請輸入要找的地點，例如「咖啡店」。")
    if len(location) < 2:
        raise HTTPException(400, "地區至少 2 個字，例如「台北市」。")
    data = await cap(request, "places", {"keyword": keyword, "location": location, "count": 5}, 140.0)
    places = data.get("places")
    if not isinstance(places, list):
        raise malformed("places")
    out = []
    for p in places:
        if not isinstance(p, dict) or not isinstance(p.get("name"), str):
            raise malformed("places")
        # 只留畫面用得到的欄位；座標、place_id 不經過前端
        out.append({
            "name": p["name"],
            "address": _str(p.get("address")),
            "rating": _num(p.get("rating")),
            "review_count": _num(p.get("review_count")),
            "google_maps_url": _str(p.get("google_maps_url")),
        })
    return {"places": out}
