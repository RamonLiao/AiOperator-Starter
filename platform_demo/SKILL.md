---
name: platform_demo
description: 示範平台各項能力怎麼用，可挑出需要的做成自己的項目
---

# 平台能力示範

## 做什麼

- 示範用平台的資料存放保存「個人設定」與「公司公告」：公告用版本做條件寫入，兩人同時改不會互蓋，且只有公司管理員能改。
- 示範平台的檔案存放：瀏覽器用 `window.aiop.upload()` 把檔案直接交給平台（單檔 50 MB），後端只收到 `file_id`，再讀回算出大小與 SHA-256、保存或刪除。
- 示範呼叫平台的網頁抓取能力：由平台連到你給的公開網址，回傳純文字。這個能力本身不收費，只收項目費。
- 示範呼叫平台的 LLM 能力（資料送 OpenAI）：輸入一段文字，取回模型的回答；輸出上限固定 1000 token，扣點確認與點數由平台顯示。
- 示範呼叫平台的 OCR 能力（資料送 OpenAI）：選一張圖，先在瀏覽器縮小，再辨識文字；身分證字號、手機、Email 會先遮罩。
- 示範呼叫平台的地點搜尋能力（資料送 Google），依關鍵字與地區找店家；會扣點，扣點確認與點數由平台顯示。
- 示範呼叫平台的網頁搜尋能力（資料送 Brave），不自帶金鑰；搜尋會扣點，扣點確認與點數由平台顯示。
- 示範用使用者連結的 Google 帳號在主要日曆新增行程（台北時間，不邀請任何人、不寄通知），並列出接下來的 10 個行程；建立後直接顯示該行程，結果不確定時可用行程代號查詢有沒有建立；重送同一份內容（沒有重新整理頁面、內容沒改過時）不會重複建立。
- 示範用使用者連結的 Google 帳號在雲端硬碟建立資料夾，並只列出本項目標記過的資料夾。
- 示範用使用者連結的 Google 帳號建立 Google 表單：1 到 10 題（簡答或單選），確認後建立並發布，回編輯網址與填答網址。
- 示範用使用者連結的 Google 帳號寄一封純文字信給一位收件人；確認後才寄出，只有寄信權限，讀不到信箱。
- 示範用使用者連結的 Google 帳號讀寫試算表：貼上網址讀第一張工作表的前 10 列，確認後在資料最下方新增一列（以純文字寫入，不會被當公式；只支援從 A 欄開始的資料）。
- 示範用平台提供的 LINE 官方帳號查名稱與本月則數，並傳一則文字訊息給單一使用者；確認框列出官方帳號、收件人與完整內容，確認後才傳送；送出前後端會再核對官方帳號，換過就不傳；重送同一份內容（24 小時內、沒有重新整理頁面、收件人與內容沒改過、官方帳號沒換時）不會重複傳送。
- 示範伺服器共用金鑰怎麼放（env.example 列變數、程式讀環境變數），以及後端怎麼連自己宣告的外部網域（manifest.yaml 的 network.allow），例子是交通部 TDX 的高鐵車站清單。
- 示範「有資料、沒資料、讀取失敗」三種畫面，以及把資料下載成 CSV（Excel 直接開得起來）。

## API（共 30 支）

| 端點 | 類型 | 能力 |
|---|---|---|
| `GET /setting` | `read` | 個人設定與公司公告 |
| `PUT /setting` | `write` | 個人設定與公司公告 |
| `DELETE /setting` | `write` | 個人設定與公司公告 |
| `GET /notice` | `read` | 個人設定與公司公告 |
| `PUT /notice` | `write` | 個人設定與公司公告 |
| `POST /files/inspect` | `write` | 上傳、保存與刪除檔案 |
| `POST /files/keep` | `write` | 上傳、保存與刪除檔案 |
| `POST /files/discard` | `write` | 上傳、保存與刪除檔案 |
| `POST /files/remove` | `write` | 上傳、保存與刪除檔案 |
| `GET /files/saved` | `read` | 上傳、保存與刪除檔案 |
| `GET /files/pending` | `read` | 上傳、保存與刪除檔案 |
| `POST /fetch` | `paid` | 網頁抓取 |
| `POST /llm` | `paid` | 文字生成（LLM） |
| `POST /ocr` | `paid` | 圖片文字辨識（OCR） |
| `POST /places` | `paid` | 地點搜尋 |
| `POST /search` | `paid` | 網頁搜尋 |
| `GET /events` | `read` | Google 日曆 |
| `GET /event` | `read` | Google 日曆 |
| `POST /events` | `write` | Google 日曆 |
| `GET /folders` | `read` | Google 雲端硬碟 |
| `POST /folders` | `write` | Google 雲端硬碟 |
| `POST /forms` | `write` | Google 表單 |
| `POST /mail` | `write` | Gmail 寄信 |
| `POST /sheet/read` | `read` | Google 試算表 |
| `POST /sheet/append` | `write` | Google 試算表 |
| `GET /line/bot` | `read` | LINE 傳訊息 |
| `POST /line/push` | `write` | LINE 傳訊息 |
| `GET /stations` | `read` | 外部服務（TDX 高鐵車站） |
| `GET /samples` | `read` | CSV 下載與三種畫面 |
| `GET /samples/export` | `read` | CSV 下載與三種畫面 |

## 各能力的說明

### 個人設定與公司公告

- `GET /setting`（`read`）：讀個人設定，回 `{text}`；還沒存過回空字串。每位員工各一份。
- `PUT /setting`（`write`）：存個人設定，收 `{text}`（最多 500 字），回 `{ok: true}`。個人資料只有本人會改，直接覆寫。
- `DELETE /setting`（`write`）：刪除個人設定，回 `{ok: true}`；本來就沒有也成功。
- `GET /notice`（`read`）：讀公司公告，回 `{text, version, can_edit}`。`version` 是平台給的版本（還沒有公告時是 `null`），`can_edit` 表示這位使用者是不是公司管理員。
- `PUT /notice`（`write`）：存公司公告，收 `{text, version}`（`text` 最多 500 字）。只有公司管理員能存：身分標頭 `X-Aip-Company-Admin` 必須恰為 `1`，其他一律 403。`version` 是 `null` 時帶 `If-None-Match: *` 只在沒有時建立，否則帶 `If-Match: <version>`；版本不符回 409「這份公告已被別人更新，請重新載入後再儲存。」，畫面要保留使用者輸入的內容。
- key 與值：個人 `setting:default`、公司 `notice:main`，值都是 `{"schema_version": 1, "text": "..."}`；讀到舊版的純字串也要能顯示。
- 公司資料平台不分管理員，所有員工都能讀寫；「只有管理員能改」要自己檢查身分標頭（只認恰為 `1`），且身分不能取自請求 body。
- 寫入遇到平台 5xx、連線失敗或逾時，結果不確定：後端回 503（`detail` 為 `{reason: "write_uncertain", message}`，前端用 `reason` 判斷、不比對文字）「無法確定這次儲存是否完成。請按「載入目前已存的內容」確認，再決定要不要重存。」，不要說失敗，也不自動重送；畫面在錯誤旁放「載入目前已存的內容」按鈕，讀回後唯讀顯示（與草稿相同就說「已經存好了，不用再存」），不動使用者的草稿，公告再存要帶讀回的新版本；讀取遇到 5xx 才說「請稍後再試」。`invalid_token` 一律轉成 503 並請使用者重新整理頁面。
- 儲存、刪除、讀取互斥：任何一個進行中，其他鈕都停用；寫入進行中輸入框也停用（儲存中繼續打的字不會被當成已儲存，刪除完成時也不會被清掉），完成後把焦點還給「儲存」鈕。
- 畫面要等讀取成功才開放儲存與刪除（讀取中或失敗時停用，失敗要顯示原因與重新載入）；晚到的讀取結果不能蓋掉使用者已輸入的內容。

### 上傳、保存與刪除檔案

- 流程：工具頁 `window.aiop.upload(file, { onProgress, signal })` → 拿到 `{ file_id, name, size, expires_at }` → 呼叫後端並帶 `file_id` → 後端讀檔處理 → 要留下就保存，不留就刪除。檔案不經過你的後端，後端只收到 `file_id`；平台不會主動通知後端。
- 限制：單檔 50 MB。上傳完但沒保存的暫存檔，3 天後會被平台自動刪除，到期就讀不到也無法復原。示範只用個人範圍（只有上傳的那位使用者看得到）。
- `POST /files/inspect`（`write`）：收 `{file_id}`，串流讀回檔案，回 `{size, sha256}`。一次只握一個 64 KB 區塊，不整檔放進記憶體；讀到一半斷線或少讀就回 502，不回殘缺內容的雜湊。
- `POST /files/keep`（`write`）：收 `{file_id, name}`，把暫存檔保存為長期檔案，回 `{path, size, created_at}`。同名已存在回 409（`mode=add`，不會悄悄蓋掉）；`scope` 明寫 `staff`。保存用同樣參數重試會得到同樣結果，可以放心重試。
- `POST /files/discard`（`write`）：收 `{file_id}`，刪除尚未保存的暫存檔，回 `{deleted}`。只帶 `file_id`，所以不會誤刪已保存的檔案。
- `POST /files/remove`（`write`）：收 `{path}`，刪除已保存的檔案（含所有舊版本），回 `{deleted}`。畫面要先請使用者確認，並寫明「刪除後無法復原，所有舊版本會一起刪除。」（暫存檔寫「刪除後無法復原。」）。
- `GET /files/saved`（`read`）：列出已保存的檔案，回 `{files: [{path, size, created_at}], truncated}`；平台單次最多列 1000 筆，`truncated` 為 `true` 代表只列了一部分，後端照傳、畫面要說明「只列出 1000 筆」，比照尚未保存的清單。
- `GET /files/pending`（`read`）：列出這位使用者尚未保存、未到期的暫存檔，回 `{pending, truncated}`（最多 200 筆）。開頁時呼叫，讓使用者離開頁面後還能接著保存或刪除。平台規定同時只能有一個列出請求：兩份清單要先後執行，連按重新整理也不能並行。
- 平台不檢查檔案內容，也不掃毒：後端讀到的就是使用者傳的位元組，請自行確認格式，不要信任副檔名。
- 需要重試的情形：`window.aiop.upload()` 失敗（`network`、`timeout`、`aborted`、`rate_limited`、`busy`、`unavailable`）重新選檔上傳即可；`unsupported` 代表平台頁面是舊版，請使用者重新整理頁面；`quota_exceeded` 要先保存或刪除舊的暫存檔。後端讀取或保存回 429、502 時稍後重試；刪除與保存若逾時或回 5xx，結果可能已生效：畫面自動重讀兩份清單（先後執行），並提供隨時可按的「重新整理清單」按鈕，請先看清單再決定要不要重試。404 代表檔案已不存在（到期或已被刪除），要重新上傳。
- 清單裡的未保存檔案正在保存或刪除時，選檔與上傳一併停用；上傳已開始後晚到的同名 409 只顯示說明，不切換步驟二與畫面階段。
- log 不記檔名、路徑、`file_id`、token；`httpx` 預設會把完整網址記進 log，所以後端把它的 log 等級調到 WARNING。
- 後端要邊讀邊處理：容器記憶體 256 MB、`/tmp` 只有 64 MB，不要整檔讀進記憶體，也不要寫進 `/tmp`。

### 網頁抓取

- `POST /fetch`（`paid`，固定點數 `points` 1，不填 `cap_est_usd`）：收 `{url}`（1 到 2048 字、以 `http://` 或 `https://` 開頭），後端呼叫平台 `/cap/fetch`，回 `{final_url, status, content_type, text}`。
- `fetch` 能力本身不收費，只收項目費；因為沒填 `cap_est_usd`，平台只等 60 秒，後端呼叫逾時設 50 秒。
- 這支示範「固定點數」：沒用到收費能力，直接寫 `points`；用到收費能力的端點改寫 `est_usd` 加 `cap_est_usd`。
- 平台擋下內網位址、非 80／443 埠或轉到這些位址的網址（`blocked_target`），畫面顯示中文說明。
- 錯誤說明：fetch 能力費為 0、項目費只在後端回 2xx 時收，所以後端回任何錯誤都說「這次不會扣點」；只有前端沒收到回應（斷線）時，說「可能已收項目費，請先確認餘額」。
- 抓回的文字可能含 HTML 或惡意內容：前端一律當純文字顯示，不用 `dangerouslySetInnerHTML`。

### 文字生成（LLM）

- `POST /llm`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.002）：收 `{text}`（1 到 4000 字），後端呼叫平台 `/cap/llm`，body 是 `{input: text, max_output_tokens: 1000}`，回 `{output_text}`。
- 輸出上限固定 1000 token，`cap_est_usd` 依這個值估價；多帶欄位平台會回 422，所以 body 不放別的。
- 呼叫送出後被取消或逾時，平台照上限扣能力費：畫面對逾時與讀取中斷只說「可能已扣少量點數」。
- 模型輸出一律當純文字顯示，不用 `dangerouslySetInnerHTML`。

### 圖片文字辨識（OCR）

- `POST /ocr`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.006）：收一張圖 `{b64, mime}`（`mime` 為 `image/jpeg` 或 `image/png`，`b64` 最多 240,000 字元、不含換行），後端呼叫平台 `/cap/ocr`，body 是 `{images: [{b64, mime}], deidentify: true}`，回 `{text}`。
- 手機拍的大圖會超過 256KB 的請求上限：前端 `features/ocr/resize.ts` 的 `resizeForOcr` 先用 `createImageBitmap`＋canvas 轉成 JPEG 並逐步縮小，縮到 b64 不超過 240,000 字元才送；做不到就說「圖片仍然太大，請裁切後再試。」，不送出。
- 不產生縮圖預覽、不使用 `data:` 圖片；圖片與辨識結果不寫 log、不存。

### 地點搜尋

- `POST /places`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.032）：收 `{keyword, location}`（`keyword` 1 到 100 字、`location` 2 到 200 字），後端呼叫平台 `/cap/places`（`count` 固定 5），回 `{places: [{name, address, rating, review_count, google_maps_url}]}`；座標與 place_id 不回前端。
- 前端按一下就送出，扣點確認與點數由平台負責；結果當純文字顯示，網址只有 `http`／`https` 才做成連結（`rel="noreferrer"`）。
- 錯誤說明規則同網頁搜尋：只有確定沒呼叫上游才說「不會扣點」，逾時與讀取中斷說「可能已扣少量點數」。

### 網頁搜尋

- `POST /search`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.005）：收 `{q}`（1 到 200 字），後端呼叫平台 `/cap/search`（`count` 固定 5），回 `{hits: [{title, url, snippet}]}`。
- 呼叫平台能力的逾時設 140 秒，比平台代理的 150 秒短，後端才能先回說明。
- 前端按一下就送出，不顯示點數或金額、不自己做扣點確認（平台的確認框負責）；收到 `charge_declined` 安靜回到原畫面；送出中按鈕停用，不重複送出。結果一律當純文字顯示，網址只有 `http`／`https` 才做成連結，並帶 `rel="noreferrer"`。
- 錯誤都是中文說明：確定沒呼叫上游的（點數不足、用量上限、次數用完、服務暫時無法使用）說「不會扣點」；逾時與讀取中斷只說「可能已扣少量點數」。

### Google 日曆

- `GET /events`（`read`，`conn: gcal`）：列出主要日曆「現在起」的前 10 個行程（展開重複行程、依開始時間排序），回 `{events: [{title, all_day, date, end_date, start_time, end_time}]}`。時間一律換成台北時間；全天行程的 `end_date` 已是含的最後一天，`start_time`／`end_time` 是 `null`；只轉出這些畫面用的欄位，與會者、說明、會議連結都不轉出。
- `POST /events`（`write`，`conn: gcal`）：收 `{title, date, start_time, end_time, event_id}`，新增行程，回 `{created: true, event}`（`event` 是剛建好的行程，欄位同 `GET /events` 加 `link`，網址不是 `https://www.google.com/calendar/` 開頭就是 `null`；讀不懂時整個是 `null`）。時區固定 `Asia/Taipei`（不依賴系統時區）；不放與會者、`sendUpdates=none`，不邀請任何人、不寄通知；結束時間必須晚於開始時間（同一天內）；多出來的欄位一律 400。
- 去重靠 Google 的自訂行程 id：前端對「去頭尾空白後實際送出的內容」產生一個 `event_id`（a–v 與 0–9，長度 5–1024），同一份內容重送沿用同一個、內容改了就換新的；Google 回 409（id 已存在）時，後端用同一個 id 查 `events.get`：已刪除的行程 `status` 是 `cancelled`、id 仍算「已存在」，所以只有 `status` 不是 `cancelled` 才當成功（回 `{created: true, event}`）；是 `cancelled` 回 409（`detail` 物件，`reason: event_cancelled`、`no_connect_hint: true`），前端換新的 `event_id`、使用者再按一次即可；查詢失敗回 502「無法確定…可能已建立」。只有建立的 409 這樣處理，讀取的 409 仍是錯誤。
- `GET /event?event_id=<代號>`（`read`，`conn: gcal`）：用 `events.get`（scope `calendar.events` 可用）查本項目建立的行程，回 `{found, event}`；不存在（404、410）或已刪除（`cancelled`）是 `found: false`。`event_id` 只收本項目產生的格式（a–v、0–9，5–1024 字），其他 400、不發請求。新增清單只列「現在之後」的 10 筆，剛建的行程（例如已過的時間）不一定看得到，所以建立成功直接顯示該行程，結果不確定時按「確認有沒有建立」用這支查。
- 表單預設時間是台北時間下一個整點起 1 小時（22 點時是 23:00–23:59，23 點時是隔天 00:00–01:00），不是今天 09:00。
- `event_id` 只存在前端記憶體：切換分頁時面板只隱藏、不卸載，所以不會遺失；重新整理或關閉頁面就會遺失，之後同一份內容會當成新的行程，訊息與說明都要寫明這個前提，不能承諾「重送一定不會重複」。
- 只送一次、不自動重試；逾時、5xx、送出後連線中斷、讀不懂的回應，訊息說「這個行程可能已建立」，請使用者先按「確認有沒有建立」。連線根本沒建立與 Google 明確拒絕不說這句。確認鈕跟著同一個行程代號：出現過不確定結果後，再按一次得到明確失敗（403、503、連線 409）也不消失，並提醒先確認上一次；確認有結果、新增成功、行程已被刪除換新代號、或改了內容換成新代號才歸零。
- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理（`google_call` 的 `accept=(409,)` 讓建立時的 409 回空的 `Accepted`，由後端再查 `events.get` 判斷）：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文。行程標題不寫 log。
- 前端新增前先顯示標題、日期、時間（台北時間）並確認；預設日期用 `Asia/Taipei` 算，不用瀏覽器的本機時區。

### Google 雲端硬碟

- `GET /folders`（`read`，`conn: gdrive`）：列出本項目標記過、未丟垃圾桶的資料夾（最新的 20 個），回 `{folders: [{name, url, created_at}]}`。查詢字串是常數，只認 `appProperties` 的 `aip_item=platform_demo` 標記，不拼任何使用者輸入。
- `POST /folders`（`write`，`conn: gdrive`）：收 `{name}`（1 到 100 字、不含控制字元），在使用者的雲端硬碟建立資料夾並加上同一個標記，回 `{name, url, created_at}`。建立沒有去重：只送一次、不自動重試；逾時或 Google 5xx 時訊息說「可能已經建立」，請使用者先重新整理清單確認。
- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文，log 不含權杖。
- Google 權限是整包授權；`drive.file` 以整個平台為單位：其他項目經平台建立的檔案、使用者選給平台的檔案，這個項目也碰得到。標記只用來過濾清單，不是安全隔離，不要拿它當權限邊界。
- 資料夾網址以可選取的文字顯示，不做成連結：項目頁在沙箱裡，另開的分頁用不了 Google 服務。

### Google 表單

- `POST /forms`（`write`，`conn: gdrive`）：收 `{title, questions}`，在使用者的雲端硬碟建立表單並發布，回 `{edit_url, responder_url, published: true}`。標題 1 到 200 字；題目 1 到 10 題；題型只有 `short`（簡答）與 `choice`（單選，2 到 10 個選項、不可重複）。多出來的欄位（說明、必填、配分…）一律 400，不默默忽略。
- 權限是 `forms.body`；表單建在使用者的雲端硬碟裡，所以端點的連線寫 `gdrive`（平台沒有表單專用的連線）。
- 一次要打三次 Google（建立、加入題目、發布），每步只送一次、不自動重試；整個流程的總時限 45 秒，低於平台的 60 秒，後端才能先回帶說明的錯誤。API 建立的表單預設未發布，所以最後一步要發布。
- 失敗時依走到哪一步回不同訊息：第一步失敗或結果不確定（逾時、5xx、斷線）→ 表單「沒建立」或「可能已建立」，請使用者先到雲端硬碟確認；第二、三步失敗 → 表單一定已存在，回 502 加物件 `detail`：`{message, reason: "partial", edit_url, stage, published: false}`，訊息說「已建立，但題目沒有加完」或「已建立，但尚未發布」並附編輯網址，叫使用者不要重按建立。這種回應一律用 502：前端共用層對 504 不讀內容，編輯網址會被丟掉。
- 編輯網址是固定前綴加驗證過的表單 id 組成；Google 回的填答網址只在前綴是 `https://docs.google.com/forms/` 時才轉出，否則改用自己組的備援網址。網址一律以可選取的文字顯示，不做成連結：項目頁在沙箱裡，另開的分頁用不了 Google 服務。
- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文。表單標題、題目與選項不寫 log。
- Google 權限是整包授權：`forms.body` 讓這個平台能建立與編輯使用者的表單。建立前前端先顯示完整標題與題目並確認。

### Gmail 寄信

- `POST /mail`（`write`，`conn: gmail`）：收 `{to, subject, body}`，從使用者連結的 Google 帳號寄出一封純文字信，回 `{sent: true}`。主旨 1 到 200 字；內容 1 到 5000 字（換行可以，不含其他控制字元）；沒有副本、密件、附件、HTML，多出來的欄位一律 400。
- 收件人只收單一純 ASCII 地址：含換行、逗號、分號、空白、`<>`、引號、括號、`=?`（編碼字）或非 ASCII 一律 400、不發請求；地址不去頭尾空白（前端先去掉）。組好信後再驗一次「收件人恰好一位且等於輸入」，不靠第一層。
- 權限是 `gmail.send`：只能寄信，讀不到信箱，也讀不到寄件人資料；寄件人由 Gmail 依使用者連結的 Google 帳號決定，畫面只能說明「寄件人是你連結的 Google 帳號」，不能顯示地址。
- 寄信沒有去重：只送一次、不自動重試；逾時、5xx、送出後連線中斷、讀不懂的回應，信都可能已寄出，訊息一律說「可能已寄出」，請使用者先到 Gmail 寄件備份確認再決定要不要重寄。連線根本沒建立、與 Google 明確拒絕（400、401、403、429）不說這句，因為信一定沒寄出。
- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文。收件人、主旨與內容不寫 log。
- 前端寄出前先顯示收件人、主旨與完整內容並確認；確認框的內容與實際送出的取自同一份資料。

### Google 試算表

- `POST /sheet/read`（`read`，`conn: gsheets`）：收 `{url}`，回 `{title, rows}`：第一張工作表的前 10 列、最多 8 欄，儲存格一律轉成字串並截成 200 字，前端當純文字顯示。
- `POST /sheet/append`（`write`，`conn: gsheets`）：收 `{url, cells}`（`cells` 是 1 到 8 個字串，每格最多 200 字），在第一張工作表最後新增一列，回 `{ok: true, updated_range}`（`updated_range` 是 Google 回的 `updates.updatedRange`，例如 `'工作表1'!A12:B12`；Google 沒回或形狀不對時是 `null`，畫面照實說不知道位置）。用 `valueInputOption=RAW`，`=1+1` 這類內容原樣存成文字，不會被當公式執行。
- 網址只收 `https://docs.google.com/spreadsheets/d/<id>` 開頭（id 為 20 到 100 個英數、`_`、`-`），含 `@` 或其他網域一律 400、不發請求；取出的 id 只用來組固定主機 `sheets.googleapis.com` 的路徑。
- 工作表名稱放進 A1 範圍時用單引號包住、名稱內的 `'` 變成 `''`，再做網址編碼；名稱含 `!`、`'`、空白、中文都能用。
- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文，log 不含權杖。
- 新增一列沒有去重：只送一次、不自動重試；逾時或 Google 5xx 時訊息說「這一列可能已經寫入」，並說明新的一列加在資料最下方，請使用者到 Google 試算表捲到最下面確認（不是叫人看前 10 列），畫面附上試算表網址（可選取文字）。前端新增前先顯示內容並確認；成功時畫面顯示 `updated_range`，不是從 A 欄開始就提醒檢查。
- 附加前先讀 `A1:H50`：`values.append` 會從找到的表格第一欄開始寫，所以 A 欄全空而其他欄有資料時回 409（`detail` 是物件，`reason: sheet_not_from_a`，`no_connect_hint: true` 讓前端不補「到我的連線」），不寫入，說明示範只支援從 A 欄開始的資料。前置讀取失敗（逾時、5xx、權限）一律不寫入，訊息明說「這次沒有寫入任何內容」，`detail` 是物件並帶 `reason: not_written`，前端據此不補「可能已經寫入」；逾時改回 502 而非 504（前端共用層對 504 不讀內容，看不到 reason）。真正的寫入步驟逾時維持 504＋「可能已經寫入」。
- Google 權限是整包授權：`spreadsheets` 讓這個平台能讀寫使用者的所有試算表，不是只限貼上的那一份；這個項目只對使用者貼上的網址操作，但授權範圍本身不會縮小。
- 試算表網址以可選取的文字顯示，不做成連結：項目頁在沙箱裡，另開的分頁用不了 Google 服務。

### LINE 傳訊息

- `GET /line/bot`（`read`，`conn: line`）：回 `{name, basic_id, quota, used}`——官方帳號名稱、官方帳號 ID、本月則數上限（`null`＝沒有上限）與本月已用則數。後端對 LINE 發三次查詢，三次共用一個總時限。
- `POST /line/push`（`write`，`conn: line`）：收 `{to, text, retry_key, basic_id}`，對單一使用者傳一則文字，回 `{accepted: true}`。`to` 只收 U 開頭、共 33 個字元的使用者 ID（群組、聊天室與群發一律 400）；`text` 1 到 500 字（換行可以，不含其他控制字元）；`retry_key` 是標準 UUID；`basic_id` 是畫面上使用者確認過的官方帳號 ID（必填，1 到 64 字、不含空白與控制字元，否則 400）；多出來的欄位一律 400。
- 用哪個官方帳號由平台決定，而且是在送出那一刻才決定：員工有自己的 LINE 官方帳號就用個人的，沒有才用公司的；個人的 LINE 連線失效時，平台不會改用公司的，會要求重新連結。測試機上，測試員工只能用自己連結的 LINE，不會用到公司的。所以畫面說明不能寫成「所有人都用同一個公司帳號」，確認框一定要列出官方帳號名稱與 ID，並提醒使用者傳送前看帳號名稱。
- 傳送前核對官方帳號（訊息傳出後無法收回，使用者可能在別的分頁換了 LINE 連線）：前端把確認框上顯示的官方帳號 ID 放進 `basic_id`；後端先用**同一個請求的權杖**打 `GET /v2/bot/info`，`basicId` 與 `basic_id` 完全相同才推播，不同回 409，`detail` 為 `{message, reason: "account_changed"}`，訊息說明帳號換了、這次沒有傳送、請核對新帳號後再傳，並且完全沒有呼叫推播。不把新舊帳號資料放進 log。
- 核對這一步的任何失敗（逾時、5xx、讀不懂、太大、連不上、總時限到）都確定沒送出：訊息說「這次沒有傳送」，`detail` 帶 `reason: "not_written"`，且不可回 504（前端共用層對 504 不讀內容）；做法：逾時一律改回 502（訊息仍說逾時）。401 仍是 409「LINE 連線已失效，請重新連結」；403、429 維持原意並加「這次沒有傳送」，429 發生在核對時不能說成「訊息則數已用完」。核對與推播共用同一個總時限：時限到時推播還沒開始就說沒有傳送，已經開始才說「可能已送出」。
- 權杖在請求標頭 `X-Aip-Conn-line`，可能是短效權杖：每次請求從標頭取，只用來組 `Authorization`，不存 KV、不放模組變數或快取、不交給背景工作，也不 log、不回前端。LINE 主機固定 `https://api.line.me`，不跟隨轉址；LINE 回的內容不轉出，一律對應成固定中文；收件人、內容與 retry key 不寫 log。
- 兩種 409：沒連結回 `請先連結 LINE`；LINE 回 401（權杖失效）回 `LINE 連線已失效，請重新連結`。平台全站的 401 是「登入過期」，LINE 授權失效不能佔用，所以用 409。前端直接顯示 `detail` 並補一句到「我的連線」處理，不比對文字來分支。
- 去重靠 LINE 的 `X-Line-Retry-Key`：前端對「去頭尾空白後實際送出的內容」產生一個 UUID（用 `crypto.getRandomValues`，不依賴安全環境才有的 `crypto.randomUUID`），以（官方帳號＋收件人＋內容）各記一個 key：同一份在同一個帳號重送沿用原來的 key（換到別的帳號再換回來、改內容再改回來，也沿用原 key）；換帳號傳一定是新的 key（LINE 的去重不跨帳號）。LINE 的 retry key 從第一次使用起 24 小時有效，所以前端記下 key 第一次使用的時間，超過 23 小時就不再沿用、換新 key，並在確認框提醒上一次可能已送出（目前的帳號也要列出）。提醒以「這次打開的確認框畫面上實際顯示的」為準：確認框開著的時候才跨過期限、使用者按確認時畫面上沒有提醒到的紀錄，這次不送出，改顯示「這次沒有送出」，請使用者重新按「傳送」看過提醒再決定。成功送出後，這份收件人＋內容在所有帳號的 key 與提醒都清掉，否則日後刻意再傳同一則會被 LINE 當成重複。LINE 回 409（已受理過）代表上次其實送出了，後端當成功。key 只存在前端記憶體，重新整理或關閉頁面就會遺失（畫面不會記得上次結果，要先向收件人確認），所以說明只能寫「24 小時內、沒有重新整理頁面、收件人與內容沒改過、官方帳號沒換時，重按同一個按鈕不會重複傳送」。
- 只送一次、不自動重試；逾時、5xx、送出後連線中斷與讀不懂的回應，訊息說「可能已送出」，請使用者先向收件人確認。連線根本沒建立（含連線逾時）、轉址（3xx）與其他確定拒絕的 4xx，後端回 502，`detail` 為 `{message, reason: "not_written"}`，訊息說「這次沒有傳送」，前端不補「可能已送出」也不記成不確定（不可用 504：前端共用層對 504 不讀內容）；LINE 明確拒絕（400、403、429）同樣是確定沒送出。ConnectTimeout 是 TimeoutException 的子類，判斷順序要放在前面。
- 前端傳送前先顯示官方帳號名稱與 ID、收件人與完整內容並確認；確認框顯示的官方帳號與實際送出的 `basic_id` 是同一份；`GET /line/bot` 沒成功前不能傳送；處理中停用所有輸入，並提醒不要重新整理或關閉頁面。
- 收到 `account_changed`：不加「到我的連線處理」那句（這不是連線問題）；自動重讀官方帳號；收件人與內容保留、錯誤訊息留在畫面上，使用者重新按傳送、重新看確認框才會送。上一次結果不確定（可能已送出）、之後官方帳號換了，或那個 key 已超過期限：確認框要提醒「上一次可能已經從舊帳號送出，再傳一次對方可能收到兩則」；`account_changed` 與重新載入都不能讓這個提醒消失；收件人或內容改過時提醒只是隱藏（改回原內容又會出現），成功送出才真的清掉。同一個帳號、期限內沿用原 key，不提醒。

### 外部服務（TDX 高鐵車站）

- `GET /stations`（`read`）：回 `{configured, stations: [{id, name, address}]}`。`TDX_CLIENT_ID` 與 `TDX_CLIENT_SECRET` 兩個環境變數缺任一（或去頭尾空白後為空）時回 `{configured: false, stations: []}`，不發任何對外請求；都有時才連 TDX。
- 金鑰怎麼放：`env.example` 只列變數名稱與說明（值留空，說明含「選填」才是選填）；本機把值填在項目資料夾的 `env.local`（不會被打包），上架後在平台填入。後端只用 `os.environ.get` 讀這兩個名稱，不讀整份環境變數；值不寫進程式、log 與回應。
- 對外連線：容器只能連 `manifest.yaml` 的 `network.allow` 所列的網域。這個項目只列 `tdx.transportdata.tw`。`network.allow` 只能列完整主機名（不收萬用字元、IP、port），只能連 https；不能列資料存放服務（資料庫、物件儲存、把試算表當資料庫用的服務），長存的資料放平台的資料存放。後端用 httpx 的預設設定，平台靠 `HTTP_PROXY`／`HTTPS_PROXY` 放行，不要關掉；不跟隨轉址，總時限低於 60 秒。
- token：用 `client_credentials` 向 TDX 的 token 端點換 access token，只留在行程記憶體，到期前 60 秒內不再使用；同時多個請求只換一次，換失敗不快取。資料端點回 401 時清掉重換一次，再被拒回 502。`expires_in` 缺少、不是數字或太短時不快取，也不報錯。
- 金鑰不正確（token 端點回 400 `invalid_client` 或 401）回 409，訊息請管理員檢查兩個變數，不說成服務故障；不回 401（平台約定 `/v1/*` 的 401 是登入過期）。429 回「暫時限制呼叫次數」、逾時回 504、壞 JSON 或形狀不對回 502；上游錯誤原文不轉出。
- 車站清單：這是公開資料，後端在行程記憶體快取 5 分鐘，所有人共用同一份；「重新整理」在 5 分鐘內不會再打 TDX，同時多個請求只打一次，讀取失敗不快取，換了金鑰就不沿用。只有與使用者無關的公開資料才能這樣快取，個人資料與公司資料不行。
- 回應大小：TDX 的回應邊讀邊計數，超過 2 MB 就中止並回 502「內容太大」。
- 回應逐筆驗證：不是陣列回 502；單筆缺 `StationID` 或 `StationName.Zh_tw` 的略過；文字去掉控制字元並限制長度，最多 100 筆；前端一律當純文字顯示。
- 改用別的外部服務時要改三處：`env.example` 的環境變數、`manifest.yaml` 的 `network.allow` 網域、`backend/f_tdx.py`（後端程式）的網址與解析。三處要一起改，少一處不是連不出去就是讀不到金鑰。

### CSV 下載與三種畫面

- `GET /samples?case=ok|empty|error`（`read`）：`ok` 回 3 列範例資料、`empty` 回空清單、`error` 回 503 與中文說明，其他值回 400。畫面用它示範三種狀態。
- `GET /samples/export`（`read`）：回 CSV 檔，`Content-Type: text/csv; charset=utf-8`、帶 `Content-Disposition`，開頭有 UTF-8 BOM 讓 Excel 正確顯示中文。第一列表頭是中文「編號、品名、數量、備註」，與畫面表格一致；內容固定是 3 列範例，與畫面上選的情境無關。
- CSV 注入防護：儲存格以 `=`、`+`、`-`、`@`、Tab、CR 開頭時，前面補一個單引號，避免被 Excel 當成公式執行。
- 前端用 `fetch` 取回後 `blob()`，再用 `URL.createObjectURL` 與 `<a download>` 觸發下載；不開新分頁。
