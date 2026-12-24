# AiOperator-Starter 測案（e2e）

來源：規格驗收準則（A1–A7、§8 紅隊）＋ 2026-12-09 兩份探索報告（前輩、新手），待確認項已由使用者裁定。
一列一個 `test()`，test title 引用編號。斷言只寫使用者看得到的結果（畫面文字、URL、指令輸出、zip 內容）。

## A 快速開始（preview）

| # | 操作 | 預期 |
|---|---|---|
| A1 | `npm install` → `npm run preview -- daily_note` | 終端機最後印出 `http://localhost:5170/`；開啟後標題列顯示「daily_note」、餘額「可用餘額 US$10」（預設餘額，本機預覽只用美元） |
| A2 | 在範例頁輸入筆記 → 按「儲存」 | 顯示「已儲存」 |
| A3 | 接 A2，重新整理頁面 | 文字框顯示剛才存的筆記（開頁時讀回當天筆記；使用者 12-09 裁定） |
| A4 | 連點「儲存」三次 | 只出現一次「已儲存」，沒有錯誤訊息 |
| A5 | 輸入超過上限的內容（約 300KB 中文）→ 儲存 | 顯示「這天的內容太長，無法儲存。請刪減內容後再儲存。」（請求上限與單筆上限同一句文案） |
| A6 | 先觸發一次錯誤，再成功儲存 | 舊的錯誤訊息消失，只顯示「已儲存」 |
| A7 | 切「鎖定狀態」為開 | 「儲存」與「整理摘要」按鈕停用；切回關則恢復，已輸入的文字不消失 |

## B 摘要需要金鑰

| # | 操作 | 預期 |
|---|---|---|
| B1 | 沒有 `daily_note/cap.local.env` 時啟動 preview | 啟動訊息的平台能力狀態寫「llm＝未設金鑰(回 503)」；daily_note 的 env.example 沒有任何變數，所以沒有 env.local 金鑰提醒 |
| B2 | 沒設金鑰時，先在步驟一儲存一筆筆記，再按「整理摘要（會扣點）」→ 在外框的框按「確認扣點」 | 顯示「摘要服務暫時無法使用，這次不會扣點。請稍後再試。」，餘額不變 |
| B3 | 外框的「確認扣點」框按「取消」 | 框關閉、「整理摘要（會扣點）」恢復可按、沒有錯誤訊息、餘額不變 |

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
| F2 | 在項目放 `env.local`、`Env.local`、`.DS_Store`、`.gitignore` 後 `npm run pack -- daily_note`（範例不是 1.0.0 時先補 `CHANGELOG.md`） | 產出 `daily_note-<版本>.zip`；zip 根目錄有 manifest.yaml 與 `.gitignore`；`env.local`、`Env.local`、`.DS_Store` 與 node_modules、.venv、.aiop-data 都不在 zip 內 |
| F3 | 項目內放 `x.pem` 後 pack | 中文錯誤指出檔名，不產 zip |
| F4 | 項目內放 `.env` 後 pack | 中文錯誤指出檔名、建議改寫 `env.example`，不產 zip |

## G 錯誤情境

| # | 操作 | 預期 |
|---|---|---|
| G1 | 5170 已被占用時啟動 preview | 在建置前就報錯，訊息提到可用 `AIOP_PORT` 換埠；無殘留進程 |
| G2 | 後端埠（5172）已被占用時啟動 | 不印「已啟動」；報錯並結束，5170 不殘留 |
| G3 | 啟動後按 Ctrl-C | 5170–5172 全部釋放 |

## H 平台能力與扣點（2026-12-11 探索報告＋規格 §6.4 r0.4／§7；待確認項由主控依規格與平台行為裁定）

前置：每個測試在暫存目錄自建假的 LLM 上游（回 OpenAI responses 格式＋usage），以 `daily_note/cap.local.env` 指向它；`daily_note/aiop.local.json` 設 `balanceUsd`。假上游、cap.local.env、aiop.local.json 都不得進 git。「本次」指外框標題列的本次扣點顯示；「終端機」指 `npm run preview` 的輸出。

| # | 操作 | 預期 |
|---|---|---|
| H1 | 沒有 cap.local.env：儲存一筆 →「整理摘要（會扣點）」→「確認扣點」 | 顯示「摘要服務暫時無法使用，這次不會扣點。請稍後再試。」；本次顯示「本次扣點：US$0（項目 US$0＋平台能力 US$0）」；標題列餘額不變；終端機有一行以 `[點數] POST /v1/vendor/daily_note/summary` 開頭、含「本次扣點 US$0」 |
| H2 | 假上游回成功（usage 1000／200 tokens）：同 H1 操作 | 顯示摘要內容；本次顯示「本次扣點：US$…（項目 US$0.01＋平台能力 US$…）」；終端機那行的本次扣點金額與畫面相同；標題列餘額比整理前少 |
| H3 | `balanceUsd` 0.001：儲存一筆 →「整理摘要（會扣點）」 | 不出現確認框；顯示「點數不足，這次不會扣點。請先儲值後再試。」；本次顯示「本次未扣點（點數不足）」；假上游沒有收到請求；之後「儲存」仍可用、「鎖定狀態」仍為「關」 |
| H4 | 假上游延遲數秒：第一頁確認扣點後，另開第二個分頁，在第一筆完成前按整理 | 第一頁只執行一次（終端機只多一行 `[點數]` 結算行）；第二頁不出現確認框，顯示「目前有其他計費工作進行中，這次不會扣點。請稍後再試。」且其本次顯示「本次未扣點（已有計費工作進行中）」 |
| H5 | 假上游回 500 | 顯示的訊息含「可能已扣少量點數」 |
| H6 | 假上游回 200 但摘要文字為空 | 顯示的訊息含「可能已扣少量點數」，不顯示空白摘要 |
| H7 | H2 成功後重新整理頁面 | 本次不顯示（空）；標題列餘額維持整理後的值 |
| H8 | 確認扣點框按「取消」 | 框關閉；終端機沒有新的 `[點數]` 行；假上游沒有收到請求 |
| H9 | 假上游延遲到超過整理摘要的時限（逾時 504） | 「整理中」指示消失；顯示「整理摘要逾時，這次可能已扣少量點數。請稍後再試。」；「整理摘要（會扣點）」按鈕恢復可按 |
| H10 | 儲存一筆後按「整理摘要（會扣點）」 | 外框跳出「確認扣點」框：寫項目名稱、「約扣 US$0.0232，依實際用量計算，可能略有增減」（項目費與能力預估的合計）、「目前餘額 US$10」、「沒有成功完成時不扣項目費」那行說明；項目頁自己不顯示任何金額；確認前假上游沒有收到請求 |
| H11 | 確認扣點框開著時按鍵盤 Esc | 框關閉（同「取消」）；終端機沒有新的 `[點數]` 行；假上游沒有收到請求 |
| H12 | 視窗 360×640：在範例頁按「整理摘要（會扣點）」（不手動捲動） | 「取消」與「確認扣點」兩顆按鈕都完整出現在可視範圍內 |
| H13 | 假上游延遲數秒：確認扣點後、完成前 | 畫面有名稱為「整理中」的狀態指示（轉圈＋「整理中…」文字）；完成顯示摘要後此指示消失 |
| H14 | 這一天沒有儲存的記事（換到沒有記事的日期） | 「整理摘要（會扣點）」不能按，旁邊說明先儲存再整理；不會出現確認扣點框 |
| H15 | 對話範例 chat_tools（假上游）：送出兩句 | 不出現確認扣點框；頁面上方有「這個項目的對話會依用量扣點」；每句完成後顯示本次扣點，第二句起有「本頁累計」 |

H9–H13 來源：2026-12-11 使用者裁定（確認框顯示預估金額、Esc 關確認框、360 寬按鈕不需捲動、等待要有轉圈、補 504 e2e）。

2026-12-23 更新：扣點確認改由外框統一顯示，項目頁不再自己確認或顯示金額（來源：規格「項目扣點顯示」驗收準則＋當日實際操作的探索報告；待確認項由使用者裁定）。

## I 打包前 cap 提醒（2026-12-11 探索報告＋starter-three-blocks 第 1 塊；待確認項由 worker 依「與上架掃描同規則」裁定）

以 `npm run new -- <代號>` 建新項目後修改 `manifest.yaml`／`env.example` 再 `npm run pack -- <代號>`。警告只印在指令輸出（stdout），格式「警告:<檔名> …平台能力已涵蓋，建議改用 ${AIP_CALLBACK_URL}/cap/<能力>…〈平台介面〉<文件連結>。自帶金鑰仍可上架，這只是提醒。」

| # | 操作 | 預期 |
|---|---|---|
| I1 | `network.allow` 列 `api.openai.com`、`api.search.brave.com`、`places.googleapis.com` 與自家網域 `api.my-crm.example.com` | exit 0、產出 zip；三條 `manifest.yaml` 警告分別建議 `/cap/llm`＋`/cap/ocr`、`/cap/search`、`/cap/places`，每條附 `platform-interface.html` 連結；自家網域不警告 |
| I2 | `network.allow` 同一主機列兩次（大小寫不同，如 `api.openai.com`、`API.OpenAI.com`） | 只警告一次 |
| I3 | `env.example` 有 `OPENAI_API_KEY=sk-fake-123`、`export BRAVE_SEARCH_API_KEY=`、`# GOOGLE_PLACES_API_KEY=x`（註解）、`MY_CRM_API_KEY=crm-secret-999` | exit 0、產出 zip；`env.example` 警告兩條（OPENAI_API_KEY→`/cap/llm`、BRAVE_SEARCH_API_KEY→`/cap/search`）；註解行與自家金鑰不警告；輸出不含 `sk-fake-123`、`crm-secret-999` |
| I4 | 沒有 `network`、`env.example` 不含平台金鑰（`npm run new` 原樣） | 沒有「警告:」（「還是示範項目 … 的內容／畫面」的示範值提醒除外），exit 0 |
| I5 | `network.allow` 列 `api.openai.com` 且另列不合格式的 `bad_host.example.com` | 先印 OpenAI 警告，再印「未產出 zip」錯誤；exit 1、沒有 zip |
| I6 | `env.example` 有 `OPENAI_MODEL=gpt-x`、`MY_OPENAI_TOKEN=tok-secret-1`、`BRAVE_X=1`、`PLACES_ID=abc` | exit 0、產出 zip；三條 `env.example` 警告：一條列出 `OPENAI_MODEL`、`MY_OPENAI_TOKEN`（含「自備 OpenAI」與 `/cap/llm`）、一條列出 `BRAVE_X`（`/cap/search`）、一條列出 `PLACES_ID`（`/cap/places`）；輸出不含 `tok-secret-1` |
| I7 | `env.example` 只有 `XOPENAI_KEY=1`、`OPENAIKEY=1`、`OPENAI2_KEY=1` | 沒有任何「警告:」，exit 0、產出 zip |
| I8 | `env.example` 只有 `AZURE_OPENAI_KEY=1` | 沒有任何「警告:」，exit 0、產出 zip |
| I9 | `env.example` 有 `OPENAI_A=` 到 `OPENAI_G=` 共 7 個 | 只有一條 `env.example` 警告，列出 `OPENAI_A、OPENAI_B、OPENAI_C、OPENAI_D、OPENAI_E`，後接「等 7 個」；不出現 `OPENAI_F`、`OPENAI_G` |

裁定（不測）：只比對 cap 實際打的完整主機（`openai.com`、`maps.googleapis.com` 不警告，與上架掃描同）；Anthropic／Gemini 金鑰不警告（平台無對應能力）；`OPENAI_BASE_URL` 這類含 `OPENAI` 一詞的名稱自 2026-12-11 起會警告（見 I6）；缺必填檔、`.pem`／`.env` 這類檔案層級錯誤先擋、不顯示警告（修完再打包會看到）；警告走 stdout（與既有 `.key` 警告一致）。

I6–I9 來源：2026-12-11 探索報告（規則改成與上架掃描採用版相同：名稱含 `OPENAI`／`BRAVE`／`PLACES` 一詞、以 `_` 為界就提醒，不要求 KEY／TOKEN 結尾；含 `AZURE` 一詞的略過；每個服務一條、最多列 5 個）。裁定（不測）：小寫名稱照樣提醒（與上架掃描同，先轉大寫再比對）。

## J Google 連線範例 drive_folders（2026-12-11 探索報告＋starter-three-blocks 第 2 塊；待確認項由 worker 依「與平台同行為」裁定）

`drive_folders` 的本機設定檔是 `drive_folders/aiop.local.json`；每個情境自己建立或刪除它，改完要重啟預覽才生效。

| # | 操作 | 預期 |
|---|---|---|
| J1 | 沒有 `aiop.local.json`：`npm run preview -- drive_folders` → 開啟頁面 | 標題列顯示「drive_folders」；頁面有「步驟一　建立資料夾」、輸入框「資料夾名稱」、按鈕「建立資料夾」、「步驟二　已建立的資料夾」、按鈕「重新載入」；步驟二區塊顯示「請先連結 Google」 |
| J2 | 接 J1：輸入「測試資料夾」→ 按「建立資料夾」→ 再按「重新載入」 | 步驟一區塊（按鈕下方）顯示「請先連結 Google」；終端機出現含「aiop.local.json 沒有 conn.google」的「提示:」，整段輸出中「提示:」只出現 1 次 |
| J3 | 接 J1：輸入框空白、或只打空白 | 「建立資料夾」按鈕停用（不能按） |
| J4 | 接 J1：按標題列「鎖定狀態：關」切成「鎖定狀態：開」，在輸入框打字 | 「建立資料夾」與「重新載入」都停用；切回「關」後「建立資料夾」可按、打過的字還在 |
| J5 | `aiop.local.json` 寫成 `{"conn":"tok-should-not-echo-1"}` → `npm run preview -- drive_folders` | 啟動前結束、exit 1；輸出含「aiop.local.json 的 conn 必須是」；輸出不含 `tok-should-not-echo-1`；沒有印出「已啟動」 |
| J6 | `aiop.local.json` 寫成 `{"conn":{"google":"tok should-not-echo-2"}}`（值含空白）；另一輪寫成 `{"conn":{"google":""}}` | 兩輪都啟動前結束、exit 1；輸出含「conn.google 必須是」與「可見 ASCII」；輸出不含 `should-not-echo-2` |
| J7 | `aiop.local.json` 寫成 `{"conn":{"google":"tok-ok-3","slack":"x"}}` | 啟動前結束、exit 1；輸出含「conn 有不認得的鍵」與「slack」；輸出不含 `tok-ok-3` |
| J8 | `drive_folders/aiop.local.json` 寫成 `{"conn":{"google":"tok-not-in-zip-4"}}` → `npm run pack -- drive_folders` | exit 0、產出 `drive_folders-1.0.0.zip`、沒有「警告:」（示範值提醒除外）；zip 內有 `manifest.yaml`、沒有 `aiop.local.json`；指令輸出不含 `tok-not-in-zip-4` |
| J9 | `daily_note/aiop.local.json` 寫成 `{"conn":{"google":"tok-daily-5"}}` → `npm run preview -- daily_note` → 輸入筆記按「儲存」 | 顯示「已儲存」；終端機沒有「提示:」、也不含 `tok-daily-5` |

裁定（不測）：`aiop.local.json` 填了 token 之後的路徑（後端帶著連線標頭呼叫 Google、Google 拒絕假 token 顯示「Google 授權已失效，請重新連結 Google 後再試」）依賴外網，不寫成 e2e，由閘道與範例的單元測試涵蓋；名稱 101 字與控制字元的錯誤句使用者從輸入框打不出來（輸入框上限 100 字、單行），不寫成 e2e，由範例測試涵蓋；提示在第一次呼叫 Google 連線的 API 時才印、不是啟動時（設計）；`{"conn":{}}` 視同沒填（設計）；執行中改 `aiop.local.json` 不生效、要重啟（README 已寫）。

## K 檔案上傳範例 file_inbox

來源：規格驗收準則（大檔上傳與檔案存放 A1、A5、A6、A6e、A8、A14）＋ 2026-12-15 三輪探索（前輩兩輪、新手一輪），待確認項已由使用者裁定：範例只提供刪除、不提供下載；離開頁面後要能找回未保存的檔案。
每案自備乾淨的資料夾；除 K2、K3 外都用小檔。

| # | 操作 | 預期 |
|---|---|---|
| K1 | 選一個小檔 → 按「上傳」 | 出現「檔案資訊」，檔名、大小正確，檔案指紋（SHA-256）與本機算出的相同；明講還沒保存、3 天後會自動刪除；可按「保存」與「不保存，刪除」 |
| K2 | 上傳剛好 50 MiB（52428800 位元組）的隨機內容檔 | 過程出現百分比且不倒退；完成後檔案指紋與本機算出的相同 |
| K3 | 選 50 MiB 多 1 位元組的檔；選 0 位元組的檔 | 選檔當下就有看得懂的錯誤，「上傳」不可按，沒有送出上傳請求 |
| K4 | 上傳後按「保存」→ 重新整理頁面 | 已保存清單有該檔並標示剛保存；重新整理後仍在清單 |
| K5 | 上傳後不保存，直接重新整理頁面 | 「尚未保存的檔案」列出該檔（檔名、到期時間）；在該處按「保存」後，移到已保存清單，未保存區不再有它 |
| K6 | 上傳後重新整理，在「尚未保存的檔案」按「刪除」→ 先按「取消」，再刪一次並確認 | 取消時檔案還在；確認後消失，重新整理也不再出現 |
| K7 | 已保存的檔案按「刪除」→ 確認 | 從清單消失，重新整理後仍不在；沒有使用瀏覽器原生對話框 |
| K8 | 用同一個檔名保存第二次 → 改名後再保存 | 第一次提示已有同名檔案、檔案沒有不見；改名後保存成功，清單兩筆都在 |
| K9 | 連點「保存」兩下 | 只保存一次，清單只多一筆，沒有錯誤訊息 |
| K10 | 上傳途中按「取消上傳」，立刻再傳一個小檔 | 顯示已取消；第二個檔上傳成功；重新整理後未保存清單只有第二個檔 |
| K11 | 上傳途中連線被切斷 → 連線恢復後再傳一次 | 顯示網路連線中斷的提示，不會停在上傳中；重傳成功 |
| K12 | 上傳途中重新整理頁面，頁面載入後立刻上傳小檔 | 小檔上傳成功，沒有「請稍後再試」類的訊息 |
| K13 | 檔名為：中文、macOS 常見的組合字（NFD）、300 字加 `.txt`、沒有副檔名 | 都能上傳；組合字顯示正常；300 字的檔名保留 `.txt` 結尾 |
| K14 | 保存檔名：清空；含 `/`；超過 255 字 | 清空時不能保存並說明原因；含 `/` 有看得懂的錯誤、沒有存下任何檔；超過 255 字有提示，不會悄悄截斷 |
| K15 | 視窗寬 375px，用 200 字沒有空白的檔名走完 上傳 → 保存 → 看清單 | 按鈕都按得到；工具頁內沒有橫向捲動 |
| K16 | 只用鍵盤完成 上傳 → 保存 | 可以完成；上傳、保存後焦點不會掉回頁面開頭 |
| K17 | 同一個檔案在兩個分頁都列為未保存；分頁一刪除後，分頁二按「保存」 | 分頁二說明檔案已不存在，清單更新後不再有它，頁面仍可正常上傳 |
