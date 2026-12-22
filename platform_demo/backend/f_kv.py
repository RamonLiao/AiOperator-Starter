"""資料存放：個人設定（每人一份）與公司公告（全公司共用，只有公司管理員能改，用版本避免互相蓋掉）。"""
import re
from typing import NoReturn

from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .kv import KV, KVError

SETTING_KEY = "setting:default"
NOTICE_KEY = "notice:main"
TEXT_LIMIT = 500

# 版本是平台給的 ETag，原樣放進 If-Match；只收 "<字元>"（不含 " 與 *、不含空白與換行），擋標頭注入與 W/、*
_VERSION_RE = re.compile(r'"[\x21\x23-\x29\x2b-\x7e]{1,64}"')

UNCERTAIN = "無法確定這次儲存是否完成。請按「載入目前已存的內容」確認，再決定要不要重存。"
CONFLICT = "這份公告已被別人更新，請重新載入後再儲存。"
_MESSAGES = {
    "too_many_keys": (409, "資料筆數已達上限，無法再新增。請先刪除不用的資料，或聯絡管理員。"),
    "value_too_large": (413, "內容太大，無法儲存。請縮短後再試。"),
    "invalid_token": (503, "登入狀態已過期，請重新整理頁面後再操作一次。"),
    "busy": (503, "平台忙碌中。請稍後再試一次。"),
}


def raise_http(err: KVError, *, write: bool) -> NoReturn:
    """平台錯誤 → 中文說明；平台原文與代碼不轉出（version_conflict 的 reason 例外，前端靠它辨識）。"""
    if err.code == "version_conflict":
        raise HTTPException(409, {"reason": "version_conflict", "message": CONFLICT}) from None
    if err.code in _MESSAGES:
        status, text = _MESSAGES[err.code]
        raise HTTPException(status, text) from None
    if write and err.code in ("timeout", "platform_error"):
        # 5xx、斷線、逾時：平台可能已寫入，不能說失敗
        raise HTTPException(503, {"reason": "write_uncertain", "message": UNCERTAIN}) from None
    if err.code == "timeout":
        raise HTTPException(503, "讀取逾時。請稍後再試。") from None
    text = (
        "資料存放暫時無法使用，這次儲存可能沒有成功。請重新載入確認內容後再試。"
        if write
        else "資料存放暫時無法使用。請稍後再試，持續發生請聯絡管理員。"
    )
    raise HTTPException(503, text) from None


def to_text(value) -> str:
    """值 → 顯示用文字。新格式是 {"schema_version": 1, "text": ...}；舊格式是純字串，照舊讀；其他讀不懂就當空。"""
    if isinstance(value, str):
        return value
    if isinstance(value, dict) and isinstance(value.get("text"), str):
        return value["text"]
    return ""


def pack(text: str) -> dict:
    return {"schema_version": 1, "text": text}


def is_admin(request: Request) -> bool:
    """公司管理員：標頭值恰為 1 才算，其他（0、true、空、缺少）一律不是。平台不分管理員，改公司資料要靠這道檢查。"""
    return request.headers.get("X-Aip-Company-Admin") == "1"


@router.get("/setting")
async def get_setting(request: Request):
    log_identity(request, "get_setting")
    try:
        found = await KV(request, "staff").get(SETTING_KEY)
    except KVError as e:
        raise_http(e, write=False)
    return {"text": to_text(found[0]) if found else ""}


@router.put("/setting")
async def put_setting(request: Request):
    log_identity(request, "put_setting")
    body = await json_body(request, {"text"})
    text = clean_text(body.get("text"), "設定內容", TEXT_LIMIT, multiline=True)
    try:
        await KV(request, "staff").put(SETTING_KEY, pack(text))
    except KVError as e:
        raise_http(e, write=True)
    return {"ok": True}


@router.delete("/setting")
async def delete_setting(request: Request):
    log_identity(request, "delete_setting")
    try:
        await KV(request, "staff").delete(SETTING_KEY)
    except KVError as e:
        raise_http(e, write=True)
    return {"ok": True}


@router.get("/notice")
async def get_notice(request: Request):
    log_identity(request, "get_notice")
    try:
        found = await KV(request, "company").get(NOTICE_KEY)
    except KVError as e:
        raise_http(e, write=False)
    text, version = (to_text(found[0]), found[1] or None) if found else ("", None)
    return {"text": text, "version": version, "can_edit": is_admin(request)}


@router.put("/notice")
async def put_notice(request: Request):
    log_identity(request, "put_notice")
    if not is_admin(request):
        raise HTTPException(403, "只有公司管理員可以修改公告。請聯絡公司管理員。")
    body = await json_body(request, {"text", "version"})
    text = clean_text(body.get("text"), "公告內容", TEXT_LIMIT, multiline=True)
    if "version" not in body:
        raise HTTPException(400, "送出的內容不完整。請重新整理頁面後再試一次。")
    version = body["version"]
    if version is not None and not (isinstance(version, str) and _VERSION_RE.fullmatch(version)):
        raise HTTPException(400, "版本資訊不正確。請重新整理頁面後再試一次。")
    try:
        # version 是 null＝只在還沒有公告時建立；否則只在版本沒變時覆寫。兩人同時改，後存的拿到 409
        new_version = await KV(request, "company").put(
            NOTICE_KEY, pack(text), if_match=version, create=version is None
        )
    except KVError as e:
        raise_http(e, write=True)
    return {"text": text, "version": new_version, "can_edit": True}
