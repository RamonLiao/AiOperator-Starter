---
name: file_inbox
description: 上傳大檔（最大 50 MB）給後端檢查大小與雜湊，再保存到平台的檔案區；列出還沒保存的檔案與已保存的檔案，並可刪除
---

# 檔案收件匣

## 做什麼

- 使用者選一個檔案（最大 50 MB，1 MB＝1048576 位元組），頁面用 `window.aiop.upload` 交給平台，過程顯示進度。
- 平台回傳 `file_id`；頁面呼叫自己的後端，後端用 `file_id` 向平台串流讀回檔案，算出大小與 sha256 回給頁面。
- 使用者按「保存」，後端請平台把暫存檔轉成長期檔案（不重傳）；清單列出已保存的檔案。
- 離開頁面再回來，`file_id` 就沒了：開頁時後端向平台列出本人還沒保存的暫存檔，使用者可以從清單「保存」或「刪除」。
- 已保存的檔案與未保存的檔案都能刪除；刪除前頁面用頁內的「確定刪除／取消」確認（沙箱裡沒有 `confirm`）。

這是「大檔上傳與檔案存放」的最小示範：頁面端 `aiop.upload`、後端串流讀取、保存、列出、刪除。

## 不做什麼

- 不解析、不預覽、不掃毒檔案內容；平台也不掃毒、不限檔案類型。要處理內容（例如 PDF、Excel）的項目請自行驗證格式。
- 不提供下載給使用者。
- 不扣點，不用 KV 與平台能力。

## 六支 API

| 端點 | 類型 | 資料流 |
|---|---|---|
| `POST /inspect` | `write` | 收 `{"file_id": "<代號>"}`，向平台 `GET /files/content?file_id=…` 串流讀檔，回 `{size, sha256}` |
| `POST /keep` | `write` | 收 `{"file_id", "name"}`，向平台 `POST /files/keep`（`scope: staff`、`mode: add`，同名已存在回 409），回 `{path, size, created_at}` |
| `GET /files` | `read` | 向平台 `GET /files?scope=staff` 列出本人保存的檔案，回 `{"files": [{path, size, created_at}]}` |
| `GET /pending` | `read` | 向平台 `GET /files/temp` 列出本人還沒保存、未到期的暫存檔（新到舊，最多 200 筆），回 `{"pending": [{file_id, name, size, created_at, expires_at}], "truncated"}` |
| `POST /discard` | `write` | 收 `{"file_id"}`，向平台 `DELETE /files/content?file_id=…` 刪除暫存檔（只帶 `file_id`：對已保存的檔案平台回 400，不會誤刪），回 `{"deleted": n}` |
| `POST /remove` | `write` | 收 `{"path"}`，向平台 `DELETE /files/content?scope=staff&path=…` 刪除已保存的檔案（整條路徑），回 `{"deleted": n}` |

檔案本身不經過這幾支 API：瀏覽器用 `window.aiop.upload` 交給平台（平台的請求內容上限 256KB 不適用），後端只看到 `file_id`。

## 容器的限制

- 記憶體 256MB、`/tmp` 只有 64MB（不可執行）：讀檔一律串流，一次只握一個 64KB 的區塊，邊讀邊算，不整檔讀進記憶體、不寫 `/tmp`。測試會串流 128 MiB 確認記憶體尖峰遠小於檔案。
- 平台回呼：`${AIP_CALLBACK_URL}/files…`，帶這次請求的 `X-Aip-Callback-Token`；身分與範圍（項目、公司、員工）由 token 決定，後端不用也不能指定。token 5 分鐘有效，所以讀檔與保存要在上傳後馬上做。

## 檔案的生命週期

- 頁面上傳的檔案是「暫存檔」，**3 天內沒有保存就會被平台刪除**（讀取時就判斷到期，到期後讀、保存都回 404）。
- 呼叫保存後成為長期檔案，不會再到期；範圍是個人（`scope=staff`，預設）或公司（`scope=company`）。這個範例存在個人範圍。
- 平台暫存空間每人 200 MB、全公司 512 MB；長期檔案每個項目每家公司 1 GB。滿了回 413。

## 錯誤與狀態碼

回應一律是 `{"detail": "<中文原因與下一步>"}`；平台回的錯誤代碼不會原樣轉給前端。前端直接顯示 `detail`。

| 狀態 | 情況 |
|---|---|
| 400 | `file_id` 格式不對；檔名是空的、超過 255 字、含 `/` `\` 或控制字元；平台判定檔名不合規則；`/discard` 收到已保存的檔案 |
| 404 | 找不到檔案（含暫存檔已過 3 天被刪除）；刪除時回「檔案已不存在。」，頁面據此重新整理清單 |
| 409 | 已有同名的檔案（暫存檔保留，換名再保存即可） |
| 413 | 檔案存放空間已滿 |
| 429 | 操作太頻繁 |
| 502 | 平台暫時無法使用、連線失敗、讀到一半斷線（不會回殘缺內容的雜湊） |

上傳本身的錯誤由 `window.aiop.upload` 丟出（`.code` 如 `too_large`、`quota_exceeded`、`aborted`、`timeout`、`network`、`unsupported`），頁面對應成中文顯示。

## 資料存在哪

長期檔案存在平台的檔案區（個人範圍）；本項目不自己存任何東西，也沒有資料庫。log 只記操作、mid、staffid、request_id，不記檔名與路徑（`httpx` 會把網址連同 query 記進 INFO log，刪除用的 query 帶著路徑，所以 `platform_files.py` 把 `httpx` 的 log 等級調到 WARNING）。

## 對外連線

沒有。只呼叫平台回呼，`manifest.yaml` 不寫 `network.allow`；`env.example` 沒有任何變數。
