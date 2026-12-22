// 第三方內容（外部服務回傳的連結）裡的網址：只有 http／https 才可以做成連結；其餘協定一律只當文字顯示。
export const isHttpUrl = (s: string) => /^https?:\/\//i.test(s)
