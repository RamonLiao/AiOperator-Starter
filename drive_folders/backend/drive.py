"""Google 雲端硬碟（Drive v3）的最小讀寫：建資料夾、列出本項目建過的資料夾。

權杖由平台放在請求標頭 X-Aip-Conn-google，只在這裡拿來組 Authorization，不 log、不存、不回給前端。
範圍是 drive.file：以授權的應用程式（AI 營運官平台）為單位，只能存取透過 AI 營運官建立、或使用者選給它的檔案，
碰不到雲端硬碟裡其他既有檔案（其他項目經平台建立的檔案也在這個範圍內）。清單只列「本項目建立時加上標記的資料夾」，
靠的是 appProperties 標記，不是範圍本身的隔離。Google 的回應內容不原樣轉出去，一律對應成固定的中文訊息。
"""
import asyncio
import logging
from urllib.parse import quote

import httpx

log = logging.getLogger("drive_folders")

FILES_URL = "https://www.googleapis.com/drive/v3/files"
FOLDER_MIME = "application/vnd.google-apps.folder"
# 用 appProperties 標記「本項目建的」；列出時只找有這個標記的資料夾
ITEM_PROP = {"aip_item": "drive_folders"}
# 固定字串，不拼任何使用者輸入（避免查詢字串注入）
LIST_QUERY = (
    f"mimeType = '{FOLDER_MIME}' and trashed = false "
    "and appProperties has { key='aip_item' and value='drive_folders' }"
)
LIST_PARAMS = {
    "q": LIST_QUERY,
    "orderBy": "createdTime desc",
    "pageSize": "20",
    "fields": "files(id,name,webViewLink,createdTime)",
}
CREATE_PARAMS = {"fields": "id,name,webViewLink,createdTime"}

# 平台對一般請求最多等 60 秒；這裡的總時限遠低於它，後端才能先回帶說明的錯誤
CONNECT_TIMEOUT = 5.0
IO_TIMEOUT = 10.0
TOTAL_TIMEOUT = 20.0


class DriveError(Exception):
    """對應成 (HTTP 狀態, 給使用者看的原因與下一步)。訊息裡不放 Google 回應的任何內容。"""

    def __init__(self, status: int, detail: str):
        super().__init__(f"{status}")
        self.status = status
        self.detail = detail


# Google 回的狀態 → (我們回的狀態, 訊息)。其餘非 2xx 與連線錯誤一律 502。
# 401 用 409：平台全站約定 /v1/* 的 401 是「登入過期」，Google 授權失效不能佔用它；與「請先連結 Google」同為 409，靠訊息區分
RATE_LIMITED = (429, "Google 暫時限制呼叫次數，請稍後再試")
STORAGE_FULL = (507, "Google 雲端硬碟空間不足，請清出空間後再試")
GOOGLE_ERRORS = {
    401: (409, "Google 授權已失效，請重新連結 Google 後再試"),
    403: (403, "Google 拒絕這次操作，請確認已同意雲端硬碟權限"),
    429: RATE_LIMITED,
}
# 403 要看原因才分得出來：Drive v3 把限流與空間不足也放在 403。只拿 error.errors[0].reason 跟下面固定清單比對，
# 不回顯、不 log Google 的任何內容；讀不出來就當一般 403
RATE_LIMIT_REASONS = frozenset({"userRateLimitExceeded", "rateLimitExceeded", "dailyLimitExceeded"})
STORAGE_REASON = "storageQuotaExceeded"
UNAVAILABLE = (502, "Google 服務暫時無法使用，請稍後再試")
TIMEOUT = (504, "Google 回應逾時，請稍後再試")


def _fail(pair: tuple[int, str]) -> DriveError:
    return DriveError(*pair)


def _forbidden_reason(resp: httpx.Response) -> str | None:
    """403 的 error.errors[0].reason；結構不對、不是 JSON 都回 None。只供比對固定清單。"""
    try:
        reason = resp.json()["error"]["errors"][0]["reason"]
    except (ValueError, KeyError, IndexError, TypeError):
        return None
    return reason if isinstance(reason, str) else None


def _classify(resp: httpx.Response) -> tuple[int, str]:
    if resp.status_code == 403:
        reason = _forbidden_reason(resp)
        if reason in RATE_LIMIT_REASONS:
            return RATE_LIMITED
        if reason == STORAGE_REASON:
            return STORAGE_FULL
    return GOOGLE_ERRORS[resp.status_code]


async def _call(token: str, method: str, **kwargs) -> dict:
    headers = {"Authorization": f"Bearer {token}"}
    try:
        async with asyncio.timeout(TOTAL_TIMEOUT):
            async with httpx.AsyncClient(
                timeout=httpx.Timeout(IO_TIMEOUT, connect=CONNECT_TIMEOUT)
            ) as client:
                resp = await client.request(method, FILES_URL, headers=headers, **kwargs)
    except (httpx.TimeoutException, TimeoutError):
        log.error("google drive timeout")
        raise _fail(TIMEOUT) from None
    except httpx.HTTPError as exc:  # 例外文字可能帶網址，只記類別
        log.error("google drive connect failed: %s", type(exc).__name__)
        raise _fail(UNAVAILABLE) from None
    if resp.status_code in GOOGLE_ERRORS:
        log.error("google drive status=%s", resp.status_code)
        raise _fail(_classify(resp))
    if not 200 <= resp.status_code < 300:
        log.error("google drive status=%s", resp.status_code)
        raise _fail(UNAVAILABLE)
    try:
        data = resp.json()
    except ValueError:
        data = None
    if not isinstance(data, dict):
        log.error("google drive response is not a JSON object")
        raise _fail(UNAVAILABLE)
    return data


def _folder(raw) -> dict | None:
    """Google 的檔案物件 → 回給前端的欄位；缺 id 的視為壞資料。"""
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not raw["id"]:
        return None
    fid = raw["id"]
    name = raw.get("name")
    link = raw.get("webViewLink")
    created = raw.get("createdTime")
    return {
        "id": fid,
        "name": name if isinstance(name, str) else "",
        "url": link if isinstance(link, str) and link else "https://drive.google.com/drive/folders/" + quote(fid, safe=""),
        "created_at": created if isinstance(created, str) else "",
    }


async def create_folder(token: str, name: str) -> dict:
    body = {"name": name, "mimeType": FOLDER_MIME, "appProperties": ITEM_PROP}
    data = await _call(token, "POST", params=CREATE_PARAMS, json=body)
    folder = _folder(data)
    if folder is None:
        log.error("google drive create: response has no id")
        raise _fail(UNAVAILABLE)
    return folder


async def list_folders(token: str) -> list[dict]:
    data = await _call(token, "GET", params=LIST_PARAMS)
    files = data.get("files")
    if not isinstance(files, list):
        log.error("google drive list: response has no files")
        raise _fail(UNAVAILABLE)
    return [f for f in (_folder(raw) for raw in files) if f is not None]
