/** 還不知道是誰的請求怎麼限制次數。來源位址只用來計數，不保存（docs/11-accounts.md 第 4 節）。 */
import type { RateLimiter } from './env.ts';

/** 正字檢查一次最多 300,000 字。中文以 \uXXXX 傳送時每字 6 位元組，2 MB 才放得下（docs/09-decisions.md P27） */
export const MAX_BODY_BYTES = 2_000_000;

/** 正字檢查的運算量與文字長度成正比，所以長的請求多算幾次：每 20 KB（約 6,000 字）算一次 */
const BYTES_PER_UNIT = 20_000;
/** 沒有標明長度的請求，當成這麼長 */
const UNKNOWN_BYTES = 200_000;

/** 每分鐘的連線次數 */
export function allowed(limiter: RateLimiter, key: string, request: Request): Promise<boolean> {
  return within(limiter, key, weight(request));
}

/** 有沒有超過次數。計數的服務本身故障時放行：限流是為了防濫用，不該讓一般人因此不能用 */
export async function within(limiter: RateLimiter, key: string, delta = 1): Promise<boolean> {
  try {
    return (await limiter.limit({ key, delta })).success;
  } catch (error) {
    console.error(`limiter: ${error instanceof Error ? error.name : 'unknown error'}`);
    return true;
  }
}

/** 登入相關的表單最多這麼大。最長的是 AI 工具證明身分用的簽章，登入程式庫收到 16 KB */
const MAX_FORM_BYTES = 24_000;
/** 登入相關的表單最多幾個欄位。程式庫逐一核對有沒有重複，花的時間和欄位數的平方成正比 */
const MAX_FORM_FIELDS = 50;

/** 把請求的內容整份讀進來；超過上限就不再讀，回傳 null */
export async function readText(request: Request, limit: number): Promise<string | null> {
  if (Number(request.headers.get('Content-Length') ?? 0) > limit) return null;
  const decoder = new TextDecoder();
  let text = '';
  let size = 0;
  for await (const chunk of (request.body ?? []) as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > limit) return null;
    text += decoder.decode(chunk, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * 登入相關的表單：太大、或欄位太多就是 null。登入程式庫自己會把整個內容讀進記憶體，沒有上限，
 * 而這些網址不必登入就能送（docs/09-decisions.md P83）
 */
export async function readForm(request: Request): Promise<{ request: Request; text: string } | null> {
  const text = await readText(request, MAX_FORM_BYTES);
  if (text === null) return null;
  const { url, method, headers } = request;
  const isForm = /form/i.test(headers.get('Content-Type') ?? '');
  if (isForm && text.split('&').length > MAX_FORM_FIELDS) return null;
  return { request: new Request(url, { method, headers, body: text, redirect: 'manual' }), text };
}

function weight(request: Request): number {
  if (request.method !== 'POST') return 1;
  const bytes = Number(request.headers.get('Content-Length') ?? UNKNOWN_BYTES);
  return 1 + Math.floor(Math.min(bytes, MAX_BODY_BYTES) / BYTES_PER_UNIT);
}

/** 從別人的 Cloudflare Worker 連來的，全都是這個位址 */
const WORKERS = '2a06:98c0:3600:0';

/** 請求從哪裡來 */
export function sourceOf(request: Request): string {
  const source = network(request.headers.get('CF-Connecting-IP') ?? 'unknown');
  // Cloudflare 另外標明是哪個網域的 Worker，才不會一個人搗亂、所有架在 Worker 上的工具都不能用
  return source === WORKERS ? `${source} ${request.headers.get('CF-Worker') ?? ''}` : source;
}

/**
 * 開始登入、登記工具時，請求從哪裡來。IPv6 看得比 sourceOf 粗：有些業者一次給一個客戶 65,536 段（/48），
 * 一段一段換，一個人就能用完整個服務每分鐘的登入次數，別人都不能登入
 */
export function siteOf(request: Request): string {
  const source = sourceOf(request);
  return source.startsWith(WORKERS) ? source : source.split(':').slice(0, 3).join(':');
}

/** 一個人通常拿到整段 IPv6（/64），換個位址就能重新計數，所以只看前半段 */
export function network(address: string): string {
  if (!address.includes(':')) return address;
  const [head = '', tail] = address.split('::');
  const left = head.split(':').filter(Boolean);
  const right = tail?.split(':').filter(Boolean) ?? [];
  const zeros = tail === undefined ? 0 : Math.max(0, 8 - left.length - right.length);
  return [...left, ...Array<string>(zeros).fill('0'), ...right]
    .slice(0, 4)
    .map((group) => Number.parseInt(group, 16).toString(16))
    .join(':');
}

const MINUTE = 60_000;

/**
 * 一直送出無效憑證的來源。每一個都要查一次 KV，而 KV 不在 Cloudflare 的花費上限內。
 * 只算失敗的次數，因為 AI 工具的使用者共用少數幾個位址，成功的請求不能算在一起。
 */
export class FailingSources {
  readonly #until = new Map<string, number>();

  has(source: string): boolean {
    const until = this.#until.get(source);
    if (until === undefined) return false;
    if (until > Date.now()) return true;
    this.#until.delete(source);
    return false;
  }

  /** cost 是這一次失敗算幾次 */
  async add(limiter: RateLimiter, source: string, cost = 1): Promise<void> {
    if (await within(limiter, source, cost)) return;
    // 來源很多時，整份重來，記憶體才不會一直長
    if (this.#until.size >= 1_000) this.#until.clear();
    this.#until.set(source, Date.now() + MINUTE);
  }
}
