// 能力：文字生成（平台能力 llm）。paid 端點，max_output_tokens 固定 1000。
export default {
  id: 'llm',
  tab: '平台能力',
  label: '文字生成（LLM）',
  summary: '示範呼叫平台的 LLM 能力（資料送 OpenAI）：輸入一段文字，取回模型的回答；輸出上限固定 1000 token，扣點確認與點數由平台顯示。',
  needs: ['cap'],
  endpoints: [{ method: 'POST', path: '/llm', kind: 'paid', est_usd: 0.01, cap_est_usd: 0.002 }],
  google_scopes: [],
  network_allow: [],
  env: [],
  local: { kind: 'remote', preview: '本機沒在項目資料夾的 `cap.local.env` 填 `OPENAI_API_KEY` 時回 503，不提供假文字', test: '真實生成內容與扣點，須在測試機驗' },
  schema: {
    request: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /llm 請求',
      type: 'object',
      required: ['text'],
      additionalProperties: false,
      properties: { text: { type: 'string', minLength: 1, maxLength: 4000, description: '要問的內容，1 到 4000 字', examples: ['用一句話說明什麼是 API'] } },
    },
    response: {
      $schema: 'https://json-schema.org/draft/2020-12/schema',
      title: 'POST /llm 回應',
      type: 'object',
      required: ['output_text'],
      additionalProperties: false,
      properties: { output_text: { type: 'string', description: '模型的回答，當純文字顯示', examples: ['API 是程式之間溝通的介面。'] } },
    },
  },
  skill: [
    '- `POST /llm`（`paid`，`est_usd` 0.01、`cap_est_usd` 0.002）：收 `{text}`（1 到 4000 字），後端呼叫平台 `/cap/llm`，body 是 `{input: text, max_output_tokens: 1000}`，回 `{output_text}`。',
    '- 輸出上限固定 1000 token，`cap_est_usd` 依這個值估價；多帶欄位平台會回 422，所以 body 不放別的。',
    '- 呼叫送出後被取消或逾時，平台照上限扣能力費：畫面對逾時與讀取中斷只說「可能已扣少量點數」。',
    '- 模型輸出一律當純文字顯示，不用 `dangerouslySetInnerHTML`。',
  ].join('\n'),
  guide: [
    '1. 輸入想問的內容，按「送出給模型（會扣點）」。',
    '2. 平台會跳出確認框顯示這次的點數，按「確認扣點」才送出；按「取消」不會扣點。你的文字會送到 OpenAI。',
    '3. 回答顯示在下方。逾時時畫面會說「可能已扣少量點數」，請先確認餘額再決定要不要重試。答案是空的時（答案太長或問題太複雜）也可能已扣點，請把問題改短或拆開再問。',
  ].join('\n'),
};
