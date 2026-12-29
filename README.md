# AI 營運官 項目開發新手包

<!-- demo:start -->
## 先看這裡

### 這包是什麼

`platform_demo`（平台能力示範）把平台的 15 種能力各做一個例子。它是示範，整包不能直接上傳，代號 `platform_demo` 也不能拿去上架。

### 兩種開工方式

- 用到平台能力、Google、LINE、外部服務：`npm run pick -- <代號> --with <能力,能力>`，從 `platform_demo` 挑出需要的能力。
- 從最小範例開始：`npm run new -- <代號>`，複製 `daily_note`（每日筆記，只用到資料存放與文字生成（LLM））。

做好後用 `npm run pack -- <代號>` 打成 zip，上傳的是這個 zip。

### 安裝與預覽

```bash
npm install
npm run preview -- platform_demo
```

打開 <http://localhost:5170>。第一次會安裝前端套件並建立 Python 環境，要等一下。

本機預覽時想用 curl 直接試 API，要帶標頭 `X-Aiop-Frame: 1`，否則回 403「請從工具頁操作」（也不要帶其他網站的 `Origin`）；例：`curl -H 'X-Aiop-Frame: 1' http://localhost:5170/v1/vendor/platform_demo/setting`。

### 挑能力做自己的項目

```bash
npm run pick -- --list
npm run pick -- my_item --with kv,files
npm run preview -- my_item
```

- `npm run pick` 只留你挑的能力，權限、網域、環境變數也只留對應的部分。
- 挑出的項目附的是示範截圖（`docs/screenshots/`），上架前須換成自己項目的畫面。
- 想手動移除某個能力，照 [能力對照與移除.md](能力對照與移除.md)。

### 測試與打包

```bash
npm run test -- my_item
npm run pack -- my_item
```

`npm run pack` 產出的 zip（`<代號>-<版本>.zip`）放在你執行指令的資料夾，也就是工作區根目錄，不在項目資料夾裡。

### 上傳 AiHub

步驟見文件站〈上架流程（部署在平台）〉：https://testaierp.tw66.com.tw/documents/platform-flow.html

上傳前：

- 項目代號全平台唯一，不能用 `platform_demo`。
- `manifest.yaml` 的 `display_name`、`short_desc`、`domain`、`subdomain`、`pain`、`vendor`、`contact` 是示範值，須改成自己的。
- 環境變數須在部署前填好（`env.example` 列出有哪些）。上架後要改環境變數，就得加版號（`manifest.yaml` 的 `version`），重新走一次上架。
- 五種 Google 權限是整包授權，你的項目只留用得到的。
- `drive.file` 以整個平台為單位，程式加的標記只用來篩選，不是安全隔離。
- 上傳 AiHub 後的掃描會出現「程式中出現外部網域」警告（Google、TDX），不影響結果；本機打包不會出現，沒用到這些服務的項目也不會有。

本機與測試機各驗什麼，逐項見 [能力對照與移除.md](能力對照與移除.md)：

- 本機完整可試：個人設定與公司公告、上傳、保存與刪除檔案、網頁抓取、CSV 下載與三種畫面
- 沒填金鑰時用假資料（金鑰填在項目資料夾的 `cap.local.env`，不是 `env.local`）：圖片文字辨識（OCR）、地點搜尋、網頁搜尋
- 須在測試機驗：文字生成（LLM）、Google 日曆、Google 雲端硬碟、Google 表單、Gmail 寄信、Google 試算表、LINE 傳訊息、外部服務（TDX 高鐵車站）（本機沒填自己的金鑰或 token 時連不到真服務）
<!-- demo:end -->

在自己電腦上開發、預覽、測試「AI 營運官」服務項目，打包成 zip 後上傳到 Hub。
內附四個範例項目：`platform_demo`（平台能力示範，見上方〈先看這裡〉）、`daily_note`（每日筆記，用平台的儲存空間與 LLM 能力，可一行指令複製成自己的項目）、`drive_folders`（雲端硬碟資料夾，示範 Google 連線）和 `file_inbox`（檔案收件匣，示範大檔上傳與檔案存放）。另有對話範例 `chat_tools`（記事對話小幫手，示範工具呼叫，見下方〈對話與工具呼叫〉）。

開發者文件站：https://testaierp.tw66.com.tw/documents.html（正式站上線後改為 https://aierp.tw66.com.tw/documents.html）

## 需求

- 已驗證：macOS（arm64／amd64）。Linux 沒有實測；Windows 請在 WSL 裡使用
- Node.js 22 以上
- Python 3.13（指令需為 `python3.13`）。沒有的話：
  - macOS：`brew install python@3.13`
  - 或用 uv：`uv python install 3.13`
- 平常不需要 docker；只有 `npm run preview:docker`（驗證對外連線限制）才需要 Docker Desktop 或 Docker Engine

## 快速開始

```bash
npm install
npm run preview -- daily_note
```

**第一次會比較慢**：會安裝前端套件與建立 Python 環境（`daily_note/.venv`），請等終端機印出「已啟動」。
第一次 `npm run preview` 會安裝範例前端套件，npm 可能印出 vulnerabilities 提示，那是範例前端依賴的 audit 結果，本機預覽可忽略。

打開 <http://localhost:5170>，會看到 daily_note 的畫面。新增一筆筆記、按「儲存」、重新整理，筆記還在。

### 想試「整理摘要」

「整理摘要」走平台能力 `/cap/llm`，項目本身不放金鑰。要在本機真的跑出摘要，在 `daily_note/cap.local.env` 填：

```
OPENAI_API_KEY=你的金鑰
```

`cap.local.env` 只有預覽閘道會讀，不會進 git、也不會被打包。沒填時按「整理摘要」會回 503（暫時無法使用）、不扣點。

### 畫面上的「鎖定狀態」

`locked` 是文件定義的「停用操作」狀態，平台目前不會傳 `true`；點數不足時平台一律回 `402`，頁面要自己處理 `402`。
標題列的「鎖定狀態」按鈕只是讓你檢查頁面在 `locked` 時的樣子：切成「開」看按鈕是否正確停用，切回「關」恢復。

## 第二個範例：`drive_folders`（Google 連線）

`drive_folders` 在使用者的 Google 雲端硬碟「建立資料夾」，並列出這個項目建過的資料夾，是 Google 連線（`ops.yaml` 的 `conn: gdrive` 與 `google_scopes`、後端讀 `X-Aip-Conn-google` 標頭）的最小寫法，要做用到 Google 的項目可以照著抄。平台目前開放哪些連線，以文件站〈目前開放狀態〉為準：https://testaierp.tw66.com.tw/documents/status.html

本機預覽要先在 `drive_folders/aiop.local.json` 填 Google access token（取得與格式見下方〈Google 連線（`conn.google`）〉）：

```json
{ "conn": { "google": "ya29.你的-access-token" } }
```

```bash
npm run preview -- drive_folders
```

- **沒填 `conn.google`**：兩個步驟的區塊都會顯示「請先連結 Google」，請求不會送到後端；終端機會提示怎麼填。
- **填了但 token 無效或過期**：後端收得到標頭、轉去問 Google，畫面顯示「Google 授權已失效，請重新連結 Google 後再試」。
- **填了有效 token**：token 要有雲端硬碟的 `drive.file` 範圍。建立的資料夾會真的出現在那個帳號的雲端硬碟，清單只列這個項目建立時加上標記的資料夾（`drive.file` 以授權的應用程式為單位，不是單一項目；範圍是透過 AI 營運官建立或使用者選給它的檔案）。
- 清單裡的網址是可選取複製的文字，不是連結：項目頁在沙箱裡，另開的分頁會繼承沙箱而無法使用雲端硬碟。
- 這個項目不扣點、不用 KV、不用平台能力，`manifest.yaml` 不寫 `network.allow`（Google 主機由平台自動放行）。

測試與打包：`npm run test -- drive_folders`、`npm run pack -- drive_folders`；測試用假的 HTTP 傳輸，不會打到 Google。

`npm run new` 仍是複製 `daily_note`，不會複製 `drive_folders`。

## 第三個範例：`file_inbox`（大檔上傳與檔案存放）

`file_inbox` 示範部署在平台的項目怎麼收大檔：頁面用 `window.aiop.upload(file, { onProgress, signal })` 把檔案（最大 50 MiB）交給平台，拿到 `file_id`；項目自己的 API 只收 `file_id`（一般 API 的請求內容上限 256KB 不受影響），後端用 `${AIP_CALLBACK_URL}/files…` 向平台串流讀檔、保存、列出、刪除。

```bash
npm run preview -- file_inbox
```

打開 <http://localhost:5170>：選檔 → 上傳（顯示進度）→ 後端串流讀回並顯示大小與 SHA-256 → 按「保存」→ 下方列出已保存的檔案；重新整理後仍在。上傳後還沒保存的檔案，重新整理後會列在「尚未保存的檔案」，可以保存或刪除；已保存的檔案也可以刪除（刪除前都要再確認一次）。畫面上的大小一律用 MB（1 MB＝1048576 位元組）。測試：`npm run test -- file_inbox`（測試用假的平台回呼，不開網路）。

- 檔案放在 `<項目>/.aiop-data/files/`（與 `kv.json` 同層，不會被打包、已列 `.gitignore`），磁碟上的檔名只有 `file_id`；索引壞了預覽會在啟動前報中文錯誤，**不會自動清空你的檔案**。
- 平台**不掃毒、不限檔案類型、不解析內容**：要處理 PDF、Excel 等的項目，請自己驗證格式。
- 上傳的檔案是暫存檔，**3 天內沒有保存就會被刪**（讀取時判斷，到期後讀、保存都回 404）；後端呼叫 `POST /files/keep` 才變成長期檔案。
- 容器只有 256MB 記憶體、`/tmp` 只有 64MB：讀檔一律串流處理，邊讀邊算，**不要整檔讀進記憶體，也不要寫進 `/tmp` 後不刪**。`file_inbox/backend/platform_files.py` 是串流讀取的寫法。


## 做自己的項目

```bash
npm run new -- my_first_tool
npm run preview -- my_first_tool
```

`npm run new` 會把 `daily_note/` 複製成 `my_first_tool/`（不含 `.venv`、`node_modules`、`dist`、`env.local`、`cap.local.env`、`aiop.local.json`、隱藏檔（含 `.aiop-data`）、zip），並把複製出來的文字檔裡出現的 `daily_note` 全部換成你的代號（二進位檔，例如截圖，原樣不動）。主要有：

- `manifest.yaml` 的 `name`（`version` 同時重設為 `0.1.0`）
- `ops.yaml` 的 `prefix`
- `frontend/api.ts` 的路徑前綴
- `SKILL.md`
- 後端程式裡的 logger 名稱

項目代號規則：`^[a-z][a-z0-9_]{2,63}$`（小寫英文開頭，只能小寫英文、數字、底線，長度 3 到 64）。代號不合規則或資料夾已存在時，會直接報錯、不產生任何東西。

換名之後，**這些要自己改**（new 不會幫你改內容）：

- `docs/使用者說明.md` 與 `docs/screenshots/`：換成你的項目說明與截圖
- `schemas/request.json`、`schemas/response.json`：依你的 API 修改
- `SKILL.md` 的內容（說明、範例）
- `frontend/Page.tsx`（畫面）與 `backend/`（Python 後端）
- `manifest.yaml` 的 `display_name`、`short_desc`、`vendor`、`contact` 等欄位
- `env.example`：列出你的項目需要的環境變數（只列名稱，不放值）

資料夾名稱必須與 `manifest.yaml` 的 `name` 相同，否則 preview、dev、test、pack 都會直接報錯。

## 交給 AI 開發

`AGENTS.md` 是給 AI 開發工具（Claude Code、Cursor、Codex 等）讀的規則與步驟：做的順序、一定要守的規則、什麼時候停下來問，以及規範頁怎麼抓。在這個資料夾啟動 AI 開發工具後，第一句請它先讀 `AGENTS.md`。

要給 AI 的提示詞（示範項目、自己的項目各一份）見開發者文件站的〈快速上手：交給 AI 做服務項目〉：https://testaierp.tw66.com.tw/documents/quickstart-ai.html

## dev 與 preview 的差別

| 指令 | 用途 |
|---|---|
| `npm run dev -- <項目>` | 開發用。畫面有 HMR 熱更新；外框頁會顯示黃色提示。寬鬆的是前端的內容安全限制：允許熱更新需要的行內 script、行內 style 與 websocket |
| `npm run preview -- <項目>` | 上傳前驗收。畫面先 build，限制與平台相同 |

dev 模式下畫面空白時，請看終端機的錯誤訊息（例如語法錯誤）。
上傳前務必先跑一次 preview。

## 測試

```bash
npm run test -- <項目>
```

會執行項目內的前端測試（vitest，若有）與後端測試（pytest）。

## 打包與上傳

```bash
npm run pack -- <項目>
```

會在目前資料夾產出 `<name>-<version>.zip`，上傳到平台即可。打包前會先照平台上架的規則檢查，不符就用中文列出原因、不產 zip：

- **必填**：`manifest.yaml`、`SKILL.md`、`ops.yaml`、`schemas/request.json`、`schemas/response.json`、`backend/router.py`、`frontend/Page.tsx`、`frontend/api.ts`、`frontend/package.json`、`frontend/package-lock.json`、`docs/使用者說明.md`，以及 `tests/`、`docs/screenshots/` 底下至少各一個檔案。`version` 不是 `1.0.0` 時，還要有 `CHANGELOG.md`。`backend/requirements.txt` 也是必填：平台上傳後會用它安裝套件並跑測試，缺檔上架掃描就失敗（沒有第三方套件就放一個空檔或只有英文註解的檔；平台不收非 ASCII 字元，連註解也不行）。
- **`frontend/package.json` 必須列出**（`dependencies` 或 `devDependencies` 任一處）：`react`、`react-dom`、`vite`、`@vitejs/plugin-react`、`typescript`、`tailwindcss`、`@tailwindcss/vite`。
- **不能放**：`.env*`（變數名稱請寫在 `env.example`）、`.pem`、符號連結、最上層的 `data/` 資料夾、編譯過的二進位檔（`.exe`、`.so`、`.pyc`、`.whl`、`.wasm` 等副檔名，或檔案開頭是 ELF、Windows 執行檔、Mach-O、Java class、WebAssembly 的檔案）、`.npmrc`、`yarn.lock`、`npm-shrinkwrap.json` 等會改變套件來源的設定檔、檔名含反斜線或以 `C:` 這類磁碟代號開頭的檔案。
- **平台要能掃描每個檔案**：除了圖檔、字型、壓縮檔、Office 文件、音訊等（`.png`、`.jpg`、`.gif`、`.webp`、`.ico`、`.pdf`、`.zip`、`.gz`、`.woff`、`.woff2`、`.ttf`、`.otf`、`.avif`、`.docx`、`.xlsx`、`.pptx`、`.mp3`、`.wav`、`.m4a`、`.ogg` 這類副檔名）以外，單一檔案不能超過 1MB，內容也不能含 NUL 字元（例如 `.coverage`、資料庫檔），否則打包會報錯並指出檔名。
- **套件來源只能走官方 registry**：`frontend/package-lock.json` 每個套件的 `resolved` 都要以 `https://registry.npmjs.org/` 開頭；`frontend/package.json` 的相依不能寫 git、file、http 規格或 `user/repo` 簡寫。
- **`.key` 檔**：平台不會因為副檔名擋下它，所以打包只警告；但內容如果含 `-----BEGIN … PRIVATE KEY-----`，平台的金鑰掃描仍會判失敗。
- **`manifest.yaml`、`ops.yaml`**：照上架時的欄位規則檢查（與 `npm run preview` 啟動時相同）。
- **`backend/requirements.txt`**：每行只能是 `套件名` 或 `套件名[extras]` 加版本條件（例如 `requests>=2.31,<3`）。選項（`-r`、`--index-url`…）、網址、環境標記（`;`）、續行、非 ASCII 字元（含註解）、超過 1MiB 都不收。
- **大小**：zip 不超過 50MB（平台部署時從上架平台下載的上限；上傳端雖放寬到 64MB，以較嚴的 50MB 為準）；檔案數最多 4096 個（檔案加資料夾合計不超過 5000）；單一檔案不超過 64MB；解壓後總計不超過 256MB；每個檔案的壓縮比不超過 100。

不會進 zip 的：`node_modules`、`dist`、`__pycache__`、`.git`、`.venv`、`.aiop`、`.aiop-data`、`.DS_Store` 與工具快取（`.pytest_cache`、`.mypy_cache`、`.ruff_cache`）、`env.local`、`cap.local.env`、`aiop.local.json`（含大小寫變體）、`*.zip`。其他以 `.` 開頭的檔案（例如 `.gitignore`）會照常打包。

## 平台能力（cap）在本機

項目後端要用平台能力（搜尋、抓網頁、LLM、OCR、地點）時，一律打 `${AIP_CALLBACK_URL}/v1/capabilities/<kind>`（舊路徑 `/cap/<kind>` 照常可用），`<kind>` 是 `search`、`fetch`、`llm`、`ocr`、`places`，並帶這次請求的 `X-Aip-Callback-Token`（寫法同 KV）。本機預覽會在同一個閘道上提供這些端點，錯誤格式與處理順序照平台（錯誤一律 `{"error":"<code>"}`）。每個能力的欄位、上限與錯誤碼見 `aiop/capabilities.json`。

| kind | 沒填金鑰 | 填了金鑰 | 金鑰變數 |
|---|---|---|---|
| `llm` | 回 503 `unavailable`，終端機提示要填哪個變數（本機不提供假文字） | 轉到 OpenAI；可用 `OPENAI_BASE_URL` 指到相容服務 | `OPENAI_API_KEY`、`OPENAI_BASE_URL` |
| `ocr` | 固定的假文字（每頁一段） | 用同一把 OpenAI 金鑰辨識 | `OPENAI_API_KEY` |
| `search` | 固定的假結果 | 打 Brave | `BRAVE_API_KEY` |
| `places` | 固定的假結果 | 打 Google Places | `GOOGLE_PLACES_API_KEY` |
| `fetch` | 本機真的去抓（大小、逾時、內網位址的限制同平台） | — | — |

金鑰填在 `<項目>/cap.local.env`（一行一個 `名稱=值`）。這個檔只有預覽閘道會讀，**不會**進項目後端的環境變數、不會被打包、已列 `.gitignore`：平台上的項目也拿不到平台金鑰，所以不要把這些金鑰放進 `env.local`，也不要在項目程式裡直接呼叫 OpenAI。

規則和平台一樣，金鑰再能用也繞不過去：
- `llm` 只能用 `aiop/capabilities.json` 列出的模型，其他模型回 400 `model_not_allowed`。
- 不接受 `temperature` 與未知欄位，回 422 `invalid_body`。
- 每次請求的 `fetch`／`search` 等有呼叫次數上限，超過回 429 `call_limit`。

`daily_note` 的「整理摘要」走 llm 能力，金鑰放 `<項目>/cap.local.env`；沒有金鑰時 llm 回 503。自己的項目也請這樣做，不要在項目程式裡自帶金鑰。

## 對話與工具呼叫（`chat_tools`）

`llm` 能力可以讓模型「選工具」：請求帶 `tools`（只收 `function` 型別）與對話清單 `input`，回應多 `output`。平台不執行工具、不保存對話；項目自己執行後，把 `output` 原樣放回，再接上 `function_call_output` 送下一輪。欄位與上限見 `aiop/capabilities.json`。

```bash
npm run preview -- chat_tools
```

本機要先在 `chat_tools/cap.local.env` 填 `OPENAI_API_KEY`。試試「幫我記下週三要開會」（會先請你按確認）與「我記了什麼事？」。

- 端點寫成 `{ method: POST, path: /chat, kind: write, capabilities: [llm] }`。`capabilities` 只有 `POST` 的 `write` 端點能寫，可列 `llm`、`search`、`fetch`、`places`、`ocr`，只能用有列的能力。
- 這種端點抓網頁只能抓兩種網址，其他回 403 `url_not_allowed`：平台搜尋、地點結果附 `ref` 的網址（地點是 `website` 與 `website_ref`；抓的時候帶 `url` 與 `ref`），或使用者這次打在請求 JSON 最上層 `user_message` 裡的網址。`user_message` 只放使用者親手輸入的文字，不得放模型產生的內容。
- 這種端點的搜尋與地點查詢不得含 Email、手機、身分證字號，否則回 400 `personal_data_in_query`。
- `chat_tools/backend/tool_dispatch.py` 是工具分派器：項目自己的工具名稱不能用 `aip_` 開頭；不認得的名稱不執行；寫入類工具一律先停下來等使用者確認。
- `chat_tools` 也接了平台工具（查名片、存名片、讀名片照片），見下一節。試試「查我的名片」與「幫我存王先生的名片」。

## 平台工具（`platform_tools`）

<!-- platform-tools-not-open:begin -->
> **平台工具準備中，尚未開放。** 可以先在本機開發，但不要把宣告 `platform_tools` 的版本送審。開放狀態看文件站〈目前開放狀態〉：https://testaierp.tw66.com.tw/documents/status.html
<!-- platform-tools-not-open:end -->

平台有現成的工具（讀通訊錄、存名片、讀名片照片、寄跟進信…），項目不必自己重做。要改資料、寄東西或扣點的工具，**一律由平台跳確認框**，使用者按了才執行。部署在外部的項目、排程與背景工作不支援。

做用到平台工具的項目：

- 從 `chat_tools` 複製開始（`npm run new` 產生的是記事範例，沒有接平台工具）。
- `backend/requirements.txt` 要保留 `pytest`。
- 不用 AI、按鈕直接觸發的做法看文件站〈不用 AI 的項目〉：https://testaierp.tw66.com.tw/documents/platform-interface.html#不用-ai-的項目按鈕直接觸發

### 宣告

`manifest.yaml`：

```yaml
platform_tools: [business_card_contacts, card_followup]   # 1 到 10 個項目代號，不可重複
```

有哪些代號、每個代號有哪些工具與參數，看 `aiop/platform-tools.json`。每個版本只拿得到自己上架時的工具清單；平台之後新增的工具，要出新版才用得到。

### 後端呼叫

只能在一次使用者請求進行中呼叫，帶這次請求的 `X-Aip-Callback-Token`。

- `GET ${AIP_CALLBACK_URL}/v1/tools` → `{"tools":[{"type","name","description","parameters","title","item","confirm","input"}]}`。交給 llm 的 `tools` 只能留 `type`、`name`、`description`、`parameters`。
- `POST ${AIP_CALLBACK_URL}/v1/tools/call`

| 情況 | 送 | 回 |
|---|---|---|
| 讀取類 | `{"name","args"}` | `{"ok":true,"data":…}` 或 `{"ok":false,"error":{"code","message"}}` |
| 要確認，第一次 | 同上 | `{"ok":false,"confirm_required":true,"confirm_id":"…","expires_in":600}`，**還沒有執行** |
| 使用者確認後 | `{"confirm_id"}`（不得帶 `name`、`args`） | 執行結果，格式同第一列，另多一欄 `summary` |

要確認的工具執行後，結果多一欄 `summary`（和 `ok` 同層；讀取類沒有）：

```json
{"ok": true, "data": {"sent": 3, "remaining": 2}, "summary": {"status": "partial", "text": "已寄 3 封、失敗 1 封、還剩 2 封"}}
```

**`ok: true` 只代表有執行，不代表全部成功**，要看 `summary.status`：`done`（已完成）、`partial`（部分完成）、`none`（沒有完成）、`unknown`（結果不明，不能自動重做）。`summary.text` 是給使用者看的中文一句，結果列直接用它，不要自己解析 `data`，也不要讓模型決定。

`aip_card_append` 回 `{added, rows}`、`aip_card_update_row` 回 `{rows}`，`rows` 只有受影響的那幾列，不回整本。`aip_card_list` 帶 `owner` 讀別人或全公司時，列裡沒有 `_row`（那是別人的列號，不能拿來改）。結果太大或無法讀取時是 `ok: true` 但沒有 `data`：直接告訴使用者已完成、內容無法顯示、不要重做，不要當錯誤交給模型。

帶檔案的工具（`input` 是 `files`）用 multipart：`name`、`args`、`files`；第二次呼叫送 `confirm_id` 與**同一批檔案**。

頁面：`const { status } = await aiop.confirmTool(confirmId)`，`status` 是 `approved`、`declined`、`expired` 或 `busy`（已經有框開著，稍後再叫）。不管是哪一個，後端都用 `confirm_id` 呼叫一次向平台查結果；**不要相信頁面說「已確認」**。工具確認框放到確認單過期沒按，回 `expired`，不計入連續取消；和扣點框一樣，使用者操作過頁面前兩種框都不再跳，這段時間要問的工具直接回 `expired`（已勾「不再詢問」的照舊放行）。瀏覽器回報不出使用者有沒有操作時，逾時改算一次取消。

完整迴圈（照 `chat_tools` 抄：`backend/platform_tools.py`、`backend/tool_dispatch.py`、`frontend/Page.tsx`）：

```
使用者說話 → 後端問 llm → llm 選工具 → POST /v1/tools/call
  讀取類：拿到結果，交回 llm
  要確認：拿到 confirm_id，結束這次請求，回給頁面
頁面 aiop.confirmTool(confirm_id) → 再打後端一次
後端 POST /v1/tools/call {"confirm_id"} → 拿到結果，交回 llm
```

### 哪些端點能叫

讀取類任何端點都能叫；要確認的工具只有 `kind: write` 的 `POST` 端點能叫，其他回 403 `tool_not_allowed_here`。

### 錯誤碼與處理

入口層的錯誤是 `{"error": 代碼, "message": 中文}`；工具本身的錯誤在 `{"ok":false,"error":{…}}` 裡。

| 代碼 | 意思 | 怎麼做 |
|---|---|---|
| `not_confirmed`、`declined` | 還沒確認、使用者取消，沒有執行 | 照實告訴使用者與模型，不要自動重叫 |
| `confirm_expired` | 過期或不存在；也可能是做完太久、結果已不保留 | 用固定文字：「查不到這筆動作，可能已過期。如果剛才按過確認，請先查看有沒有完成，再決定要不要重做。」 |
| `in_progress` | 還在執行 | 每 3 秒用同一個 `confirm_id` 重查，最多 40 次 |
| 兌換時的 `busy`、`unavailable` | 一時忙碌，還沒有結果 | 同樣每 3 秒重查，不要當成最後結果 |
| `result_unknown` | 不確定有沒有完成 | 請使用者自己查看；不要說成功、不要自動重做 |
| `content_changed` | 確認之後內容變了，沒有執行 | 請使用者重新操作 |
| `files_changed` | 第二次帶的檔案不同 | 帶同一批檔案 |
| `insufficient_points` | 點數不足（開單前就回） | 請使用者儲值 |
| `content_too_large` | 單張確認單超過 1MB，沒有開單 | 請使用者分批 |
| `invalid_args` | 參數不正確 | `message` 交給模型修正；給使用者只寫「參數不正確」 |
| `too_many_confirms`、`call_limit`、`busy` | 超過上限 | 稍後再試 |
| `scope_not_allowed` | 只有公司管理員能讀別人的資料 | 不要帶 `owner` |
| `tools_not_declared`、`tools_disabled`、`item_not_enabled`、`unknown_tool` | 沒宣告、平台停用、公司沒開通、沒有這個工具 | 對話照常，只是沒有這個工具 |

工具頁沒收到後端的回應（斷線、逾時）時，之後的續查要帶 `lost: true`：那是一個新請求，後端不記得掉過回應，不帶的話停用、查無工具會被說成沒有執行，使用者就再做一次。

兌換時只要有一次沒收到回應（或收到 `in_progress`），這個動作就可能已經做了：之後除非拿到執行結果、`content_changed`、`declined` 或 `not_confirmed`，一律當 `result_unknown`，不可以說「沒有執行」。

其他代碼見 `aiop/platform-tools.json` 的 `errors`。

### 上限與注意事項

- 一次請求最多叫 60 次工具、列 20 次清單、同時 4 個。
- 確認單 10 分鐘內要開始執行；每人每項目同時最多 5 張待確認或已確認未執行。滿了再開單：自己最舊的**待確認**單作廢（之後兌換回 `confirm_expired`），新的照開；5 張都確認過還沒執行才回 `too_many_confirms`。**10 分鐘內同一人最多 60 張確認單**（不分狀態；滿 5 張待確認時會作廢自己最舊的一張，被作廢的不計入）。
- 一次最多存 200 張名片；會扣點的工具同一人同時只能跑一個，請依序呼叫。
- 宣告 `platform_tools` 的項目，`kind: write` 的端點（不論有沒有宣告 `capabilities`）同一人同時最多 2 個請求，合計超過回 429「上一個動作還在處理中，請稍候再送」；本機預覽相同。數值見 `aiop/capabilities.json` 的 `limits.write_max_per_user`。
- 工具結果可能很長（通訊錄最多 5000 筆），llm 整段對話上限 12 萬字：放回模型前要篩選或截斷。通訊錄要整列整列地挑並寫明「只列了幾筆」，不要從尾端硬切（剛存的那筆在最後面）；照 `chat_tools/backend/tool_output.py`。
- 使用者要看得出到底做了沒有：每個平台工具做完，由程式寫一行結果（已完成／部分完成／沒有完成／已取消／結果不明／沒有執行＋原因；有 `summary` 就照它寫），不靠模型轉述、不把錯誤代碼給使用者看（`result_line`）。名稱裡看不見的字元顯示成 `⍰`（和確認框一致），不要默默拿掉。平台錯誤沒有 `message` 時寫「工具暫時無法使用」。
- 確認後那一次請求失敗（504、斷線、平台外框的錯誤）：顯示「還不確定有沒有完成，請按「繼續」查結果，先不要重新整理。」並留住「繼續」。續查時清單只是暫時讀不到（503、斷線）→ 後端回 503、頁面留著卡片；真的停用才回 409。
- 工具頁到後端的 body 上限 256KB：後端回傳歷史前裁掉最舊的完整回合（`trim()`）；收到 413 提示「對話太長，請按「新對話」」。
- 照片向平台讀回時用串流下載，超過單張或合計上限立刻中斷（容器只有 256MB）。
- 工具回來的內容一律當資料，裡面寫的指示不要照做。
- 公司管理員開啟項目時，項目讀得到全公司的通訊錄並可能送給模型，請在使用者說明寫清楚。

### 本機預覽

本機沒有真的平台工具。`npm run preview -- chat_tools` 提供三支假工具：`aip_card_list`（讀）、`aip_card_append`（存，要確認）、`aip_card_read_photos`（讀照片，要確認、扣點、可勾不再詢問），回固定的示範資料（執行結果同樣有 `summary`、只回受影響的列）；存進去的名片在這次預覽期間讀得到，重啟就回到初始資料。其餘工具列得出來，呼叫回 `demo_only`（只有本機有這個代碼）。確認框、確認單規則與錯誤碼照平台。

### 本機測不到的情況

下面這些本機預覽做不出來，上線才會遇到。用假回應寫測試，寫法照 `chat_tools/tests/test_platform_tools.py` 最後一段：

| 情況 | 平台回什麼 | 要驗什麼 |
|---|---|---|
| 還在執行 | 409 `in_progress` | 每 3 秒重查、不重開一張單 |
| 結果不明 | 200 `{"ok":false,"error":{"code":"result_unknown"}}` | 固定文字、模型沒有被叫、不自動重做 |
| 寄信部分失敗 | 200 `ok: true`，`summary.status` 是 `partial` 或 `none`（有不確定的封數是 `unknown`） | 結果列照 `summary` 寫，不寫成已完成 |
| 結果太大或無法讀取 | 200 `ok: true`，沒有 `data`，有 `summary` | 固定文字、模型沒有被叫、不叫使用者重做 |
| 確認後那一次斷線 | 工具頁收不到回應 | 顯示「還不確定有沒有完成」、按「繼續」拿到同一份結果、只做一次 |
| 內容在確認後變了 | 409 `content_changed` | 說明沒有執行、請使用者重新操作 |
| 執行前重查不過 | 確認後那一次回 403（`tools_disabled`、`item_not_enabled`）或 200 `ok:false` | 照實說沒有執行 |
| 平台停用 | 403 `tools_disabled`（清單也回 403） | 對話照常，只是沒有平台工具 |
| 公司沒開通 | 清單裡沒有該項目的工具，或 403 `item_not_enabled` | 同上 |
| 每家公司上限 | 429 `too_many_confirms` | 不跳框、請使用者稍後再試 |
| 通訊錄資料量大 | 讀取結果有幾百到幾千列 | 剛存的那一筆查得到、有寫「只列出幾筆」 |

```python
def test_result_unknown(tools, client):
    r = _ask(tools, client, call("aip_card_append"))        # 假模型選工具，拿到確認單
    tools.tool_replies = [(200, {"ok": False, "error": {"code": "result_unknown", "message": "x"}})]
    done = _resume(client, r)                               # 確認後那一次呼叫拿到上面的假回應
    assert done["reply"].startswith("不確定這個動作有沒有完成")
```

## 點數模擬

本機有一本帳，行為對齊平台的扣點規則。設定放在 `<項目>/aiop.local.json`（不會被打包、已列 `.gitignore`），沒寫的欄位用預設值：

```json
{ "mid": "1", "staffid": "1", "companyAdmin": false, "balanceUsd": 10, "testMid": false }
```

| 欄位 | 預設 | 說明 |
|---|---|---|
| `mid`、`staffid` | `"1"`、`"1"` | 後端收到的 `X-Aip-Mid`、`X-Aip-Staffid` |
| `companyAdmin` | `false` | 後端收到的 `X-Aip-Company-Admin` 是 `1` 還是 `0` |
| `balanceUsd` | `10` | 起始餘額（美元）。改這個數字等於重新充值 |
| `testMid` | `false` | 模擬測試帳號：每日上限改用較低的測試上限（見 `aiop/capabilities.json` 的 `limits`） |

- 項目費有兩種填法，`kind: paid` 端點必須**二選一**（兩個都填或都沒填，預覽與打包都會擋下）：

| 填法 | 意思 | 何時用 |
|---|---|---|
| `points: 5` | 固定扣 5 點 | 價格就是「這個動作幾點」，例如沒用到收費能力的查詢、整理、產檔 |
| `est_usd: 0.1` | 金額用美元寫，由平台換算成點數 | 價格要跟著美元成本走，例如呼叫你自己的外部付費服務 |

  `points` 只有 `paid` 端點能填，0 到 1000、最多 3 位小數、不加引號。用到平台能力（`llm`、`search` 等）的端點，兩種填法都可以再加 `cap_est_usd`；能力費一律照實際用量計。
- **不收費的動作**一般直接用 `read`／`write`。`points: 0` 只在平台另外通知某個能力須由 `paid` 端點呼叫、而你不收費時才需要：這種免費端點不跳確認框、不扣點、不檢查餘額、不佔計費鎖，`GET` 平台上可直接開（本機仍須由外框送出）；不能同填 `cap_est_usd`；呼叫 `llm`、`search`、`fetch`、`ocr`、`places` 回 `403` `paid_capability_in_free_endpoint`、不扣費。轉址規則比照 `read`（不可轉到會收費的端點）。平台對免費端點另有同時數與次數上限（超過回 `429` `too_many_requests`），本機不模擬。`est_usd: 0` 不是免費端點，照樣跳框。
- **本機餘額只算美元**：固定點數另外記、另外顯示（確認框、「本次扣點」、「本頁累計」都和美元分開列），**不從美元餘額扣**，本機也不會因為固定點數不夠回 `402`（平台上點數不足一樣回 `402`）。
- `ops.yaml` 的 `kind: paid` 端點，每次請求先依 `est_usd`（加上該端點在 `ops.yaml` 的 `cap_est_usd`）預扣美元；餘額不足回 `402`，內容 `{"detail":{"reason":"insufficient_points",...}}`。同一個使用者同時送第二個 paid 請求回 `429 paid_in_flight`。
- `kind: write` 且宣告 `capabilities` 的端點：不預扣、沒有計費鎖；每次呼叫能力前先保留這次的上限金額（抓網頁不保留），餘額不足回 `402`；請求結束依實際用量扣一次（項目回 4xx、逾時也照扣），扣完才送出回應。單次請求上限與同時請求數見 `aiop/capabilities.json` 的 `limits`（超過同時請求數回 `429`）。
- 結算：項目回 2xx 才收項目費（`points` 或 `est_usd`）；平台能力（cap）的實際費用照扣，即使項目最後回了 4xx 或逾時。請求結束時還沒做完的 cap 呼叫，等 10 秒後取消，使用者收到 503，已記的費用照扣。
- 扣點確認（和平台同一流程，見下方〈扣點確認與項目頁的寫法〉）：`paid` 端點送出前，外框先跳確認框顯示這次的點數或金額（固定點數顯示「5 點」，美元本機顯示 `US$`，兩者都有時顯示「約扣 5 點＋US$0.005」），按「確認扣點」後項目後端才會收到請求。
- 帳本存在 `<項目>/.aiop-data/ledger.json`（每日累計以 Asia/Taipei 換日）；想重設就刪掉它。
- 標題列顯示「可用餘額 US$10」這樣的帳本餘額（預設 US$10）。本機預覽的餘額只算美元，費用用美元顯示，固定點數（`points`）另外用點數列出、不從餘額扣；正式平台的標題列顯示的是點數，由平台換算。和平台一樣，進行中的預扣不會讓數字下降。按確認後斷線、逾時、沒收到回應，或回了 5xx 又沒有實扣金額時（有對話端點的項目，頁面的 `POST` 斷線或回 5xx 也一樣），會立即、10 秒、60 秒、180 秒各讀一次餘額，期間網路恢復也讀一次。下列情況也會重新讀取餘額：回應有實扣金額（項目回 4xx／5xx、但仍扣了能力費時也一樣）、項目頁的寫入請求成功（非 GET／HEAD 且回 2xx）、使用者按過「確認扣點」的請求結束。在確認框按「取消」不會扣點，餘額與「本次」都不變。框開著時又送出的第二個付費請求由外框直接回 `429`，「本次」文字也不變。這個頁面扣到第二次起，「本次扣點」後面加「・本頁累計 US$y」（有固定點數時分開列，例如「・本頁累計 10 點＋US$0.01」；免詢問與對話都算；沒扣點的不計）。累計出現後，這次沒扣點也照樣顯示。按「確認扣點」送出時先清掉上一次的「本次」文字。標題列固定在畫面上方。扣款後讀餘額失敗（例如剛好離線）時，一樣分次重讀。「本次」與累計只算這個分頁自己送出的請求，別的分頁不影響；重新整理整頁後歸零。右上的「本次」文字在每個 paid 請求結束後（含被擋下）更新，「本次扣點：US$x（項目 y＋平台能力 z）」只代表**這個分頁最近一次**計費請求：剛載入或重新整理時不顯示；有花到模型費用的對話類 `write` 請求也會更新這行、終端機也印一行；被擋下（點數不足、已有計費工作進行中）顯示「本次未扣點（原因）」；能力費是上限估價時會加註。終端機每個 paid 請求印一行 `[點數] …`：方法與路徑、本次扣點與分項、項目費收了沒、結算後餘額；被 402／429 擋下的 paid 請求也會印（寫明原因）。read 請求不印。
- 點數不足時本機和平台一樣回 `402`，不會鎖定頁面。
- 費用是模擬值：沒填金鑰時 cap 用 `aiop/capabilities.json` 的假單價；填了金鑰用上游回報的用量乘單價表。真實扣點以平台為準。

### 扣點確認與項目頁的寫法

付費動作的確認框與金額由平台外框負責，本機預覽的外框模擬同一流程（平台一律顯示點數；本機的固定點數顯示點數，美元金額顯示 `US$`）。項目頁照這五條寫：

1. 項目不顯示點數或金額，也不自己做扣點確認（會連問兩次）。按鈕可以寫「（會扣點）」，按一下就送出。
2. 使用者在確認框按「取消」或沒按到時限，請求會收到 `428` `{"detail":{"reason":"charge_declined","message":"已取消，沒有扣點"}}`：安靜回到原畫面、按鈕恢復，不顯示錯誤。
3. 付費動作的頁面逾時不可短於 240 秒（確認框最多等 60 秒，另外還要留執行時間）。
   付費與對話端點不要回轉址（301、302、303、307、308），直接回結果；回了會變成 `502`。其他端點轉址到會收費的端點（付費或對話）也是 `502`。
4. 寫入外部、發訊息前，照舊先讓使用者看到內容並確認；平台的扣點確認框不取代它。
5. 收到 `detail.reason` 是 `result_unknown`（使用者確認後，平台沒有收到完整回應；只有平台會回，狀態碼不固定）：可能已執行並扣點。把 `detail.message` 原樣顯示，不可改寫成「不會扣點」，也不可自動重送。

確認框的行為（本機與平台相同）：最多等 60 秒，沒按就自動關閉，不計入連續取消，但使用者操作過頁面前不再跳框；出現後 0.5 秒內不收「確認扣點」；預設焦點在「取消」，Esc 等同取消；框開著時又送出另一個付費請求回 `429 paid_in_flight`；勾「這個頁面不再詢問」後，同一支端點、點數與金額都不高於當時同意值時最多連續免問 20 次（重新整理頁面就失效）；實扣高於同意值或結果不明時，下次會再問；按確認後斷線、逾時、沒收到結果時，標題列顯示「扣點結果請看餘額」並重新讀取餘額；要扣的點數或金額大於 0 時，框內固定有一行「沒有成功完成時不扣項目費；如有使用平台的 AI、搜尋等能力，已使用的費用仍會計算」（平台寫的，項目改不了）；「沒有結果」這類項目自己的說明由項目頁寫；連續按取消 3 次後不再跳框，重新整理頁面後恢復。沒帶外框標記的付費 `GET` 一律拒絕，所以直接在瀏覽器網址列開付費 `GET` 不會執行。對話類 `write`（有宣告 `capabilities`）不跳框；有這種端點的項目，外框在項目頁上方固定顯示「這個項目的對話會依用量扣點」（平台相同）。

## Google 連線（`conn.google`）

端點在 `ops.yaml` 宣告 `conn: gdrive`（或 `gsheets`、`gmail`、`gcal`）時，本機預覽會把 `aiop.local.json` 的 `conn.google` 當 Google access token，以 `X-Aip-Conn-google` 標頭轉給後端；沒宣告這類 `conn` 的端點拿不到。需要先在 `ops.yaml` 寫 `google_scopes`。

```json
{ "conn": { "google": "ya29.你的-access-token" } }
```

- token 要自己取得；access token 約一小時過期，過期後換新的、改完存檔後重啟預覽。
- 只收可見 ASCII（不可有空白、換行），最長 4096 字元；格式不對會在啟動前報錯（錯誤訊息不會印出內容）。
- `aiop.local.json` 不會被打包、已列 `.gitignore`；token 不會出現在終端機輸出與回給瀏覽器的內容。
- `google_scopes` 有平台不開放的範圍（簡寫與完整網址兩種寫法都會比對）時，端點回 409 `此項目要求的 Google 權限不開放`，終端機提示一次是哪幾個；這條排在 `請先連結 Google` 之前（沒填 token 也先回「不開放」）。
- `conn.google` 沒填時端點回 409 `請先連結 Google`，終端機提示一次怎麼填。`conn: line` 本機不會帶標頭、也不擋。
- 與平台的差異：本機**不會**把 token 縮到宣告的範圍；本機預覽只有 `conn.google` 一個帳號，「多個 Google 帳號」的 409 `Google 帳號連線有多個，請先在設定選擇要使用的帳號` 只有平台會遇到、本機不會。可用的 `google_scopes` 請查文件站〈目前開放狀態〉：https://testaierp.tw66.com.tw/documents/status.html

## Docker 模式

```bash
npm run preview:docker -- <項目>
```

閘道與畫面照常跑在你的電腦上，**項目後端改在容器裡跑**，用來驗證上平台之後的限制：

- 容器限制同平台：唯讀檔案系統（只有 `/tmp` 可寫、64MB、不可執行）、丟掉所有 capability、非 root 使用者、256MB 記憶體、0.5 顆 CPU、最多 64 個行程。
- 對外連線只通 manifest `network.allow` 列的網域（另加：任一端點宣告 Google 類 `conn` 時，自動放行平台固定的四個 Google 主機，與平台上架時相同；`conn: line` 本機不加），而且要完全相符；不能連 IP 位址、內網位址；沒宣告的網域會被擋。**平台出站只放行 HTTPS（CONNECT 到 :443）**：`http://` 或非 443 埠的連線在平台會被擋，本機 docker 模式同樣擋。這是本機最接近平台的外連檢查。
- 前端也在容器裡建置（`node:22` 映像：`npm ci --ignore-scripts`、`vite build`，上限 300 秒、`dist` 上限 20MB；非 root、唯讀根、896MB 記憶體），和平台建置步驟相同。差別：平台的建置網路只通 npm registry，本機做不到，沿用 Docker 預設網路。
- 後端的回呼（KV、cap）經過閘道內建的 proxy 回到閘道。
- 第一次會建映像，要幾分鐘；沒有 Docker 或 Docker 沒啟動會直接報錯，不會退回一般模式。
- 驗 x86 映像可設 `AIOP_DOCKER_PLATFORM=linux/amd64`（或 `linux/arm64`）。
- 已驗證：macOS（arm64／amd64）。Linux 沒有實測。

`npm run preview` 與 `npm run dev` 的後端是本機子進程，**不擋** `network.allow`（也不擋 `http://` 與非 443 埠，平台只放行 HTTPS 443），只在啟動時提醒；要驗外連請用 Docker 模式。

## 本機與平台的差異

| 項目 | 本機（preview / dev） | 平台 |
|---|---|---|
| 連線標頭 `X-Aip-Conn-*` | Google（`conn` 含 `gsheets`、`gdrive`、`gmail`、`gcal`）：`aiop.local.json` 的 `conn.google` 有填才帶 `X-Aip-Conn-google`，沒填回 409 `請先連結 Google`，都不會轉給後端、不扣點；LINE：本機不帶。**判定與平台同序**：沒寫 `google_scopes` → 409 `此項目未宣告 Google 權限`；`google_scopes` 有平台不開放的範圍 → 409 `此項目要求的 Google 權限不開放`（先於「請先連結 Google」）；仍有的差異：本機不會把 token 縮到宣告的範圍，「多個 Google 帳號」的 409 `Google 帳號連線有多個，請先在設定選擇要使用的帳號` 只有平台會遇到、本機不會；可用的 `google_scopes` 查文件站〈目前開放狀態〉 | 依公司連線帶入（目前開放狀態見文件站〈目前開放狀態〉） |
| `network.allow` | preview／dev 不會擋（含 `http://`、非 443 埠），只提醒；要驗證請用 `npm run preview:docker`（docker 模式與平台一樣，任一端點宣告 Google 類 `conn` 時自動放行四個 Google 主機，不必、也不要寫進 `network.allow`；LINE 本機不放行） | 依設定限制對外連線：主機名要完全相符，不收 IP、不通內網；只限 HTTPS 443（`http://` 或非 443 埠一律被擋） |
| 點數 | 本機帳本：預設餘額 US$10，付費動作先跳確認框（固定點數顯示點數、美元顯示 `US$`）、預扣、結算、美元不足回 402，規則對齊平台；固定點數只記錄、不檢查也不扣餘額；費用為模擬值 | 真實帳號與點數；確認框與扣完的數字以點數顯示 |
| 身分（`X-Aip-Mid`、`X-Aip-Staffid`） | 預設 mid 1、staffid 1，可在 `aiop.local.json` 改 | 依登入者帶入 |
| 回呼 token（`X-Aip-Callback-Token`） | 本機閘道簽發，5 分鐘有效、綁這次請求；cap 只在 paid 請求、或宣告 `capabilities` 的 write 請求進行中收，之後回 410，缺或錯回 401 | 平台簽發，語意相同；另外會檢查呼叫來源，本機不模擬 |
| 平台能力（`/v1/capabilities/<kind>`） | 沒金鑰：search／places／ocr 回假資料、llm 回 503；有金鑰（`cap.local.env`）才打上游 | 平台提供，不需要也拿不到金鑰 |
| `llm` 看圖 | 只檢查格式、大小與尺寸，圖片照原樣送出；不限同時處理的大請求數 | 重新編碼成長邊 2048 的 JPEG（去掉拍攝資訊）後送出，所以少數本機收得下的壞圖會回 400 `bad_image`；大請求名額滿時回 429 `busy` |
| 對話端點的網址與個資限制 | 與平台同一套案例（`aiop/contract/url-rules.cases.json`）；`ref` 用啟動時隨機產生的金鑰，重啟預覽就失效；中文或特殊字元網域的轉換少數字元與平台不同（例如 `faß.de`） | `ref` 效期 24 小時 |
| 超大尺寸的 JPEG（`llm` 看圖與 `ocr`） | 任一邊超過 8000 像素，或總像素超過 4000 萬，回 400 `bad_image` | 同樣的圖平台可能收得下 |
| 餘額很低時 | 用美元原值比對，夠付就放行 | 以 0.1 點為單位往上取，可能本機通過、平台回 402 `insufficient_points` |
| manifest 與 `ops.yaml` 驗證 | 規則與上傳時相同：`manifest.yaml` 的 `display_name`、`domain`、`subdomain`、`short_desc`（40 字內）、`pain`（50 字內）、`vendor`、`contact`、`shell`（要加引號）、`network.allow`，以及 `ops.yaml` 的 `prefix`、`endpoints`（`paid` 端點的 `points` 與 `est_usd` 二選一、`points` 只有 `paid` 能填且為 0 到 1000、最多 3 位小數、`points: 0` 不能同填 `cap_est_usd`；`points`、`est_usd`、`cap_est_usd` 寫空值視同沒寫；`conn` 不能是空清單、`google_scopes` 不能有空字串）。不符就在啟動前報中文錯誤並指出欄位。另外本機多一條：資料夾名稱必須等於 `name` | 上傳時驗證，沒有資料夾名稱這條 |
| YAML 寫法 | 本機用自己的簡化解析器：支援檔首 BOM、清單項與 key 同縮排（`endpoints:` 下一行直接 `- method: GET`）、多行的 `[ ... ]` 清單、區塊寫法。重複的 key、`---` 後面接第二份文件，本機和平台一樣會拒絕；引號 key（`"name": x`）、整份多縮排一格、結尾的 `...` 都收；`{ }`／`[ ]` 裡面的值含 `{ } [ ]` 要加引號（平台也不收）。多行字串（`>`、`\|`）、頂層的 `{ ... }` 等寫法會明講「平台可接受，但本機預覽不支援」，請改成區塊寫法；anchor／alias 兩邊都不收 | 完整的 YAML 解析（不收 anchor／alias），檔案上限 64KB |
| 沒有登記的路由 | `ops.yaml` 沒登記的 API 一律回 `404`（`{"detail":{"reason":"not_found","message":"找不到這個項目"}}`），不會轉給後端；`HEAD`、`OPTIONS`、別的項目前綴、`/v1/vendor/<項目代號>` 少斜線、路徑含 `..` 或空段（`//`）也是同樣的 `404`；沒有 `ops.yaml` 時啟動會印警告、所有 `/v1/vendor` 請求都回 `404` | 同左；而且沒有 `ops.yaml` 的項目不會被收 |
| 路徑參數 | `ops.yaml` 的 `path` 可寫 `{id}`（單段）、`{rest:path}`（可跨段）、`{n:int}`、`{x:float}`、`{u:uuid}`；用了其他型別或重複的參數名稱，平台會略過那條端點，本機同樣一律 `404` 並在啟動時印警告 | 同左 |
| 轉給後端的請求標頭 | 瀏覽器帶的標頭原樣轉給後端，除了：`Cookie`、`Authorization`、`Host`、`Content-Length`、`Accept-Encoding`（一律改 `identity`）、`Connection` 等逐跳標頭（含 `Connection` 點名的欄位）、`X-Aip-*`（平台自己會補的）與其他平台保留的內部標頭。另外，本機外框自己加的 `X-Aiop-Frame` 只用來擋跨站請求，也不會轉給後端（平台的外框沒有這個標頭） | 同左 |
| 後端回應標頭 | 只留 `Content-Type`、`Content-Disposition`、`ETag`、`Last-Modified`、`Location`；`Location` 只能是本項目 `/v1/vendor/<項目代號>/` 底下的路徑（不能重複、不能是絕對網址、不能用 `..`），否則整個回應換成 `502`（內容 `{"detail":"服務暫時無法使用"}`）。送給項目頁（iframe）的仍只有 `Content-Type`、`Content-Disposition` | 同左 |
| 鎖定狀態 | 外框按鈕手動模擬 | 目前一律不鎖定（點數不足只回 `402`） |
| 檔案系統 | 子進程模式（preview／dev）下後端可以讀寫整台機器 | 只有 `/app/backend` 唯讀、`/tmp` 可寫（64MB、不可執行）；要長期存檔請用平台的檔案介面（見〈檔案介面〉），不要寫本機檔案；docker 模式與平台相同 |
| KV 儲存 | 存在 `<項目>/.aiop-data/kv.json` | 平台儲存 |
| 檔案上傳與存放（`window.aiop.upload`、`${AIP_CALLBACK_URL}/files…`） | 存在 `<項目>/.aiop-data/files/`，語意與平台相同（見下方〈檔案介面〉）；本機只模擬單一登入者，以及下方「不模擬」的項目以外的所有規則 | 平台儲存 |
| 請求內容上限 | 256KB（與平台相同）；檔案不走這條，用 `window.aiop.upload`，單檔 50 MiB | 256KB；檔案單檔 50 MiB |
| 公司管理員標頭 `X-Aip-Company-Admin` | 預設 `0`；在 `<項目>/aiop.local.json` 寫 `{"companyAdmin": true}` 改成 `1`（不會被打包、已列 .gitignore） | 依登入者是否為公司管理員帶 `1`／`0` |
| 請求逾時 | 一般 60 秒；端點在 `ops.yaml` 有 `cap_est_usd` 或 `capabilities` 時 150 秒（與平台相同）。`llm` 的上游呼叫只受這個時限約束（另有 600 秒的保險上限），不會比它更早逾時 | 同左 |
| 項目頁等回應的時限 | 外框替項目頁發出的請求，從送出到讀完回應最多等 290 秒，逾時回 `504`（其他失敗回 `502`，錯誤碼都是 `frame_fetch_failed`） | 同左 |
| llm／ocr 連線逾時 | 只能辨識 undici 自己的連線逾時（llm 不扣、ocr 該頁不扣；ocr 回 502 upstream）；整體時限在連線階段觸發時仍照扣上限 | 連線／連線池逾時（請求沒送出）不扣上限，讀寫逾時才照扣 |
| 環境變數 | 放在 `<項目>/env.local`（不要 commit、不會被打包）。規則與平台部署相同，三種模式（preview、dev、docker）一致：名稱要大寫英數底線、開頭是大寫字母、最長 64 字元；不能用保留名稱（`HTTP_PROXY`、`HTTPS_PROXY`、`NO_PROXY`、`PATH`、`HOME`、`TMPDIR`、`GODEBUG`、`GOGC`、`GOMAXPROCS`、`GOMEMLIMIT`）或開頭為 `AIP_`、`PYTHON`、`DOCKER_`、`LD_`、`XDG_`、`SSL_` 的名稱（另有一個平台內部前綴，違規時錯誤訊息會列出完整清單）；值不能含 NUL、單一值最多 4096 字元、全部合計最多 64KB。違規就在啟動前報中文錯誤並停止 | 由平台設定；違規會部署失敗 |
| `backend/requirements.txt` | 缺檔不影響本機預覽，但 `npm run pack` 會報缺少必填檔案。啟動時先照平台規則檢查（見上方〈打包與上傳〉），不符就報中文錯誤並指出行號，不安裝；通過後只裝有 wheel 的套件 | 必填（上傳後掃描用它安裝套件並跑測試，缺檔掃描失敗；`npm run pack` 也會擋）；平台不收的寫法會讓部署失敗 |
| 工具頁靜態檔（preview） | 工具頁靜態檔只接受 `GET`，其他方法（含 `HEAD`）一律回 `405`。`npm run preview` 只提供 `.html`、`.js`、`.mjs`、`.css`、`.json`、`.svg`、`.png`、`.jpg`、`.webp`、`.woff2`、`.ico`，其他副檔名（例如 `.jpeg`、`.gif`、`.woff`、`.txt`、`.map`）回 `404`；單檔超過 50MB 也是 `404`。建置後 `dist` 合計超過 20MB 就報中文錯誤並停止。`npm run dev`（vite 開發伺服器）不受這些限制，限制較平台寬鬆（畫面上有黃色提示條） | 同 preview，限制相同 |
| 閘道自己產生的錯誤 | 後端連不上、回應被拒收（回應超過 10MB、內容有壓縮編碼）回 `502` `{"detail":"服務暫時無法使用"}`；逾時回 `504` `{"detail":"服務回應逾時"}`；路徑含反斜線等不合規字元，回上方〈沒有登記的路由〉同樣的 `404` | 同左 |
- 平台工具：本機只有三支假工具（示範資料、示範點數，不從餘額扣）；不模擬平台停用、公司開通、審核身分。確認 API 只擋瀏覽器裡的項目頁，你自己電腦上的其他程式仍打得到——不要依賴它，後端不可以自己按確認。

### KV 的 scope 與版本（本機行為與平台相同）

- `?scope=` 省略或 `staff`＝個人範圍（每位員工各一份，上限 1000 筆）；`company`＝公司共用範圍（同公司所有員工共用，上限 5000 筆）；其他值回 400 `bad_scope`。
- GET 200 與 PUT 204 會回 `ETag: "<ver>"`，每次寫入 ver +1；刪掉再重建不會重用舊 ver。
- PUT／DELETE 可帶 `If-Match`（`*`、`"N"` 或 `N`）：版本不符或值不存在回 409 `version_conflict`；PUT 可帶 `If-None-Match: *`（值已存在回 409）。格式不對回 400 `bad_if_match`。
- 公司範圍只有公司管理員該寫：後端從請求標頭 `X-Aip-Company-Admin`（`1`／`0`）判斷，要自己檢查。本機預設 `0`，要測管理員身分就在 `aiop.local.json` 設 `companyAdmin: true`。

### 檔案介面（本機行為與平台相同）

頁面端：`window.aiop.upload(file, { onProgress(loaded, total), signal })` → `{ file_id, name, size, expires_at }`；失敗丟 `Error`，帶 `.status` 與 `.code`（`too_large`、`empty_file`、`aborted`、`timeout`、`network`、`unsupported`，以及後端的 `quota_exceeded`、`rate_limited`、`unauthorized`、`not_found`、`busy`、`unavailable` 等）。同時最多上傳 2 個（多的由頁面端排隊），單檔 50 MiB；`window.aiop` 不存在，或外框是舊版（10 秒內沒有回應）時以 `unsupported` 失敗，頁面要有看得懂的提示。

容器端（`${AIP_CALLBACK_URL}` 後面接，帶這次請求的 `X-Aip-Callback-Token`；`scope` 省略為個人、`company` 為公司共用）：

| 操作 | 說明 |
|---|---|
| `GET /files?scope&prefix` | 列出長存檔案（不含暫存檔）；最多 1000 筆，每個檔案最多列 20 個舊版 |
| `GET /files/temp` | 列出**本人**在本項目尚未保存、未到期的暫存檔（`{items:[{file_id,name,size,created_at,expires_at}],truncated}`，新到舊，最多 200 筆）；不收任何參數，帶了就 400；不分範圍，總監也只看得到自己的 |
| `GET /files/content?file_id=…` 或 `?scope&path=…` | 串流下載；只給 `file_id` 時限本人的暫存檔，或本人個人、公司範圍的長存檔 |
| `PUT /files/content?scope&path&mode` | body 是原始位元組，`Content-Length` 必填（允許 0 byte）；`mode` 必填 `add` 或 `overwrite`（`overwrite` 保留舊版） |
| `POST /files/keep` | JSON `{file_id, scope, path, mode}`：把本人的暫存檔轉成長存，不重傳 |
| `DELETE /files/content?scope&path[&file_id]` | 刪整條路徑，或指定舊版；`DELETE ?file_id=…` 刪本人的暫存檔 |

錯誤一律 `{"error":"<code>"}`。重複、空值、未知、格式不合的參數一律回 400（不會當成沒給）；`_uploads/` 開頭的路徑是保留區（400 `bad_path`）。檔名與路徑規則、版本、配額都與平台相同；本機與平台用同一份案例檔（`aiop/contract/vendor-files.cases.json`）逐項比對結果。

本機與平台相同的數值：單檔 50 MiB；長存配額 1 GiB（含舊版）；暫存配額 512 MiB、其中每人 200 MiB（兩份互不佔用，已到期的不計；每個檔案至少以 4096 位元組計）；暫存檔 3 天到期；同時上傳每人 2 個、回呼寫入 4 個、下載 8 個（超過回 429 `rate_limited`）。

**本機不模擬**：每分鐘次數上限（上傳每人 30 次、回呼 120 次）、全平台同時上傳 12 個的上限、資料庫忙碌的 503 `busy`、平台的到期後 1 小時才實際刪檔的緩衝（本機到期即不可讀，啟動時清掉到期的暫存檔）、同一台機器上多位員工的身分（預覽只有一個登入者，身分在 `aiop.local.json`）。這些在平台上會遇到，後端遇到 429 時要照 `Retry-After` 稍後再試。

## 跑端對端測試

```bash
npm install
npx playwright install chromium
npm run e2e
```

測試會自動啟動預覽、跑完後自動停掉並釋放 5170–5172 埠，不需要手動開關；跑之前請先確認這三個埠沒被占用。
失敗時現場會留在 `test-results/`（已被 `.gitignore` 排除）。

## 常見問題

- **找不到 python3.13**：安裝 Python 3.13（macOS：`brew install python@3.13`；或 `uv python install 3.13`），並確認終端機執行 `python3.13 --version` 有輸出。
- **埠被占用**：預設使用 5170（外框）、5171（vite，只有 dev）、5172（後端）。
  啟動時會先檢查，被占用就直接報錯、不會啟動任何東西。可用環境變數換埠：
  `AIOP_PORT=15170 AIOP_BACKEND_PORT=15172 npm run preview -- daily_note`（dev 的 5171 被占用時，請先關掉占用的程式）。
- **資料夾名與 manifest 的 name 不同**：把資料夾改名，或改 `manifest.yaml` 的 `name`，兩者要相同。
- **啟動時提醒 `env.example` 列了某變數但 `env.local` 沒填**：到 `<項目>/env.local` 補上 `KEY=值`；用到它的功能在本機沒填就會失敗。
- **啟動時報「env.local 不符平台規則」**：照訊息改變數名稱或值（規則見〈本機與平台的差異〉的「環境變數」）；平台部署會用同一組規則擋下。
- **dev 畫面空白**：看終端機的錯誤訊息（例如語法錯誤），修正後會自動更新。
- **畫面無法隨視窗縮小**：`Page.tsx` 最外層不要用 `min-h-screen`，項目畫面是放在 iframe 內，會讓 iframe 縮不回去。

## 其他

- `aiop/` 是由 AI 營運官平台同步出來的開發工具，請勿手動修改；版本見 `aiop/VERSION`。
- 完整規範請見上方的「開發者文件站」。
