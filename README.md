# AI 營運官 項目開發新手包

在自己電腦上開發、預覽、測試「AI 營運官」服務項目，打包成 zip 後上傳到 Hub。
內附範例項目 `daily_note`（每日筆記），可直接跑起來，也能一行指令複製成自己的項目。

開發者文件站：https://testaierp.tw66.com.tw/documents.html（正式站上線後改為 https://aierp.tw66.com.tw/documents.html）

## 需求

- 支援 macOS／Linux;Windows 請在 WSL 裡使用
- Node.js 22 以上
- Python 3.13（指令需為 `python3.13`）。沒有的話：
  - macOS：`brew install python@3.13`
  - 或用 uv：`uv python install 3.13`
- 不需要 docker

## 快速開始

```bash
npm install
npm run preview -- daily_note
```

**第一次會比較慢**：會安裝前端套件與建立 Python 環境（`daily_note/.venv`），請等終端機印出「已啟動」。
第一次 `npm run preview` 會安裝範例前端套件，npm 可能印出 vulnerabilities 提示，那是範例前端依賴的 audit 結果，本機預覽可忽略。

打開 <http://localhost:5170>，會看到 daily_note 的畫面。新增一筆筆記、按「儲存」、重新整理，筆記還在。

### 想試「整理摘要」

「整理摘要」會呼叫 OpenAI，需要金鑰。在 `daily_note/env.local` 填：

```
OPENAI_API_KEY=你的金鑰
```

`env.local` 只在你的電腦上使用，不會進 git、也不會被打包。沒填時啟動會提醒你，按「整理摘要」只會顯示暫時無法使用、不扣點。

### 畫面上的「鎖定狀態」

標題列的「鎖定狀態」按鈕是在模擬平台的鎖定：點數不足等情況下，項目頁面會被平台鎖住。
切成「開」可以看你的頁面在鎖定時是否正確停用按鈕，切回「關」恢復。

## 做自己的項目

```bash
npm run new -- my_first_tool
npm run preview -- my_first_tool
```

`npm run new` 會把 `daily_note/` 複製成 `my_first_tool/`（不含 `.venv`、`node_modules`、`dist`、`env.local`、隱藏檔、zip），並把複製出來的文字檔裡出現的 `daily_note` 全部換成你的代號（二進位檔，例如截圖，原樣不動）。主要有：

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

`AGENTS.md` 是給 AI 開發工具（Claude Code、Cursor、Codex 等）讀的規則與步驟：做的順序、一定要守的規則、什麼時候停下來問，以及規範頁網址。在這個資料夾啟動 AI 開發工具後，第一句請它先讀 `AGENTS.md`。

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

會在目前資料夾產出 `<name>-<version>.zip`，到 Hub 上傳即可。
`node_modules`、`dist`、`env.local`（含大小寫變體）、隱藏檔等不會進 zip；含 `.pem`／`.key` 會直接拒絕打包。

## 本機與平台的差異

| 項目 | 本機（preview / dev） | 平台 |
|---|---|---|
| 連線標頭 `X-Aip-Conn-*` | 不會帶 | 依公司連線帶入 |
| `network.allow` | 不會擋 | 依設定限制對外連線 |
| 點數 | 假值（mid 1、staffid 1） | 真實帳號與點數 |
| 鎖定狀態 | 外框按鈕模擬 | 由平台依點數等條件決定 |
| KV 儲存 | 存在 `<項目>/.aiop-data/kv.json` | 平台儲存 |
| 請求內容上限 | 256KB（與平台相同） | 256KB |
| 環境變數 | 放在 `<項目>/env.local`（不要 commit、不會被打包） | 由平台設定 |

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
- **dev 畫面空白**：看終端機的錯誤訊息（例如語法錯誤），修正後會自動更新。
- **畫面無法隨視窗縮小**：`Page.tsx` 最外層不要用 `min-h-screen`，項目畫面是放在 iframe 內，會讓 iframe 縮不回去。

## 其他

- `aiop/` 是由 AI 營運官平台同步出來的開發工具，請勿手動修改；版本見 `aiop/VERSION`。
- 完整規範請見上方的「開發者文件站」。
