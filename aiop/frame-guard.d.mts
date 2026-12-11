// frame-guard.mjs 的型別宣告:讓 frontend/src 能以相對路徑 import 同一份驗證邏輯(不複製)。
export const MAX_BODY: number;
export const MAX_INFLIGHT: number;
export const MSG_TYPES: string[];
export const RESPONSE_HEADERS: string[];
export function itemFromPath(pathname: string): string | null;
export function checkVendorPath(path: unknown, item: unknown): { ok: true; path: string } | { ok: false; reason: string };
export type FrameFetchMsg = {
  aiop: 1; type: "fetch"; id: string; method: string; path: string;
  headers: Record<string, string>; body: string | ArrayBuffer | null;
};
export type FrameResizeMsg = { aiop: 1; type: "resize"; height: number };
export function validateMessage(
  data: unknown,
  item: string,
): { ok: true; msg: FrameFetchMsg | FrameResizeMsg } | { ok: false; reason: string };
