// 能力：圖片文字辨識（平台能力 ocr）。paid 端點；前端先把大圖縮到 b64 不超過 240,000 字元。
export default {
  id: 'ocr',
  tab: '平台能力',
  label: '圖片文字辨識（OCR）',
  summary: '示範呼叫平台的 OCR 能力（資料送 OpenAI）：選一張圖，先在瀏覽器縮小，再辨識文字；身分證字號、手機、Email 會先遮罩。',
  needs: ['cap'],
  endpoints: [{ method: 'POST', path: '/ocr', kind: 'paid', est_usd: 0.01, cap_est_usd: 0.006 }],
  google_scopes: [],
  network_allow: [],
  env: [],
  local: { kind: 'fake', preview: '本機沒在項目資料夾的 `cap.local.env` 填 `OPENAI_API_KEY` 時回固定的假文字', test: '真實辨識結果與扣點，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /ocr 請求',
      type: 'object',
      required: ['b64', 'mime'],
      additionalProperties: false,
      properties: {
        b64: { type: 'string', minLength: 1, maxLength: 240000, description: '圖片的 base64（不含換行，最多 240,000 字元）', examples: ['/9j/4AAQSkZJRg=='] },
        mime: { type: 'string', enum: ['image/jpeg', 'image/png'], examples: ['image/jpeg'] },
      },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /ocr 回應',
      type: 'object',
      required: ['text'],
      additionalProperties: false,
      properties: { text: { type: 'string', description: '辨識出的文字（已遮罩身分資料），當純文字顯示；圖上沒有字時是空字串', examples: ['發票號碼 AB-12345678'] } },
    },
  },
  skill: [
    '- `POST /ocr`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.006）：收一張圖 `{b64, mime}`（`mime` 為 `image/jpeg` 或 `image/png`，`b64` 最多 240,000 字元、不含換行），後端呼叫平台 `/cap/ocr`，body 是 `{images: [{b64, mime}], deidentify: true}`，回 `{text}`。',
    '- 手機拍的大圖會超過 256KB 的請求上限：前端 `features/ocr/resize.ts` 的 `resizeForOcr` 先用 `createImageBitmap`＋canvas 轉成 JPEG 並逐步縮小，縮到 b64 不超過 240,000 字元才送；做不到就說「圖片仍然太大，請裁切後再試。」，不送出。',
    '- 不產生縮圖預覽、不使用 `data:` 圖片；圖片與辨識結果不寫 log、不存。',
  ].join('\n'),
  guide: [
    '1. 選一張 JPEG 或 PNG 圖片。大圖會先在瀏覽器裡縮小，畫面不會顯示預覽。',
    '2. 按「辨識文字（會扣點）」，平台會跳出確認框顯示這次的點數，按「確認扣點」才辨識；圖片會送到 OpenAI，身分證字號、手機、Email 會先遮罩。',
    '3. 辨識結果以純文字顯示。圖片縮完仍然太大時，畫面會要求你裁切後再試，不會送出。',
  ].join('\n'),
};
