"""雲端硬碟資料夾：兩支 API。Google 權杖來自平台放的 X-Aip-Conn-google 標頭，不寫 log、不存、不回給前端。"""
import logging
import unicodedata

from fastapi import APIRouter, HTTPException, Request

from . import drive

log = logging.getLogger("drive_folders")
router = APIRouter()

NAME_MAX = 100
# Cc 控制字元、Cf 格式字元（含雙向控制）、Zl／Zp 行與段落分隔：這些在資料夾名稱裡看不見卻會造成混淆
# Cs 孤立代理字元：JSON 能收（"\ud800"），但送出時編不成 UTF-8，會變成 500
BAD_CATEGORIES = {"Cc", "Cf", "Cs", "Zl", "Zp"}
NEED_CONNECT = "請先連結 Google"


def _log_identity(request: Request, action: str) -> None:
    log.info(
        "%s mid=%s staffid=%s request_id=%s",
        action,
        request.headers.get("X-Aip-Mid"),
        request.headers.get("X-Aip-Staffid"),
        request.headers.get("X-Aip-Request-Id"),
    )


def _token(request: Request) -> str:
    # 平常平台在沒連結時就不會轉送請求；這裡再守一次，直接打後端也不會用空權杖呼叫 Google
    token = request.headers.get("X-Aip-Conn-google", "").strip()
    if not token:
        raise HTTPException(409, NEED_CONNECT)
    return token


def _check_name(value) -> str:
    if not isinstance(value, str):
        raise HTTPException(400, "請輸入資料夾名稱。")
    name = value.strip()
    if not name:
        raise HTTPException(400, "請輸入資料夾名稱。")
    if len(name) > NAME_MAX:
        raise HTTPException(400, f"資料夾名稱最多 {NAME_MAX} 個字，請縮短後再試。")
    if any(unicodedata.category(ch) in BAD_CATEGORIES for ch in name):
        raise HTTPException(400, "資料夾名稱不能包含換行、跳格等控制字元，請改掉後再試。")
    return name


async def _json_body(request: Request) -> dict:
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise HTTPException(400, "送出的內容格式不正確。請重新整理頁面後再試一次。")
    return body


@router.post("/folders")
async def create_folder(request: Request):
    _log_identity(request, "create_folder")
    token = _token(request)
    name = _check_name((await _json_body(request)).get("name"))
    try:
        return await drive.create_folder(token, name)
    except drive.DriveError as exc:
        raise HTTPException(exc.status, exc.detail) from None


@router.get("/folders")
async def list_folders(request: Request):
    _log_identity(request, "list_folders")
    token = _token(request)
    try:
        return {"folders": await drive.list_folders(token)}
    except drive.DriveError as exc:
        raise HTTPException(exc.status, exc.detail) from None
