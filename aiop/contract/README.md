# 檔案介面案例

`vendor-files.cases.json` 是 `${AIP_CALLBACK_URL}/files…` 的介面案例。平台與本機預覽各有一支測試原樣讀這一份，兩邊結果必須相同；改介面時先改這裡。

內容是案例的陣列：`[{"name", "steps": [...]}]`。每個案例從**空的存放區**開始，步驟依序執行，呼叫者固定是同一位員工。

## 步驟（`seed_temp`、`op` 擇一）

- `seed_temp: {name, body_b64}`：代表使用者先在工具頁上傳一個暫存檔。
- `op`：對介面發一次請求。
  - `method`、`path`：`path` 接在 `AIP_CALLBACK_URL` 後面。
  - `query`：已編碼的原始 query 字串，**原樣**接在 `?` 後面，不要解析後重組（案例包含重複、空白、壞掉的參數）。沒有這個欄位就不加 `?`。
  - `headers`：附加標頭。執行端預設帶有效的 `X-Aip-Callback-Token`，同名時以案例為準。
  - body 四選一：`body_b64`（位元組）、`body_text`（UTF-8 文字，不保證是合法 JSON）、`body_size`（這麼多個 0x00）、都沒有（無 body）。
  - `chunked: true`：不帶 `Content-Length`，改用 chunked 傳送。
- `save_as`（選用）：把這一步的 `file_id` 另存成這個名稱。

## 代入

`{{file_id}}` 是最近一次成功結果（含 `seed_temp`）頂層的 `file_id`（`seed_temp` 也可帶 `save_as`，存下它的 id）；`{{名稱}}` 是 `save_as` 存下的值。`query`、`body_text`、`expect.json` 裡的字串都要代入；用到沒有定義的名稱代表案例寫錯，執行端應直接失敗。

## 預期（`expect`，只比對有寫的欄位）

- `status`：HTTP 狀態碼。
- `error`：回應 JSON 必須恰為 `{"error": <值>}`。
- `json_keys`：回應 JSON 頂層欄位的完整集合，不計順序。
- `json`：這些頂層欄位的值必須相等。
- `list_paths`：`items[].path` 依序相等。
- `list_ids`：`items[].file_id` 依序相等（`GET /files/temp` 用，新到舊；字串要代入）。
- `item_keys`：每個 `items[]` 的欄位完整集合（`GET /files/temp` 為 `file_id`、`name`、`size`、`created_at`、`expires_at`）。
- `headers`：標頭值相等，名稱不分大小寫。
- `body_b64`：回應內容的位元組相等。

時間與 id 每次不同，只檢查欄位存在或用代入比對。

## 不在案例內的結果

需要特定環境才會發生，由各自的測試負責：`429 rate_limited`、`408 body_timeout`、`413 quota_exceeded`、`409 conflict`、`503 busy`、`503 unavailable`、`422 mismatch`、`403 forbidden`、`403 forbidden_source`、開關關閉時的 `404`（框架格式，不是 `{"error":…}`）、暫存檔到期、不同員工或公司之間的隔離。
