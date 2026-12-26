# 給 AI 開發工具的說明

這份檔案給在這個資料夾工作的 AI 開發工具（Claude Code、Cursor、Codex 等）讀。人類開發者請看 `README.md`。

這個 repo 是「AI 營運官」服務項目（部署在平台）的開發新手包：`aiop/` 是平台的本機預覽與打包工具，`platform_demo/`（平台能力示範）、`daily_note/`、`drive_folders/`、`file_inbox/` 與 `chat_tools/`（對話＋工具呼叫）是範例項目。你的工作是在這裡做出一個新的服務項目，本機預覽與測試都過，最後打成上傳用的 zip。

## 開工前

1. 讀完這份檔案，再照下面「規範在哪」抓標「必讀」的頁面原稿，全部讀完。原稿與文件站都讀不到時，停下來請使用者把頁面內容貼給你，不要憑印象寫。
2. 跟使用者確認需求。最少要知道：項目代號、工具頁分幾步、每一步使用者給什麼、按下按鈕後做什麼、會不會寫到外部服務或扣點。使用者給的是〈從這裡開始〉那張決定清單，就照清單做。
3. 需求用到〈目前開放狀態〉列為「準備中」或「未開放」的連線或能力（例如 Google、LINE 的連線標頭、排程、自主 Agent）時，先告訴使用者，問要不要改需求，再動手。

## 指令

```bash
npm install                        # 第一次
npm run new -- <代號>               # 從最小範例 daily_note 複製出新項目並換名（只帶資料存放與 LLM）
npm run pick -- <代號> --with <能力,能力>   # 從 platform_demo 只挑需要的平台能力做新項目（npm run pick -- --list 看有哪些）
npm run dev -- <代號>               # 開發，畫面熱更新（限制較寬鬆）
npm run preview -- <代號>           # 上傳前驗收，工具頁的沙箱與內容安全限制與平台相同
npm run preview:docker -- <代號>    # 同 preview，但後端在 Docker 容器跑，對外只通 network.allow（需要 Docker）
npm run test -- <代號>              # 項目的 pytest＋vitest
npm run pack -- <代號>              # 打成 <代號>-<版本>.zip
```

代號規則：`^[a-z][a-z0-9_]{2,63}$`。資料夾名稱必須等於 `manifest.yaml` 的 `name`。

### 用到平台能力時：先用 `npm run pick`

需求用到平台能力（資料存放、檔案存放、搜尋、LLM、OCR、Google、外部服務等）時，做新項目先跑 `npm run pick -- <代號> --with <能力>`，不要從 `daily_note` 複製再自己補（它只帶資料存放與 LLM）。`pick` 只留你挑的能力，`ops.yaml` 的端點與 Google 權限、`manifest.yaml` 的網域、`env.example` 的環境變數也只留對應的部分。能力與用到的檔案見 `能力對照與移除.md`。

- 示範項目 `platform_demo/` 的共用檔（`ops.yaml`、`manifest.yaml`、`env.example`、`backend/router.py`、`frontend/registry.ts`、`SKILL.md`、`docs/使用者說明.md`、`schemas/`，以及 `CHANGELOG.md` 標記之間的能力清單）、`能力對照與移除.md` 與 README 的〈先看這裡〉由產生器產生：只有在維護示範項目本身時才需要改 `tools/features/<能力>.mjs` 並執行 `npm run demo:generate`，不要手改產生的檔案；做自己的項目不要改 `platform_demo/` 與 `tools/`。
- `pick` 挑出的項目不是產生器管的：共用檔直接改，不要找 `tools/`。
- 挑出的項目附的是示範截圖（`docs/screenshots/`），交件前換成你自己項目的畫面。

## 做的順序

每一步做完，告訴使用者結果再做下一步。

1. `npm run new -- <代號>`（用到平台能力時改用 `npm run pick -- <代號> --with <能力>`）。
2. `manifest.yaml`：`display_name`、`domain`／`subdomain`（值只能從〈平台能力與項目分類〉選）、`short_desc`（40 字內）、`pain`（50 字內）、`vendor`、`contact`。要連開發商自己的外部服務，網域列在 `network.allow`；LLM、搜尋、地點、抓網頁、OCR 走平台能力（見下方硬規則），不要列它們的上游網域。
3. `ops.yaml`：每支 API 一行，`kind` 是 `read`／`write`／`paid`（會產生費用的，例如呼叫 LLM，填 `paid` 並在 `points`（固定扣點數，例如 `points: 5`，最多 1000）與 `est_usd`（美元，平台換算成點數）二選一；定價是「幾點」用 `points`，要跟著美元成本走用 `est_usd`；不收費的動作一般直接用 `read`／`write`，`points: 0` 只在平台另外通知某個能力須由 `paid` 端點呼叫、而你不收費時才需要；對話類端點例外，填 `write` 加 `capabilities`（至少列 `llm`），見下方硬規則第 5 點）。
4. `schemas/request.json`、`schemas/response.json`。
5. `backend/`：`router.py` 匯出 `router = APIRouter()`，業務邏輯放其他檔；`requirements.txt`。
6. `frontend/`：`Page.tsx`、`api.ts`；改了相依套件就在 `frontend/` 重新產生 `package-lock.json`。
7. 測試：每支 API 一個成功、一個失敗案例（pytest，放 `tests/`）；工具頁主要步驟走得完、錯誤訊息會顯示（vitest，放 `frontend/`）。`npm run test -- <代號>` 跑到全過。
8. `SKILL.md`（做什麼、不做什麼、每一步的資料流、會寫到哪裡）、`docs/使用者說明.md`、`docs/screenshots/`（2–4 張；你截不了圖就提醒使用者自己補）。刪掉從 daily_note 帶過來、跟新項目無關的內容。
9. `npm run preview -- <代號>`，請使用者打開 http://localhost:5170 每一步操作一次，包含失敗情境與手機寬度。
10. 對照〈封包與掃描〉步驟 3 的掃描項目逐項自查，列出結果。
11. `npm run pack -- <代號>`，列出 zip 裡的檔案。

## 硬規則：平台能力與金鑰

預設照這段做。使用者要你自帶金鑰直連，先照「什麼時候停下來問」問清楚，不要自己決定。

1. 需要 LLM、搜尋、地點、抓網頁、OCR，一律打 `${AIP_CALLBACK_URL}/v1/capabilities/<kind>`（`kind`＝`llm`／`search`／`places`／`fetch`／`ocr`；舊路徑 `/cap/<kind>` 照常可用），帶這次請求的 `X-Aip-Callback-Token`。欄位、上限、錯誤碼以 `aiop/capabilities.json` 為準，寫法照 `daily_note/backend/` 的 cap 呼叫。不要直接呼叫 OpenAI、Brave、Google Places 等上游，也不要把它們列進 `network.allow`。
2. 不自帶平台金鑰：`OPENAI_API_KEY`、`BRAVE_SEARCH_API_KEY`、`GOOGLE_PLACES_API_KEY` 這類名稱不得出現在程式、測試、`env.example`、`env.local`。`env.example` 只放開發商自己的服務金鑰（例如自家 CRM），不得要求使用者填平台金鑰。
3. `npm run pack` 印出「警告:…平台能力已涵蓋」就是違反 1 或 2：照警告改走平台能力後重新打包，不要當成可以忽略的提醒。上架掃描用同一組規則。唯一例外：使用者已照「什麼時候停下來問」明確同意自帶金鑰直連（例如要用平台沒有的模型）——這時保留警告、在回報裡寫明是使用者同意的；警告點到的是開發商自己服務的變數（名稱剛好含 OPENAI／BRAVE／PLACES 這個詞——以 `_` 為界，不要求 KEY／TOKEN 結尾；名稱含 `AZURE` 這個詞（同樣以 `_` 為界，例如 `AZURE_OPENAI_KEY`）的不提醒），告訴使用者、不要改。
4. cap 回錯誤時，依錯誤碼分三類回給使用者，照 `daily_note/backend/router.py` 的 `CAP_ERRORS`：

| 錯誤碼 | 回給使用者 | 會不會扣點 |
|---|---|---|
| `insufficient_points`、`request_limit`、`daily_limit`（402）；`call_limit`、`busy`（429）；`unavailable`（503）；`input_too_long`、`personal_data_in_query`（400）；`url_not_allowed`（403） | 同一個狀態碼，一句中文說原因與下一步（儲值、縮短內容、明天再試、稍後再試） | 這個呼叫本身不收費；這次請求先前沒用過任何能力，才說「這次不會扣點」（見表下） |
| `timeout`（504）；上游回應無法解析 | 504／502，請稍後再試 | 說「這次可能已扣少量點數」 |
| `invalid_token`、`forbidden_source`、`capability_not_declared`、`paid_capability_in_free_endpoint`、`body_too_large`、`invalid_body`、`request_closed`、`model_not_allowed`、`model_unsupported`、`model_retired` | 502「服務暫時無法使用」（這些是程式問題，不要把錯誤碼給使用者看） | 這個呼叫本身不收費；這次請求先前沒用過任何能力，才說「這次不會扣點」（見表下） |
| 其他（平台 500、`upstream`、沒見過的錯誤碼） | 502「服務暫時無法使用」 | 說「這次可能已扣少量點數」 |

表中「不收費」只指出錯的那一次呼叫：同一請求先前已用的 AI 等能力費照扣。對話端點（宣告 `capabilities` 的 `write`）走到出錯時通常已呼叫過 `llm`，不要對使用者說「不會扣點」。`llm` 看圖回的 `bad_image`、`image_too_large`（400）沒有打上游、這個呼叫本身不收費（多輪對話裡先前的費用一樣照扣），用中文請使用者換一張或裁切後再試；`ocr` 的同名錯誤可能發生在前幾頁已辨識之後，這個呼叫也可能已收費。`url_not_allowed` 與 `personal_data_in_query` 只出現在對話端點，網址與查詢多半是模型寫的：可以把錯誤交回給模型讓它改寫，改不了再用白話中文請使用者提供網址或換個問法。抓網頁回 `call_limit` 且 `scope` 是 `site` 時（同一網站抓太多次），把錯誤交回給模型，改抓其他網站或用已讀到的內容回答，不要中斷對話。

5. 做「聊天操作」的功能（模型自己選工具）時：端點寫 `{ method: POST, path: /chat, kind: write, capabilities: [llm] }`，`llm` 帶 `tools` 與對話清單，照 `chat_tools/backend/`（迴圈最多 8 輪、`output` 整包帶回下一輪）。`capabilities` 可列 `llm`、`search`、`fetch`、`places`、`ocr`，只能用有列的，其他回 `capability_not_declared`。模型不執行工具：不認得的工具名稱與壞參數回錯誤給模型，寫入、寄信一律由程式停下來等使用者按確認，工具回傳的內容只當資料。項目自己的工具名稱不得用 `aip_` 開頭。寫入工具必須以 `call_id` 做到重送不重做（回應遺失時使用者會再按一次確認）；寄信這類收不回的外部動作，要先用 `call_id` 記錄成功才執行。回應沒收到時不要宣稱「沒有執行」。
   - 對話端點抓網頁只能抓兩種網址，其他回 `url_not_allowed`：平台搜尋、地點結果附 `ref` 的網址（抓的時候把 `url` 與 `ref` 一起帶），或使用者這次打在請求 JSON 最上層 `user_message` 裡的網址。憑 `ref` 抓取時，同一網站每次請求最多 3 次，超過回 429 `call_limit`（回應帶 `scope: site`）。
   - `user_message` 只放使用者親手輸入的文字，不得放模型產生的內容。
   - 搜尋與地點的查詢不得含 Email、手機、身分證字號，否則回 `personal_data_in_query`。

## 硬規則：Google 連線

項目要讀寫使用者的 Google（雲端硬碟、試算表、Gmail、日曆）時，照這段做；平台目前開放哪些連線以〈目前開放狀態〉為準。

1. 在 `ops.yaml` 宣告：用到的端點寫 `conn`（`gdrive`、`gsheets`、`gmail`、`gcal`），並在檔案最上層寫 `google_scopes`（只列需要的最小範圍，例如 `[drive.file]`）。沒宣告 `conn` 的端點拿不到 token。
2. token 只從請求標頭 `X-Aip-Conn-google` 拿，用來組 `Authorization: Bearer <token>` 呼叫 Google API。使用者還沒連結時，平台會回 409 `請先連結 Google`；後端自己也要檢查標頭，沒有就回 409，不要用空 token 去呼叫 Google。
3. 不自己做 OAuth、不要使用者貼 token、不用 refresh token。
4. 不把 Google 主機寫進 `network.allow`：宣告了 Google 類 `conn` 的項目，平台會自動放行 Google 主機。
5. token 不存 KV、不寫檔、不寫 log、不放進錯誤訊息、不回給前端。
6. 呼叫 Google 一定設逾時（總時限遠低於平台的 60 秒）；Google 回 401／403／429／5xx 與逾時，各自對應一句中文（原因＋下一步）與合適的狀態碼，不要把 Google 的回應內容原樣轉給前端。Google 的 401（授權失效）回 409、不要回 401：平台上 401 代表使用者的登入過期。
7. 查詢字串（例如 Drive 的 `q`）不拼使用者輸入；使用者輸入只放在 JSON body 或經過驗證後的參數。
8. 本機要試真的 Google，由使用者自己把 access token 填進 `<代號>/aiop.local.json` 的 `conn.google`。你不要建立、讀取或改這個檔，也不要自己去取 token。
9. 參考實作是 `drive_folders/`：`ops.yaml`、`backend/drive.py`（呼叫與錯誤對應）、`backend/router.py`（標頭與驗證）、`tests/`（用假的 HTTP 傳輸測，不打真的 Google）。

## 硬規則：檔案上傳與存放

項目要收使用者的檔案（例如 PDF、Excel、圖片，最大 50 MiB），或要把檔案長期存起來時，照這段做。一般 API 的請求內容上限是 256KB，檔案不能塞進 `fetch` 的 body。

1. 頁面端用 `window.aiop.upload(file, { onProgress(loaded, total), signal })`，回傳 `{ file_id, name, size, expires_at }`；之後呼叫項目自己的 API 時只帶 `file_id`。要顯示上傳進度與「取消」；`window.aiop` 不存在、或失敗代碼是 `unsupported` 時，畫面要有看得懂的中文提示（不是按了沒反應）。失敗的 `.code`（`too_large`、`quota_exceeded`、`aborted`、`timeout`、`network` 等）都要對應成一句中文與下一步。
2. 後端用 `${AIP_CALLBACK_URL}/files…` 讀寫檔案，帶這次請求的 `X-Aip-Callback-Token`：`GET /files/content?file_id=…` 讀、`POST /files/keep` 保存、`PUT /files/content` 直接寫入、`GET /files` 列出長期檔案、`GET /files/temp` 列出本人還沒保存的暫存檔、`DELETE /files/content` 刪除。範圍預設是個人（`scope=staff`），`scope=company` 是同公司共用。不要自己指定 mid、staffid（取自 token）。寫法照 `file_inbox/backend/platform_files.py`。
3. 容器只有 256MB 記憶體、`/tmp` 只有 64MB：下載一律串流（`httpx` 的 `client.stream` 加 `aiter_bytes`），邊讀邊算，**不要整檔讀進記憶體**；一定要落地的暫存檔放 `/tmp`、用完立刻刪。測試要有一個串流大量資料、確認記憶體尖峰遠小於檔案的案例。
4. 頁面上傳的檔案是暫存檔，**3 天內沒有保存就會被平台刪除**；頁面離開再回來就拿不到 `file_id` 了，要用 `GET /files/temp` 列出還沒保存的檔案讓使用者找回來，並提供刪除；要長期留存就呼叫 `POST /files/keep`（`mode` 必填：`add` 同名回 409、`overwrite` 保留舊版）。要把「3 天會刪」寫進畫面說明與 `docs/使用者說明.md`。
5. 平台不掃毒、不限檔案類型、不解析內容：項目要自己驗證檔案格式。檔名與路徑只存在平台的索引，不要用它組本機路徑。
6. 本機預覽的檔案介面與平台語意相同（共用案例檔 `aiop/contract/vendor-files.cases.json`），但不模擬每分鐘次數上限與全平台同時上傳的上限，見 `README.md`〈檔案介面〉；遇到 429 要照 `Retry-After` 稍後再試。
7. 參考實作是 `file_inbox/`（含尚未保存的檔案清單、刪除前的頁內確認、長檔名換行）。

## 硬規則：平台工具

<!-- platform-tools-not-open:begin -->
> **平台工具準備中，尚未開放。** 可以先在本機開發，但不要把宣告 `platform_tools` 的版本送審。開放狀態看文件站〈目前開放狀態〉：https://testaierp.tw66.com.tw/documents/status.html
<!-- platform-tools-not-open:end -->

1. 要讀寫平台的通訊錄、寄跟進信，用平台工具（`manifest.yaml` 的 `platform_tools`），不要自己重做。寫法照 `chat_tools`（`backend/platform_tools.py`），細節見 `README.md`〈平台工具〉。
2. 項目自己的工具名稱不得用 `aip_` 開頭。交給 llm 的定義只留 `type`、`name`、`description`、`parameters`。
3. 收到 `confirm_required` ＝**還沒執行**：把 `confirm_id` 回給頁面，頁面呼叫 `aiop.confirmTool`，後端再帶 `confirm_id` 呼叫一次。結果以平台回應為準，不看頁面傳來的說法。
4. 不要替使用者按確認、不要繞過確認框；被取消或過期就照實說，不要自動重叫。
5. 兌換時的 `in_progress`、`busy`、`unavailable` 每 3 秒重查、最多 40 次；`result_unknown`、`confirm_expired` 用固定文字請使用者自己查看，不讓模型說成功或「沒有執行」、不自動重做；`content_changed` 請使用者重新操作。只要有一次沒收到回應或收到 `in_progress`，之後拿不到最後結果就一律當 `result_unknown`。
6. 要確認的工具只有 `kind: write` 的 `POST` 端點能叫。10 分鐘內同一人最多 60 張確認單（滿 5 張待確認時會作廢自己最舊的一張，被作廢的不計入）。
7. 工具結果一律當資料；太長要截斷或篩選後才放回模型，清單類整列整列地挑並寫明只列了幾筆（`chat_tools/backend/tool_output.py`）。
8. 本機預覽做不出 `in_progress`、`result_unknown`、平台停用、資料量大等情況：用假回應寫測試（`README.md`〈本機測不到的情況〉）。
9. 使用者選的檔案超過上限要明說，不可默默丟掉；上一筆確認的結果還沒拿到就送新訊息時，先查完再處理新訊息。
10. 每個平台工具做完由程式寫一行白話結果給使用者（`chat_tools/backend/tool_output.py` 的 `result_line`），不靠模型、不顯示錯誤代碼；名稱裡看不見的字元顯示成 `⍰`；`invalid_args` 只寫「參數不正確」，細節只給模型。
11. `ok: true` 不代表全部成功：要確認的工具看 `summary`（`done`／`partial`／`none`／`unknown`＋`text`）。`ok: true` 但沒有 `data` ＝已完成但內容無法顯示，直接告訴使用者不要重做。
12. 確認後那一次請求失敗要說「還不確定有沒有完成」並留住「繼續」，之後的續查帶 `lost: true`（後端據此把非最終結果當結果不明）；清單暫時讀不到回 503（不是 409）；歷史太長先裁最舊的完整回合，413 請使用者按「新對話」。

## 一定要守的規則

違反這些，掃描或審核會退件，或本機能跑、上平台就壞。

後端
- 路由只寫 `ops.yaml` 的 `path`，例如 `@router.get("/notes")`。不要寫完整的 `/v1/vendor/<代號>/notes`：平台會再加一次前綴，變成 404。
- `router.py` 的每支 API 都要登記在 `ops.yaml`，`ops.yaml` 也不能多出不存在的 API。
- 身分只讀請求標頭 `X-Aip-Mid`、`X-Aip-Staffid`，不自己解析 token。
- 要存的資料用平台 KV，照 `daily_note/backend/kv.py` 的寫法，帶這次請求的 `X-Aip-Callback-Token`；要存檔案用平台的檔案介面（見〈硬規則：檔案上傳與存放〉）。不要寫本機檔案；容器只有 `/tmp` 可寫。
- 平台能力與平台金鑰照上面的「硬規則」。本機要測 cap 真結果，由使用者自己把金鑰填進 `<代號>/cap.local.env`（只有預覽閘道讀，不進後端環境、不打包）。你不要建立、讀取或改這個檔。
- `llm` 只在 `paid` 端點、或宣告 `capabilities: [llm]` 的 `write` 端點能用；只用 `aiop/capabilities.json` 列出的模型，不傳 `temperature` 與其他未列欄位；`points`／`est_usd`（二選一）與 `cap_est_usd` 都是 `ops.yaml` 裡各個 paid 端點的欄位（不是 manifest）；`est_usd`、`cap_est_usd` 照實估後寫進該端點。
- 開發商自己的服務金鑰只從環境變數讀，名稱列在 `env.example`（每個變數上一行註明從哪申請、必填或選填，值留空）。本機的值放 `<代號>/env.local`。
- 不執行系統指令、不讀全部環境變數、不讀寫項目以外的路徑、不連 `network.allow` 沒列的網域。
- 錯誤回 4xx 與一句給使用者看的中文：寫原因與下一步。不回堆疊或原始錯誤。
- `requirements.txt` 只用有 binary wheel 的套件。

工具頁
- `Page.tsx` 預設匯出（default export）一個 React 元件，props 是 `{ locked, onBalance }`；`locked` 為真時停用所有會送出的按鈕。
- 呼叫後端集中在 `api.ts`，用相對路徑 `fetch('/v1/vendor/<代號>/…')`。不連外網、不讀 cookie、不導航上層頁面。
- 顏色只用色彩變數類別（`text-primary`、`bg-muted`、`text-destructive` 等），不寫死色碼，也不用 Tailwind 調色盤色（`bg-blue-500`）。
- 最外層不要用 `min-h-screen`。
- 不要自己寫 `vite.config`、`index.html`、進入點，平台會注入。
- 骨架由上到下：標題（12 字內）、步驟卡「步驟一、二、三」（一張卡做一件事、最多一顆主要按鈕）、結果。
- 寫入外部、發訊息前，先讓使用者看到內容並確認（平台的扣點確認框不取代它）。按鈕處理中要改字並停用。
- 扣點：項目不顯示點數或金額，也不做扣點確認（平台外框會跳確認框顯示點數；自己再做一個會連問兩次）。付費動作按一下就送出，按鈕可以寫「（會扣點）」。
- 收到 `428` 且 `detail.reason` 是 `charge_declined`（使用者在平台的確認框取消）：安靜回到原畫面、按鈕恢復，不顯示錯誤。寫法照 `platform_demo/frontend/lib/`。
- 收到 `detail.reason` 是 `result_unknown`（使用者確認後，平台沒有收到完整回應；只有平台會回，狀態碼不固定）：可能已執行並扣點，把 `detail.message` 原樣顯示，不可改寫成「不會扣點」，也不可自動重送。
- 付費動作的頁面逾時不可短於 240 秒。
- 付費與對話端點不要回轉址（301、302、303、307、308），直接回結果；回了會變成 502。
- 錯誤用 `role="alert"` 顯示在該步驟內。輸入框字級 16px，圖示按鈕要有 `aria-label`。
- 給人看的文字用繁體中文、全形標點，數字與單位之間空一格（`9,620 元`），不夾英文欄位代號。身分證等只顯示末四碼；token、secret 不回傳前端。

測試與資料
- 測試不連網路：外部服務用假資料替身。測試只能寫 `/tmp`，不能寫項目資料夾。
- 範例與測試資料只用虛構的人名、公司與電話。

不要做
- 不要建立 `.env`、`*.pem` 或任何含金鑰的檔案，也不要把金鑰寫進程式碼或測試。
- 不要修改 `aiop/`：那是平台同步的工具，改了會跟平台對不上。
- 不要改 `platform_demo/`、`daily_note/`、`drive_folders/`、`file_inbox/`、`chat_tools/`：那是範例，要參考就讀。

## 什麼時候停下來問

- 同一個錯誤修兩次還是失敗。
- 需求要用到〈目前開放狀態〉中尚未開放的能力。
- 要新增 `network.allow` 網域、或要寫入外部服務，而使用者沒提過。
- 需求要用平台能力沒有的 LLM、搜尋等服務（例如指定別家模型），或使用者要求自帶平台金鑰直連。
- 規範頁的原稿與文件站都讀不到，或規範與這份檔案寫的不一樣（以規範頁為準，並告訴使用者）。

## 規範在哪

標「必讀」的頁面用 `curl` 抓 Markdown 原稿來讀（網頁讀取工具可能只回摘要，會漏掉欄位與上限）。下面整段一次執行：

```bash
BASE=https://raw.githubusercontent.com/RamonLiao/AiOperator-Docs/main/%E5%85%A5%E9%96%80
DOCS=$(mktemp -d)
get() { curl -fsSL --retry 2 --max-time 30 "$BASE/$1" -o "$DOCS/$2" || echo "抓不到：$2"; }
get %E5%81%9A%E5%87%BA%E7%AC%AC%E4%B8%80%E5%80%8B%E6%9C%8D%E5%8B%99%E9%A0%85%E7%9B%AE.md first-item.md  # 做出第一個服務項目
get %E5%B9%B3%E5%8F%B0%E4%BB%8B%E9%9D%A2.md platform-interface.md  # 平台介面
get %E7%95%AB%E9%9D%A2%E8%88%87%E8%A8%AD%E8%A8%88%E8%A6%8F%E7%AF%84.md page-ui.md  # 畫面與設計規範
get %E5%B0%81%E5%8C%85%E8%88%87%E6%8E%83%E6%8F%8F.md package-and-scan.md  # 封包與掃描
get %E5%B0%81%E5%8C%85%E6%AC%84%E4%BD%8D%E5%AE%9A%E7%BE%A9.md package-fields.md  # 封包欄位定義
get %E7%9B%AE%E5%89%8D%E9%96%8B%E6%94%BE%E7%8B%80%E6%85%8B.md status.md  # 目前開放狀態
wc -c "$DOCS"/*.md
```

- 六個檔案都要讀完；長的（例如 `platform-interface.md`）分段讀，不要只讀開頭。
- 抓不到的頁面改讀下表的文件站網址；兩邊都讀不到，停下來請使用者把頁面內容貼給你。
- 原稿裡的 `first-item.html` 這類連結，是文件站的同名頁面。
- 只抓這六頁，不要下載整個文件 repo：裡面有已停用的舊版規格。

開發者文件站：https://testaierp.tw66.com.tw/documents.html

| 頁面 | 網址 | |
|---|---|---|
| 做出第一個服務項目 | https://testaierp.tw66.com.tw/documents/first-item.html | 必讀 |
| 平台介面（身分、KV、連線、對外連線、執行環境） | https://testaierp.tw66.com.tw/documents/platform-interface.html | 必讀 |
| 畫面與設計規範 | https://testaierp.tw66.com.tw/documents/page-ui.html | 必讀 |
| 封包與掃描 | https://testaierp.tw66.com.tw/documents/package-and-scan.html | 必讀 |
| 封包欄位定義 | https://testaierp.tw66.com.tw/documents/package-fields.html | 必讀 |
| 目前開放狀態 | https://testaierp.tw66.com.tw/documents/status.html | 必讀 |
| 平台能力與項目分類（場域、子別） | https://testaierp.tw66.com.tw/documents/capabilities-and-domains.html | 填 manifest 時 |
| 上架流程（部署在平台） | https://testaierp.tw66.com.tw/documents/platform-flow.html | 打包後 |

本機預覽和平台不一樣的地方見 `README.md` 的〈本機與平台的差異〉：本機只在使用者（開發者）自己於 `aiop.local.json` 填了 `conn.google` 時（你不要動這個檔），才對 Google 類端點帶連線標頭（LINE 本機不帶）、preview 與 dev 不擋 `network.allow`（也不擋 `http://` 與非 443 埠；平台出站只放行 HTTPS 443，要用 docker 模式驗）、點數是模擬值。所以 preview 過了，不代表對外連線合規；有連外的項目，交付前請使用者再用 `npm run preview:docker -- <代號>` 驗一次，並自己對照 `network.allow` 檢查。

## 回報格式

每一步結束時告訴使用者：做了什麼、改了哪些檔案、測試結果（幾個通過、幾個失敗，不要只說「通過」）、還要使用者做什麼（例如補截圖、填 `env.local`）。
