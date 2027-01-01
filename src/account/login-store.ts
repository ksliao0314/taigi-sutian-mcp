/**
 * 登入程式庫存放資料的地方。程式庫只認得 KV 的介面，這裡依「是誰造成的寫入」分到兩處：
 *
 * - Google 確認過的帳號拿到的授權與憑證放 KV。每次請求都要讀，KV 不怕大量讀取。
 * - 還沒登入就能造成的寫入（登記 AI 工具、登入到一半的狀態）放 D1。KV 的寫入每百萬次 5 美元，
 *   又不在 Cloudflare 的花費上限內，不能讓任何人都寫得到；D1 便宜，每月額度也多 50 倍。
 */
import type { D1Database } from '../store/d1.ts';

export interface KvNamespace {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: PutOptions): Promise<void>;
  delete(key: string): Promise<void>;
  list(options: { prefix: string; limit?: number; cursor?: string }): Promise<unknown>;
}

interface PutOptions {
  expirationTtl?: number;
  expiration?: number;
  metadata?: unknown;
}

/** 授權與憑證的鍵。帳號代碼與編號的長度固定，亂編的憑證多半在這裡就看得出來，不必查 KV */
const CREDENTIAL = /^(grant:[\w-]{22}:[\w-]{16}|token:[\w-]{22}:[\w-]{16}:[0-9a-f]{64})$/;
const isCredential = (key: string) => key.startsWith('grant:') || key.startsWith('token:');

const DAY = 86_400;
/** 登記之後沒有人用它登入的 AI 工具，只留一天 */
const UNUSED_CLIENT = DAY;
/** 有人登入之後，和憑證一樣留 90 天；持續使用時，程式庫會自動延長 */
const USED_CLIENT = 90 * DAY;

/** 用過的憑證記在記憶體裡這麼久，同一個人連續查詢就不必每次讀 KV */
const REMEMBER = 60_000;
const MAX_REMEMBERED = 1_000;

/** AI 工具登記時可以填聯絡人，多半是電子郵件。用不到，而且本服務不保存電子郵件 */
function withoutContacts(client: string): string {
  const { contacts: _, ...rest } = JSON.parse(client) as Record<string, unknown>;
  return JSON.stringify(rest);
}

const now = () => Math.floor(Date.now() / 1000);

export class LoginStore implements KvNamespace {
  readonly #kv: KvNamespace;
  readonly #db: D1Database;
  readonly #tokens = new Map<string, { until: number; value: string }>();

  constructor(kv: KvNamespace, db: D1Database) {
    this.#kv = kv;
    this.#db = db;
  }

  get(key: string): Promise<string | null>;
  get(key: string, options: { type: 'json' }): Promise<unknown>;
  async get(key: string, options?: { type: 'json' }): Promise<unknown> {
    const value = isCredential(key) ? await this.#credential(key) : await this.#state(key);
    return value !== null && options?.type === 'json' ? JSON.parse(value) : value;
  }

  async put(key: string, value: string, options: PutOptions = {}): Promise<void> {
    if (isCredential(key)) return this.#kv.put(key, value, options);
    const kept = key.startsWith('client:') ? withoutContacts(value) : value;
    const ttl = options.expirationTtl ?? USED_CLIENT;
    const first = key.startsWith('client:') ? Math.min(ttl, UNUSED_CLIENT) : ttl;
    await this.#run(
      `INSERT INTO login_state (key, value, expires) VALUES (?1, ?2, ?3)
       ON CONFLICT DO UPDATE SET value = excluded.value, expires = ?4`,
      [key, kept, now() + first, now() + ttl],
    );
  }

  async delete(key: string): Promise<void> {
    if (!isCredential(key)) {
      await this.#run('DELETE FROM login_state WHERE key = ?', [key]);
      return;
    }
    this.#tokens.delete(key);
    await this.#kv.delete(key);
  }

  /** 程式庫只會列出授權與憑證 */
  list(options: { prefix: string; limit?: number; cursor?: string }): Promise<unknown> {
    return this.#kv.list(options);
  }

  /** 有人用這個 AI 工具登入成功，登記的資料改為留 90 天 */
  async keepClient(clientId: string): Promise<void> {
    await this.#run('UPDATE login_state SET expires = ? WHERE key = ?', [
      now() + USED_CLIENT,
      `client:${clientId}`,
    ]);
  }

  /** 這個請求帶的憑證，是不是剛剛才確認過有效 */
  async remembers(request: Request): Promise<boolean> {
    const token = /^Bearer\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1] ?? '';
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token)));
    const id = [...digest].map((byte) => byte.toString(16).padStart(2, '0')).join('');
    return this.#remembered(`token:${token.split(':').slice(0, 2).join(':')}:${id}`) !== null;
  }

  async #credential(key: string): Promise<string | null> {
    if (!CREDENTIAL.test(key)) return null;
    // 授權會隨著換發憑證改變，每次都要讀最新的
    if (key.startsWith('grant:')) return this.#kv.get(key);
    const known = this.#remembered(key);
    if (known) return known;
    const value = await this.#kv.get(key);
    if (value === null) return null;
    const oldest = this.#tokens.size >= MAX_REMEMBERED ? this.#tokens.keys().next().value : undefined;
    if (oldest !== undefined) this.#tokens.delete(oldest);
    this.#tokens.set(key, { until: Date.now() + REMEMBER, value });
    return value;
  }

  #remembered(key: string): string | null {
    const known = this.#tokens.get(key);
    if (!known) return null;
    if (known.until > Date.now()) return known.value;
    this.#tokens.delete(key);
    return null;
  }

  async #state(key: string): Promise<string | null> {
    // 登入到一半的狀態只能用一次。讀的同時刪掉，同一份重複送很多次也只有一次有效
    if (key.startsWith('transaction:')) {
      const used = await this.#run('DELETE FROM login_state WHERE key = ? AND expires > ? RETURNING value', [
        key,
        now(),
      ]);
      return used[0] ? String(used[0].value) : null;
    }
    const rows = await this.#run('SELECT value FROM login_state WHERE key = ? AND expires > ?', [key, now()]);
    return rows[0] ? String(rows[0].value) : null;
  }

  async #run(sql: string, params: (string | number)[]) {
    const [result] = await this.#db.batch([this.#db.prepare(sql).bind(...params)]);
    return result?.results ?? [];
  }
}
