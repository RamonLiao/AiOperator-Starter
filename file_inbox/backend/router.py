"""檔案收件匣：六支 API（上傳後的讀取與保存、列出、刪除）。檔案本身由瀏覽器經 window.aiop.upload 交給平台，這裡只收 file_id。
log 只記操作、mid、staffid、request_id，不記檔名、路徑、token。"""
import logging
import unicodedata

from fastapi import APIRouter, HTTPException, Request

from .platform_files import FILE_ID_RE, PlatformFiles

log = logging.getLogger("file_inbox")
router = APIRouter()

NAME_MAX = 255      # 與平台路徑單段上限相同；超過就明說，不悄悄截斷
PATH_MAX = 1024
# Cc 控制字元、Cf 格式字元（含雙向控制）、Cs 孤立代理字元、Zl／Zp 行與段落分隔：在檔名裡看不見卻會造成混淆
BAD_CATEGORIES = {"Cc", "Cf", "Cs", "Zl", "Zp"}


def _log_identity(request: Request, action: str) -> None:
    log.info(
        "%s mid=%s staffid=%s request_id=%s",
        action,
        request.headers.get("X-Aip-Mid"),
        request.headers.get("X-Aip-Staffid"),
        request.headers.get("X-Aip-Request-Id"),
    )


async def _json_body(request: Request) -> dict:
    try:
        body = await request.json()
    except ValueError:
        body = None
    if not isinstance(body, dict):
        raise HTTPException(400, "送出的內容格式不正確。請重新整理頁面後再試一次。")
    return body


def _file_id(value) -> str:
    # 只收平台發的代號格式；其餘一律在這裡擋下，不送給平台
    if not isinstance(value, str) or not FILE_ID_RE.fullmatch(value):
        raise HTTPException(400, "檔案代號不正確，請重新上傳。")
    return value


def _check_path(value) -> str:
    # 已保存檔案的完整路徑（來自清單）。只擋明顯不對的型別與長度，其餘規則由平台判斷，不在這裡複製一份
    if not isinstance(value, str) or not value or len(value) > PATH_MAX:
        raise HTTPException(400, "檔案路徑不正確，請重新整理頁面後再試一次。")
    return value


def _check_name(value) -> str:
    if not isinstance(value, str):
        raise HTTPException(400, "請輸入檔名。")
    name = value.strip()
    if not name:
        raise HTTPException(400, "請輸入檔名。")
    if len(name) > NAME_MAX:
        raise HTTPException(400, f"檔名最多 {NAME_MAX} 個字，請縮短後再試。")
    if "/" in name or "\\" in name or name in (".", ".."):
        raise HTTPException(400, "檔名不能包含 / 或 \\，也不能只有 . 或 ..，請修改後再試。")
    if any(unicodedata.category(ch) in BAD_CATEGORIES for ch in name):
        raise HTTPException(400, "檔名不能包含換行、跳格等控制字元，請改掉後再試。")
    return name


@router.post("/inspect")
async def inspect(request: Request):
    _log_identity(request, "inspect")
    file_id = _file_id((await _json_body(request)).get("file_id"))
    size, sha256 = await PlatformFiles(request).digest(file_id)
    return {"size": size, "sha256": sha256}


@router.post("/keep")
async def keep(request: Request):
    _log_identity(request, "keep")
    body = await _json_body(request)
    file_id = _file_id(body.get("file_id"))
    name = _check_name(body.get("name"))
    saved = await PlatformFiles(request).keep(file_id, name)
    return {"path": saved.get("path"), "size": saved.get("size"), "created_at": saved.get("created_at")}


@router.get("/files")
async def list_files(request: Request):
    _log_identity(request, "list_files")
    items = await PlatformFiles(request).list()
    return {"files": [{"path": i.get("path"), "size": i.get("size"), "created_at": i.get("created_at")} for i in items]}


@router.get("/pending")
async def pending(request: Request):
    _log_identity(request, "pending")
    items, truncated = await PlatformFiles(request).list_pending()
    keys = ("file_id", "name", "size", "created_at", "expires_at")
    return {"pending": [{k: i.get(k) for k in keys} for i in items if isinstance(i, dict)], "truncated": truncated}


@router.post("/discard")
async def discard(request: Request):
    _log_identity(request, "discard")
    file_id = _file_id((await _json_body(request)).get("file_id"))
    return {"deleted": await PlatformFiles(request).discard(file_id)}


@router.post("/remove")
async def remove(request: Request):
    _log_identity(request, "remove")
    path = _check_path((await _json_body(request)).get("path"))
    return {"deleted": await PlatformFiles(request).remove(path)}
