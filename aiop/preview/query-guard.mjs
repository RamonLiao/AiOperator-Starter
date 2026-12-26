// 對話端點搜尋字串的個資檢查（規則同平台）：Email、台灣手機、身分證字號。
// 姓名、公司名、市話不擋；編碼或拆字後的個資擋不住。
const EMAIL = /(?<![A-Za-z0-9._%+-])[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+/;
const ID = /(?<![A-Za-z0-9])[A-Za-z][12589]\p{Nd}{8}(?!\p{Nd})/u;
const SEP = '[\\t-\\r\\x1c-\\x20\\x85\\xa0\\u1680\\u2000-\\u200a\\u2028\\u2029\\u202f\\u205f\\u3000.()-]*';
const MOBILE = new RegExp(`(?<!\\p{Nd})(?:(?:\\+|00)?886${SEP}(?:0${SEP})?|0${SEP})9(?:${SEP}\\p{Nd}){8}(?!\\p{Nd})`, 'u');
// 只在比對手機前剔除：「09-15 - 2026-09-20」這種日期區間會長得像手機
const DATE = /(?<!\p{Nd})(?:19|20)\p{Nd}{2}[-./](?:1[0-2]|0?[1-9])[-./](?:3[01]|[12]\p{Nd}|0?[1-9])(?!\p{Nd})/gu;

// 轉半形、去掉看不見的格式字元、各種破折號統一成 -
const plain = (s) => s.normalize('NFKC').replace(/\p{Cf}/gu, '').replace(/[\p{Pd}\u2212]/gu, '-');

/** 非字串略過（型別錯由參數驗證回報）。 */
export function hasPersonalData(...texts) {
  return texts.filter((t) => typeof t === 'string').map(plain)
    .some((s) => EMAIL.test(s) || ID.test(s) || MOBILE.test(s.replace(DATE, '|')));
}
