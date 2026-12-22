// 能力：Gmail 寄信。寄一封純文字信給一位收件人。
export default {
  id: 'gmail',
  tab: 'Google',
  tab_note: '在平台上，要先到「我的連線」連結你的 Google 帳號，這一頁的功能才用得了。本機預覽沒有「我的連線」這一頁，要在 aiop.local.json 填 Google access token（做法見 README〈Google 連線〉）。沒連結時表單照樣可以填，按下送出後由平台判斷並回說明。Google 權限是整包授權：同意後，這個平台能用到那一類權限涵蓋的所有資料，不只限於這個項目要處理的那一份（各功能的說明有寫細節）。',
  label: 'Gmail 寄信',
  summary: '示範用使用者連結的 Google 帳號寄一封純文字信給一位收件人；確認後才寄出，只有寄信權限，讀不到信箱。',
  needs: ['google_api'],
  endpoints: [
    { method: 'POST', path: '/mail', kind: 'write', conn: 'gmail' },
  ],
  google_scopes: ['gmail.send'],
  network_allow: [],
  env: [],
  local: { kind: 'remote', preview: '本機在 `aiop.local.json` 填 Google access token 才會連到真的 Google；沒填只會看到「請先連結 Google」；填了會真的寄信', test: '使用者在「我的連線」授權、權限範圍，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /mail 請求',
      type: 'object',
      required: ['to', 'subject', 'body'],
      additionalProperties: false,
      properties: {
        to: { type: 'string', maxLength: 254, description: '單一個 Email 地址（純 ASCII），不支援多位、顯示名稱或中文網域', examples: ['name@example.com'] },
        subject: { type: 'string', minLength: 1, maxLength: 200, description: '主旨，不含換行與控制字元', examples: ['週五的會議改期'] },
        body: { type: 'string', minLength: 1, maxLength: 5000, description: '純文字內容，可換行', examples: ['您好，會議改到下週一下午三點。'] },
      },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /mail 回應',
      type: 'object',
      required: ['sent'],
      additionalProperties: false,
      properties: { sent: { type: 'boolean', description: '成功時一定是 true；Gmail 的訊息 id 不轉出' } },
    },
  },
  skill: [
    '- `POST /mail`（`write`，`conn: gmail`）：收 `{to, subject, body}`，從使用者連結的 Google 帳號寄出一封純文字信，回 `{sent: true}`。主旨 1 到 200 字；內容 1 到 5000 字（換行可以，不含其他控制字元）；沒有副本、密件、附件、HTML，多出來的欄位一律 400。',
    '- 收件人只收單一純 ASCII 地址：含換行、逗號、分號、空白、`<>`、引號、括號、`=?`（編碼字）或非 ASCII 一律 400、不發請求；地址不去頭尾空白（前端先去掉）。組好信後再驗一次「收件人恰好一位且等於輸入」，不靠第一層。',
    '- 權限是 `gmail.send`：只能寄信，讀不到信箱，也讀不到寄件人資料；寄件人由 Gmail 依使用者連結的 Google 帳號決定，畫面只能說明「寄件人是你連結的 Google 帳號」，不能顯示地址。',
    '- 寄信沒有去重：只送一次、不自動重試；逾時、5xx、送出後連線中斷、讀不懂的回應，信都可能已寄出，訊息一律說「可能已寄出」，請使用者先到 Gmail 寄件備份確認再決定要不要重寄。連線根本沒建立、與 Google 明確拒絕（400、401、403、429）不說這句，因為信一定沒寄出。',
    '- 權杖在請求標頭 `X-Aip-Conn-google`，由 `backend/google_api.py` 的 `google_token`／`google_call` 處理：沒連結回 409（`detail` 是給使用者看的中文，前端直接顯示並補一句到「我的連線」連結，不要比對文字來分支）；Google 錯誤對應成固定中文，不轉出原文。收件人、主旨與內容不寫 log。',
    '- 前端寄出前先顯示收件人、主旨與完整內容並確認；確認框的內容與實際送出的取自同一份資料。',
  ].join('\n'),
  guide: [
    '1. 先到平台的「我的連線」連結你的 Google 帳號。沒連結時畫面會直接顯示平台的說明，並提醒到哪裡連結。',
    '2. 填收件人（一位 Email）、主旨與內容。信會從你連結的 Google 帳號寄出；這個項目只有寄信權限，讀不到你的信箱，也讀不到寄件人資料。',
    '3. 按「寄出」，畫面會列出收件人、主旨與完整內容請你確認，確認後才真的寄出，寄出後無法收回。',
    '4. 如果顯示「可能已寄出」，請先到 Gmail 的寄件備份確認，不要直接重寄。',
    '5. 寄出處理中請不要重新整理或關閉頁面；切到別的分頁沒關係，畫面與結果都會留著。',
  ].join('\n'),
};
