import http from 'node:http'

// 會叫工具的假模型（真的本機 HTTP 伺服器）：看使用者最後一句的關鍵字決定叫哪個工具；收到工具結果就回一句話。
// 記下每一筆工具結果，測試用「模型收到了什麼」判斷資料有沒有存進去。
const textOf = (c) => (typeof c === 'string' ? c : (c || []).map((p) => p.text || '').join(''))
const card = (name) => ({ values: { 姓名: name, 公司: '測試股份有限公司', 電話: '02-1234-5678', 電子郵件: 'test@example.com' } })

function decide(input) {
  const items = Array.isArray(input) ? input : [{ role: 'user', content: String(input) }]
  const last = items.at(-1)
  if (last?.type === 'function_call_output') {
    const outs = []
    for (let i = items.length - 1; i >= 0 && items[i].type === 'function_call_output'; i--) outs.unshift(items[i])
    // 不把工具結果原文回給畫面：畫面上只看得到產品自己寫的字
    return { results: outs, text: '（假模型）收到工具結果。' }
  }
  const t = textOf(last?.content)
  const call = (name, args) => ({ name, args })
  const ids = (/file_ids[：:]\s*([^）)\n]+)/.exec(t)?.[1] || '').split('、').map((x) => x.trim()).filter(Boolean)
  if (/照片|辨識|讀名片/.test(t) || ids.length) return { calls: [call('aip_card_read_photos', { file_ids: ids })] }
  if (/存兩|兩張/.test(t)) return { calls: [call('aip_card_append', { cards: [card('甲先生')] }), call('aip_card_append', { cards: [card('乙小姐')] })] }
  const save = /(?:存|新增)[^\s：:]*(?:：|:)\s*(.+)$/s.exec(t)
  if (save) return { calls: [call('aip_card_append', { cards: [card(save[1].trim())] })] }
  if (/寄信|寄出/.test(t)) return { calls: [call('aip_card_export_sheet', { title: '匯出測試' })] }
  if (/通訊錄|名片|聯絡人|列出|查/.test(t)) return { calls: [call('aip_card_list', {})] }
  return { text: '（假模型）你說：' + t.slice(0, 200) }
}

export async function startFakeToolLlm() {
  const names = new Map() // call_id → 工具名
  const seen = new Set()
  const results = [] // { name, output }：模型收到的工具結果，依序
  let n = 0
  let requests = 0
  const server = http.createServer((req, res) => {
    const chunks = []
    req.on('data', (d) => chunks.push(d))
    req.on('end', () => {
      requests += 1
      let body = {}
      try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch {}
      const d = decide(body.input)
      const id = ++n
      for (const o of d.results || []) {
        if (seen.has(o.call_id)) continue
        seen.add(o.call_id)
        results.push({ name: names.get(o.call_id), output: String(o.output) })
      }
      const output = d.calls
        ? d.calls.map((c, i) => {
            names.set(`call_${id}_${i}`, c.name)
            return { type: 'function_call', id: `fc_${id}_${i}`, call_id: `call_${id}_${i}`, name: c.name, arguments: JSON.stringify(c.args), status: 'completed' }
          })
        : [{ type: 'message', id: `msg_${id}`, role: 'assistant', status: 'completed', content: [{ type: 'output_text', text: d.text, annotations: [] }] }]
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        id: `resp_${id}`, object: 'response', status: 'completed', model: body.model || 'fake-model', output,
        usage: { input_tokens: 800, output_tokens: 80, total_tokens: 880 },
      }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}/v1`,
    results,
    get requests() { return requests },
    close: () => new Promise((r) => (server.closeAllConnections?.(), server.close(() => r()))),
  }
}
