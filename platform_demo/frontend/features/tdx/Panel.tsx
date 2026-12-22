import { useEffect, useState } from 'react'
import { Busy, ErrorText, useTask } from '../../lib/ui'
import { listStations, type Stations } from './api'

export default function Panel({ locked }: { locked: boolean }) {
  const [data, setData] = useState<Stations | null>(null)
  const load = useTask()

  async function onLoad() {
    const r = await load.run(listStations)
    if (r) setData(r.value)
  }
  useEffect(() => {
    void onLoad()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        示範兩件事：伺服器共用的金鑰怎麼放（寫在 env.example，程式從環境變數讀），以及後端怎麼連自己宣告的外部網域（manifest.yaml 的
        network.allow 列了 tdx.transportdata.tw，連線才放行）。例子是交通部 TDX 的高鐵車站清單。
      </p>
      <button className="rounded-md border px-4 py-2 disabled:opacity-50" disabled={locked || load.busy} onClick={() => void onLoad()}>
        重新整理
      </button>
      {load.busy && <Busy label="載入中…" />}
      {load.error && <ErrorText>{load.error}</ErrorText>}
      {data && !data.configured && (
        <div className="space-y-2 rounded-md border p-3 text-sm">
          <p className="font-semibold">還沒設定 TDX 金鑰</p>
          <p>
            這個示範需要兩個環境變數：<code>TDX_CLIENT_ID</code>、<code>TDX_CLIENT_SECRET</code>（都是選填，不填只會看到這段說明）。
          </p>
          <ul className="list-disc space-y-1 pl-5">
            <li>本機開發：把兩個值填在項目資料夾的 env.local（不會被打包）。</li>
            <li>上架後：在平台填入這兩個變數。</li>
          </ul>
          <p className="text-muted-foreground">畫面不會顯示任何金鑰的值。</p>
        </div>
      )}
      {!load.error && data?.configured && data.stations.length === 0 && <p className="text-sm text-muted-foreground">TDX 沒有回傳任何車站。</p>}
      {data?.configured && data.stations.length > 0 && (
        <ul className="space-y-2">
          {data.stations.map((s, i) => (
            // 站名與地址來自外部服務，一律當純文字顯示
            <li key={i} className="rounded-md border p-2">
              <p className="break-words font-medium">{s.name}</p>
              <p className="break-words text-sm text-muted-foreground">{s.address || '（沒有地址）'}</p>
              <p className="break-words text-xs text-muted-foreground">代號 {s.id}</p>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
