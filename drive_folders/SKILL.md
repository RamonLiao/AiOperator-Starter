---
name: drive_folders
description: 在使用者的 Google 雲端硬碟建立資料夾，並列出這個項目建立過的資料夾
---

# 雲端硬碟資料夾

## 做什麼

- 在使用者自己的 Google 雲端硬碟建立一個資料夾（放在「我的雲端硬碟」最上層）。
- 列出這個項目建立過的資料夾（最新的在前，最多 20 筆），每筆有名稱、建立時間與開啟網址。

這是「Google 連線」的最小示範：宣告 `conn` 與 `google_scopes`、從請求標頭拿 token、呼叫 Google API、把 Google 的錯誤翻成中文。

## 不做什麼

- 不改名、不刪除、不搬移資料夾；不分享給別人。
- 不讀取、列出使用者雲端硬碟裡其他既有檔案：範圍只有 `drive.file`，以授權的應用程式（AI 營運官平台）為單位，只能存取透過 AI 營運官建立、或使用者選給它的檔案。清單只列「本項目建立時加上標記的資料夾」（靠 `appProperties` 標記，不是範圍本身的隔離）。
- 不自己做 OAuth、不存 token：token 由平台依使用者的 Google 連線放進請求標頭。
- 不使用平台 KV 與平台能力（LLM 等）。

## 兩支 API

| 端點 | 類型 | 連線 | 資料流 |
|---|---|---|---|
| `POST /folders` | `write` | `gdrive` | 收 `{"name": "<名稱>"}`，呼叫 Google Drive 建立資料夾，回 `{id, name, url, created_at}` |
| `GET /folders` | `read` | `gdrive` | 向 Google Drive 查「本項目建立、未刪除的資料夾」，回 `{"folders": [{id, name, url, created_at}, ...]}` |

`ops.yaml` 的 `google_scopes: [drive.file]` 宣告要用的 Google 權限；兩個端點都帶 `conn: gdrive`，平台才會把 token 放進請求標頭 `X-Aip-Conn-google`。使用者沒連結 Google 時，平台直接回 409 `請先連結 Google`，請求不會送到後端；後端自己也檢查一次標頭，沒有就回同一句 409。

Drive 呼叫（`https://www.googleapis.com/drive/v3/files`）：

- 建立：`POST`，`fields=id,name,webViewLink,createdTime`，JSON 帶名稱、資料夾的 mimeType，以及 `appProperties: {"aip_item": "drive_folders"}` 作為「本項目建立」的標記。
- 列出：`GET`，`q` 是固定字串（資料夾、未刪除、有上面的標記），`orderBy=createdTime desc`、`pageSize=20`。`q` 不拼任何使用者輸入。

## 錯誤與狀態碼

回應一律是 `{"detail": "<中文原因與下一步>"}`；Google 回的內容不會原樣轉給前端（403 只讀錯誤原因欄位來分流，不回顯、不寫 log）。前端直接顯示 `detail`，不依賴狀態碼。

| 狀態 | 情況 |
|---|---|
| 400 | 名稱是空的、超過 100 字或含控制字元（含孤立的代理字元）；請求內容格式不對 |
| 409 | 兩種訊息：`請先連結 Google`（還沒連結）；`Google 授權已失效，請重新連結 Google 後再試`（Google 回 401：token 過期或被撤銷）。用 409 是因為平台全站的 401 代表「登入過期」，不能拿來表示 Google 授權失效 |
| 403 | Google 拒絕這次操作（多半是沒同意雲端硬碟權限）；只有原因不是下面兩類時才是這個 |
| 429 | Google 暫時限制呼叫次數（Google 回 429，或回 403 且原因是 `userRateLimitExceeded`、`rateLimitExceeded`、`dailyLimitExceeded`） |
| 507 | Google 雲端硬碟空間不足（Google 回 403 且原因是 `storageQuotaExceeded`），請清出空間 |
| 502 | Google 服務暫時無法使用（其他非 2xx、連線錯誤、讀不懂的回應） |
| 504 | Google 回應逾時 |

對 Google 的呼叫有逾時：每一段最多 10 秒（連線 5 秒），整次最多 20 秒，遠低於平台對一般請求的 60 秒上限。

## 資料存在哪

資料夾存在使用者自己的 Google 雲端硬碟；本項目不存任何資料。token 只在處理單次請求時放在記憶體，不寫 log、不存檔、不回給前端。

## 對外連線

只連 `https://www.googleapis.com`。宣告了 Google 類 `conn` 的項目，平台會自動放行 Google 主機，所以 `manifest.yaml` 不寫 `network.allow`；`env.example` 沒有任何變數。
