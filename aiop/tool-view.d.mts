export type ToolRecord = { heading: string; tags: string[]; fields: [string, string][]; body: string | null };
export type ToolBlock =
  | { type: "records"; items: ToolRecord[] }
  | { type: "diff"; heading: string; rows: [string, string, string][] }
  | { type: "note"; text: string };
export type ToolView = {
  title: string;
  action: string;
  lead: string;
  account: { kind: "personal" | "company"; email: string } | null;
  blocks: ToolBlock[];
  quote: { points: number; approx: boolean } | null;
  /** 內容裡有看不見的字元（已換成 MARK），框頂要提示 */
  hidden: boolean;
};
/** 看不見字元的記號 */
export const MARK: string;
export function cleanText(s: string): string;
/** 後端的 view → 清過的顯示內容。看不懂的 block 或形狀不合 → null（不跳框） */
export function parseView(raw: unknown): ToolView | null;
