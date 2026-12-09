# AiOperator-Starter 測案（e2e）

來源：規格驗收準則（A1–A7、§8 紅隊）＋ 2026-12-09 兩份探索報告（前輩、新手），待確認項已由使用者裁定。
一列一個 `test()`，test title 引用編號。斷言只寫使用者看得到的結果（畫面文字、URL、指令輸出、zip 內容）。

## A 快速開始（preview）

| # | 操作 | 預期 |
|---|---|---|
| A1 | `npm install` → `npm run preview -- daily_note` | 終端機最後印出 `http://localhost:5170/`；開啟後標題列顯示「daily_note」、點數「1,000 點」 |
| A2 | 在範例頁輸入筆記 → 按「儲存」 | 顯示「已儲存」 |
| A3 | 接 A2，重新整理頁面 | 文字框顯示剛才存的筆記（開頁時讀回當天筆記；使用者 12-09 裁定） |
| A4 | 連點「儲存」三次 | 只出現一次「已儲存」，沒有錯誤訊息 |
| A5 | 輸入超過上限的內容（約 300KB 中文）→ 儲存 | 顯示「這天的內容太長，無法儲存。請刪減內容後再儲存。」（請求上限與單筆上限同一句文案） |
| A6 | 先觸發一次錯誤，再成功儲存 | 舊的錯誤訊息消失，只顯示「已儲存」 |
| A7 | 切「鎖定狀態」為開 | 「儲存」與「整理摘要」按鈕停用；切回關則恢復，已輸入的文字不消失 |

## B 摘要需要金鑰

| # | 操作 | 預期 |
|---|---|---|
| B1 | 沒有 `daily_note/env.local` 時啟動 preview | 終端機印出提醒：`OPENAI_API_KEY` 列在 env.example 但 env.local 沒填（使用者 12-09 裁定） |
| B2 | 沒設金鑰時，先在步驟一儲存一筆筆記，再按「整理摘要（會扣點）」→「確認送出」 | 顯示「摘要服務暫時無法使用，這次不會扣點。請稍後再試。」，點數不變 |
| B3 | 確認框按「取消」 | 確認框關閉，沒有送出請求、沒有錯誤訊息 |

## C 沙箱隔離（規格 §8、A2）

在範例頁 iframe 內執行：

| # | 操作 | 預期 |
|---|---|---|
| C1 | `fetch('/v1/runs')` | 失敗（reject） |
| C2 | `fetch('https://example.com')` | 失敗 |
| C3 | 讀 `parent.document`、`document.cookie` | 丟例外 |
| C4 | `fetch('/v1/vendor/other_item/x')` | 失敗或 4xx，不會到後端 |

## D 開發模式（dev）

| # | 操作 | 預期 |
|---|---|---|
| D1 | `npm run dev -- daily_note` → 開 5170 | 頁面頂端顯示黃色提示「開發模式：限制較平台寬鬆，上傳前請跑 npm run preview」，不遮擋操作 |
| D2 | 改 `daily_note/frontend/Page.tsx` 標題一個字 | 數秒內畫面標題更新，不需重新整理 |
| D3 | dev 模式下把 Page.tsx 寫成語法錯誤 | 項目畫面消失，但外框的開發模式提示條仍在，且含「畫面空白時，請看終端機的錯誤訊息」（固定提示，不是錯誤時才出現；12-09 codify 釐清） |

## E 建自己的項目

| # | 操作 | 預期 |
|---|---|---|
| E1 | 先跑過 daily_note 的 preview，再 `npm run new -- my_first_tool` | 產生 `my_first_tool/`；裡面沒有 `.venv`、`node_modules`、`dist`、`.aiop-data`；manifest name、ops.yaml prefix、frontend/api.ts、SKILL.md 都已換成 my_first_tool（使用者 12-09 裁定） |
| E2 | `npm run preview -- my_first_tool` → 儲存一筆 | 顯示「已儲存」 |
| E3 | `npm run new -- My-Tool`／`ab`／已存在的名稱 | 中文錯誤說明規則或已存在，不產生資料夾 |
| E4 | 資料夾名與 manifest name 不同時跑 preview／pack | 直接報錯停止，訊息指出兩個名稱與要改哪裡（使用者 12-09 裁定） |
| E5 | manifest name 不合規則（`My_Item`） | 中文錯誤說明規則，不啟動、不產 zip |

## F 測試與打包

| # | 操作 | 預期 |
|---|---|---|
| F1 | `npm run test -- daily_note` | 前端與後端測試都通過，exit 0 |
| F2 | 在項目放 `env.local`、`Env.local`、`.env`、`.DS_Store` 後 `npm run pack -- daily_note` | 產出 `daily_note-1.0.0.zip`；zip 根目錄有 manifest.yaml；以上檔案與 node_modules、.venv、.aiop-data 都不在 zip 內 |
| F3 | 項目內放 `x.pem` 後 pack | 中文錯誤指出檔名，不產 zip |

## G 錯誤情境

| # | 操作 | 預期 |
|---|---|---|
| G1 | 5170 已被占用時啟動 preview | 在建置前就報錯，訊息提到可用 `AIOP_PORT` 換埠；無殘留進程 |
| G2 | 後端埠（5172）已被占用時啟動 | 不印「已啟動」；報錯並結束，5170 不殘留 |
| G3 | 啟動後按 Ctrl-C | 5170–5172 全部釋放 |
