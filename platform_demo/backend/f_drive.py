"""Google 雲端硬碟：列出、建立「本項目標記過的」資料夾。

權限是 drive.file：以整個平台為單位（其他項目經平台建立的檔案也碰得到），標記只用來過濾清單，不是安全隔離。
標記值與查詢字串都是常數 platform_demo，不拼任何使用者輸入。
"""
from urllib.parse import quote

from fastapi import HTTPException, Request

from .base import clean_text, json_body, log_identity, router
from .google_api import bad_reply, google_call, google_token

FILES_URL = "https://www.googleapis.com/drive/v3/files"
FOLDER_MIME = "application/vnd.google-apps.folder"
MARK = "platform_demo"
ITEM_PROP = {"aip_item": MARK}
LIST_QUERY = (
    f"mimeType = '{FOLDER_MIME}' and trashed = false "
    "and appProperties has { key='aip_item' and value='" + MARK + "' }"
)
FIELDS = "id,name,webViewLink,createdTime"
NAME_LIMIT = 100
MAYBE_CREATED = "Google 沒有明確回應，這個資料夾可能已經建立。請先重新整理清單確認，再決定要不要重建。"


def shape(raw) -> dict | None:
    """Google 的檔案物件 → 回給前端的 {name, url, created_at}；缺 id 的視為壞資料。id 不外傳。"""
    if not isinstance(raw, dict) or not isinstance(raw.get("id"), str) or not raw["id"]:
        return None
    link, name, created = raw.get("webViewLink"), raw.get("name"), raw.get("createdTime")
    ok = isinstance(link, str) and link.startswith("https://drive.google.com/")
    return {
        "name": name if isinstance(name, str) else "",
        "url": link if ok else "https://drive.google.com/drive/folders/" + quote(raw["id"], safe=""),
        "created_at": created if isinstance(created, str) else "",
    }


@router.get("/folders")
async def list_folders(request: Request):
    log_identity(request, "list_folders")
    token = google_token(request)
    data = await google_call(
        token, "GET", FILES_URL,
        params={"q": LIST_QUERY, "orderBy": "createdTime desc", "pageSize": "20", "fields": f"files({FIELDS})"},
    )
    files = data.get("files")
    if not isinstance(files, list):
        raise bad_reply()
    return {"folders": [f for f in map(shape, files) if f is not None]}


@router.post("/folders")
async def create_folder(request: Request):
    log_identity(request, "create_folder")  # 不記資料夾名稱
    token = google_token(request)
    body = await json_body(request, {"name"})
    name = clean_text(body.get("name"), "資料夾名稱", NAME_LIMIT)
    if not name:
        raise HTTPException(400, "請輸入資料夾名稱。")
    # 建立沒有去重：只送一次，逾時或 5xx 時可能已建立，不自動重送
    data = await google_call(
        token, "POST", FILES_URL, uncertain=MAYBE_CREATED, params={"fields": FIELDS},
        json={"name": name, "mimeType": FOLDER_MIME, "appProperties": ITEM_PROP},
    )
    folder = shape(data)
    if folder is None:
        raise bad_reply(MAYBE_CREATED)
    return folder
