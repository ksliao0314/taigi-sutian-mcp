/** wrangler.jsonc 提供的綁定、變數與密鑰 */
import type { OAuthHelpers } from '@cloudflare/workers-oauth-provider';
import type { KvNamespace } from './account/login-store.ts';
import type { D1Database } from './store/d1.ts';

export interface RateLimiter {
  limit(options: { key: string; delta: number }): Promise<{ success: boolean }>;
}

export interface Env {
  /** 對外的網址，例如 https://example.com。登入憑證綁定這個網址，其他網址一律轉過來 */
  PUBLIC_ORIGIN: string;
  ASSETS: { fetch(request: Request | string): Promise<Response> };
  /** 辭典 */
  DB: D1Database;
  ENTRY_URL_TEMPLATE?: string;
  /** 帳號、用量與登入中的狀態 */
  ACCOUNTS: D1Database;
  /** 授權與登入憑證，由程式庫管理 */
  OAUTH_KV: KvNamespace;
  /** 由程式庫加上 */
  OAUTH_PROVIDER: OAuthHelpers;
  /** 登入前，每個來源每分鐘的連線次數 */
  RATE_LIMITER: RateLimiter;
  /** 每個來源每分鐘能開始登入幾次 */
  LOGIN_LIMITER: RateLimiter;
  /** 每個來源每分鐘能送幾次無效的憑證 */
  FAILURE_LIMITER: RateLimiter;
  /** 每個帳號每分鐘的點數 */
  POINT_LIMITER: RateLimiter;
  /** 登入後，每個帳號每分鐘的連線次數 */
  ACCOUNT_LIMITER: RateLimiter;
  COUNTS: { writeDataPoint(point: { indexes: string[]; blobs: string[] }): void };
  GOOGLE_CLIENT_ID: string;
  GOOGLE_CLIENT_SECRET: string;
  /** 只有測試會設定，用來換成假的 Google */
  GOOGLE_TOKEN_URL?: string;
  /** 產生帳號代碼與簽章用的密鑰。換掉它，所有帳號都會變成新帳號 */
  ACCOUNT_KEY: string;
}

/** 每個執行個體每分鐘最多記幾筆。被灌量時不必筆筆都記，統計本身也會變成費用 */
const MAX_COUNTS = 200;
let counted = { minute: 0, times: 0 };

/** 匿名次數：只有事件名稱與分類 */
export function count(env: Env, name: string, ...details: string[]): void {
  const minute = Math.floor(Date.now() / 60_000);
  if (counted.minute !== minute) counted = { minute, times: 0 };
  if (++counted.times > MAX_COUNTS) return;
  env.COUNTS.writeDataPoint({ indexes: [name], blobs: [name, ...details] });
}
