// frame-guard.mjs 的型別宣告:讓 frontend/src 能以相對路徑 import 同一份驗證邏輯(不複製)。
export const MAX_BODY: number;
export const MAX_INFLIGHT: number;
export const MAX_UPLOAD: number;
export const WAF_PAD_LEN: number;
export const MAX_UPLOADS: number;
export const MSG_TYPES: string[];
export const RESPONSE_HEADERS: string[];
export function itemFromPath(pathname: string): string | null;
export function checkVendorPath(path: unknown, item: unknown): { ok: true; path: string } | { ok: false; reason: string };
export type FrameFetchMsg = {
  aiop: 1; type: "fetch"; id: string; method: string; path: string;
  headers: Record<string, string>; body: string | ArrayBuffer | null;
};
export type FrameResizeMsg = { aiop: 1; type: "resize"; height: number };
export type FrameUploadMsg = { aiop: 1; type: "upload"; id: string; name: string; file: Blob };
export type FrameHelloMsg = { aiop: 1; type: "hello" };
export type FrameUploadAbortMsg = { aiop: 1; type: "upload_abort"; id: string };
export type FrameFetchAbortMsg = { aiop: 1; type: "fetch_abort"; id: string };
export type FrameToolConfirmMsg = { aiop: 1; type: "tool_confirm"; id: string; confirmId: string };
export type FrameToolConfirmAbortMsg = { aiop: 1; type: "tool_confirm_abort"; id: string };
export type ValidateFail = {
  ok: false;
  reason: string;
  /** 只有 id 合法的 upload 失敗才有：呼叫端必須回 response（status、{"error":reason}），否則頁面會一直佔名額 */
  status?: number;
  replyId?: string;
};
export function validateMessage(
  data: unknown,
  item: string,
):
  | { ok: true; msg: FrameFetchMsg | FrameResizeMsg | FrameUploadMsg | FrameUploadAbortMsg | FrameHelloMsg | FrameFetchAbortMsg | FrameToolConfirmMsg | FrameToolConfirmAbortMsg }
  | ValidateFail;
