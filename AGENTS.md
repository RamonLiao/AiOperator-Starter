# 給 AI 開發工具的說明

這份檔案給在這個資料夾工作的 AI 開發工具（Claude Code、Cursor、Codex 等）讀。人類開發者請看 `README.md`。

這個 repo 是「AI 營運官」服務項目（部署在平台）的開發新手包：`aiop/` 是平台的本機預覽與打包工具，`daily_note/` 是範例項目。你的工作是在這裡做出一個新的服務項目，本機預覽與測試都過，最後打成上傳用的 zip。

## 開工前

1. 讀完這份檔案，再讀下面「規範在哪」表格中標「必讀」的頁面。讀不到網頁時，停下來請使用者把頁面內容貼給你，不要憑印象寫。
2. 跟使用者確認需求。最少要知道：項目代號、工具頁分幾步、每一步使用者給什麼、按下按鈕後做什麼、會不會寫到外部服務或扣點。使用者給的是〈從這裡開始〉那張決定清單，就照清單做。
3. 需求用到〈目前開放狀態〉列為「準備中」或「未開放」的連線或能力（例如 Google、LINE 的連線標頭、排程、自主 Agent）時，先告訴使用者，問要不要改需求，再動手。

## 指令

```bash
npm install                        # 第一次
npm run new -- <代號>               # 從 daily_note 複製出新項目並換名
npm run dev -- <代號>               # 開發，畫面熱更新（限制較寬鬆）
npm run preview -- <代號>           # 上傳前驗收，工具頁的沙箱與內容安全限制與平台相同
npm run preview:docker -- <代號>    # 同 preview，但後端在 Docker 容器跑，對外只通 network.allow（需要 Docker）
npm run test -- <代號>              # 項目的 pytest＋vitest
npm run pack -- <代號>              # 打成 <代號>-<版本>.zip
```

代號規則：`^[a-z][a-z0-9_]{2,63}$`。資料夾名稱必須等於 `manifest.yaml` 的 `name`。

## 做的順序

每一步做完，告訴使用者結果再做下一步。

1. `npm run new -- <代號>`。
2. `manifest.yaml`：`display_name`、`domain`／`subdomain`（值只能從〈平台能力與項目分類〉選）、`short_desc`（40 字內）、`pain`（50 字內）、`vendor`、`contact`。要連 LLM 等外部網域，列在 `network.allow`。
3. `ops.yaml`：每支 API 一行，`kind` 是 `read`／`write`／`paid`（會產生費用的，例如呼叫 LLM，填 `paid` 並附 `est_usd`）。
4. `schemas/request.json`、`schemas/response.json`。
5. `backend/`：`router.py` 匯出 `router = APIRouter()`，業務邏輯放其他檔；`requirements.txt`。
6. `frontend/`：`Page.tsx`、`api.ts`；改了相依套件就在 `frontend/` 重新產生 `package-lock.json`。
7. 測試：每支 API 一個成功、一個失敗案例（pytest，放 `tests/`）；工具頁主要步驟走得完、錯誤訊息會顯示（vitest，放 `frontend/`）。`npm run test -- <代號>` 跑到全過。
8. `SKILL.md`（做什麼、不做什麼、每一步的資料流、會寫到哪裡）、`docs/使用者說明.md`、`docs/screenshots/`（2–4 張；你截不了圖就提醒使用者自己補）。刪掉從 daily_note 帶過來、跟新項目無關的內容。
9. `npm run preview -- <代號>`，請使用者打開 http://localhost:5170 每一步操作一次，包含失敗情境與手機寬度。
10. 對照〈封包與掃描〉步驟 3 的掃描項目逐項自查，列出結果。
11. `npm run pack -- <代號>`，列出 zip 裡的檔案。

## 一定要守的規則

違反這些，掃描或審核會退件，或本機能跑、上平台就壞。

後端
- 路由只寫 `ops.yaml` 的 `path`，例如 `@router.get("/notes")`。不要寫完整的 `/v1/vendor/<代號>/notes`：平台會再加一次前綴，變成 404。
- `router.py` 的每支 API 都要登記在 `ops.yaml`，`ops.yaml` 也不能多出不存在的 API。
- 身分只讀請求標頭 `X-Aip-Mid`、`X-Aip-Staffid`，不自己解析 token。
- 要存的資料用平台 KV，照 `daily_note/backend/kv.py` 的寫法，帶這次請求的 `X-Aip-Callback-Token`。不要寫本機檔案；容器只有 `/tmp` 可寫。
- 要用搜尋、抓網頁、LLM、OCR、地點時，一律打 `${AIP_CALLBACK_URL}/cap/<kind>`（`kind`＝`search`／`fetch`／`llm`／`ocr`／`places`），帶這次請求的 `X-Aip-Callback-Token`；欄位、上限、錯誤碼以 `aiop/capabilities.json` 為準。不要直接呼叫 OpenAI、Brave、Google 等上游。
- 不在項目裡放平台金鑰：不寫進程式、測試、`env.example` 或 `env.local`。本機要測真結果，由使用者自己把金鑰填進 `<代號>/cap.local.env`（只有預覽閘道讀，不進後端環境、不打包）。你不要建立、讀取或改這個檔。
- `llm` 只用 `aiop/capabilities.json` 列出的模型，不傳 `temperature` 與其他未列欄位；`est_usd` 與 `cap_est_usd` 都是 `ops.yaml` 裡各個 paid 端點的欄位（不是 manifest），照實估後寫進該端點。
- 金鑰只從環境變數讀，名稱列在 `env.example`（每個變數上一行註明從哪申請、必填或選填，值留空）。本機的值放 `<代號>/env.local`。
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
- 寫入外部、發訊息、扣點前，先讓使用者看到內容並確認。按鈕處理中要改字並停用。
- 錯誤用 `role="alert"` 顯示在該步驟內。輸入框字級 16px，圖示按鈕要有 `aria-label`。
- 給人看的文字用繁體中文、全形標點，數字與單位之間空一格（`9,620 元`），不夾英文欄位代號。身分證等只顯示末四碼；token、secret 不回傳前端。

測試與資料
- 測試不連網路：外部服務用假資料替身。測試只能寫 `/tmp`，不能寫項目資料夾。
- 範例與測試資料只用虛構的人名、公司與電話。

不要做
- 不要建立 `.env`、`*.pem` 或任何含金鑰的檔案，也不要把金鑰寫進程式碼或測試。
- 不要修改 `aiop/`：那是平台同步的工具，改了會跟平台對不上。
- 不要改 `daily_note/`：那是範例，要參考就讀。

## 什麼時候停下來問

- 同一個錯誤修兩次還是失敗。
- 需求要用到〈目前開放狀態〉中尚未開放的能力。
- 要新增 `network.allow` 網域、或要寫入外部服務，而使用者沒提過。
- 規範頁讀不到，或規範與這份檔案寫的不一樣（以規範頁為準，並告訴使用者）。

## 規範在哪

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

本機預覽和平台不一樣的地方見 `README.md` 的〈本機與平台的差異〉：本機不帶連線標頭（準備中）、preview 與 dev 不擋 `network.allow`（也不擋 `http://` 與非 443 埠；平台出站只放行 HTTPS 443，要用 docker 模式驗）、點數是模擬值。所以 preview 過了，不代表對外連線合規；有連外的項目，交付前請使用者再用 `npm run preview:docker -- <代號>` 驗一次，並自己對照 `network.allow` 檢查。

## 回報格式

每一步結束時告訴使用者：做了什麼、改了哪些檔案、測試結果（幾個通過、幾個失敗，不要只說「通過」）、還要使用者做什麼（例如補截圖、填 `env.local`）。
