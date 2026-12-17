import type { FrameUploadMsg } from "./frame-guard.mjs";

export const UPLOAD_TIMEOUT_MS: number;
export function sanitizeFilename(name: unknown, max?: number): string;
export type Uploader = {
  /** 已驗過的 upload 訊息。立即回 progress loaded:0；同時超過 MAX_UPLOADS → 回 429 rate_limited（不排隊） */
  start(msg: FrameUploadMsg): void;
  /** 中止並釋放名額；不回 response */
  abort(id: string): void;
  /** 中止全部；對每個被中止的上傳回 499 {"error":"aborted"}（頁面已不在時 post 的例外會被吞掉） */
  abortAll(): void;
};
export function createUploader(o: {
  item: string;
  url: string;
  headers: () => Record<string, string>;
  post: (msg: Record<string, unknown>, transfer?: Transferable[]) => void;
  makeXhr: () => XMLHttpRequest;
}): Uploader;
