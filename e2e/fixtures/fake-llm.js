import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'

// 假的 LLM 上游（第三方，用真的本機 HTTP 伺服器，不用 page.route）。模擬 OpenAI responses 格式。
// opts: { status, delayMs, text, inputTokens, outputTokens, hold }；可事後改 srv.opts
// hold:true＝手動放行：請求掛在 promise 上，測試呼叫 srv.release() 才回應（不靠時間窗）；srv.arrived() 等到請求抵達
export async function startFakeLlm(opts = {}) {
  const srv = {
    opts: { status: 200, delayMs: 0, text: '- 完成 e2e 測試\n- 整理重點', inputTokens: 1000, outputTokens: 200, ...opts },
    requests: 0,
  }
  const waiting = [] // 掛住的請求：放行函式
  let arrivedWaiters = []
  srv.release = () => { while (waiting.length) waiting.shift()() }
  srv.arrived = () => (waiting.length ? Promise.resolve() : new Promise((r) => arrivedWaiters.push(r)))
  const server = http.createServer((req, res) => {
    req.resume()
    req.on('end', () => {
      if (req.method === 'POST') srv.requests += 1
      const o = srv.opts
      const reply = () => setTimeout(() => {
        res.statusCode = o.status
        res.setHeader('content-type', 'application/json')
        if (o.status !== 200) return res.end(JSON.stringify({ error: { message: 'fake upstream error' } }))
        res.end(JSON.stringify({
          id: 'resp_fake', object: 'response', status: 'completed', model: 'gpt-4.1-mini',
          output: [{ type: 'message', id: 'msg_fake', role: 'assistant', status: 'completed',
            content: o.text === '' ? [] : [{ type: 'output_text', text: o.text, annotations: [] }] }],
          usage: { input_tokens: o.inputTokens, output_tokens: o.outputTokens, total_tokens: o.inputTokens + o.outputTokens },
        }))
      }, o.delayMs)
      if (!o.hold) return reply()
      waiting.push(reply)
      arrivedWaiters.forEach((r) => r())
      arrivedWaiters = []
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  srv.port = server.address().port
  srv.baseUrl = `http://127.0.0.1:${srv.port}/v1`
  srv.close = () => new Promise((r) => (srv.release(), server.closeAllConnections?.(), server.close(() => r())))
  return srv
}

// 寫 cap.local.env（只用假金鑰）與 aiop.local.json；回傳清除函式
export function writeLocalConfig(itemDir, { upstream, balanceUsd } = {}) {
  const files = []
  if (upstream) {
    const p = path.join(itemDir, 'cap.local.env')
    fs.writeFileSync(p, `OPENAI_API_KEY=sk-fake-e2e-key\nOPENAI_BASE_URL=${upstream.baseUrl}\n`)
    files.push(p)
  }
  if (balanceUsd !== undefined) {
    const p = path.join(itemDir, 'aiop.local.json')
    fs.writeFileSync(p, JSON.stringify({ balanceUsd }))
    files.push(p)
  }
  return () => files.forEach((p) => fs.rmSync(p, { force: true }))
}
