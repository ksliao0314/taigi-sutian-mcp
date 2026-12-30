/** 測試雲端版用的設定、瀏覽器與登入流程。 */
import { createHash, randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { d1Statements } from '../../scripts/export-d1.ts';
import type { D1Database } from '../../src/store/d1.ts';
import { chooseAccount, GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET } from './google.ts';

/** 測試時的正式網址。登入程式庫只允許本機使用沒有加密的網址 */
export const ORIGIN = 'http://localhost';
export const REDIRECT = 'https://client.example/callback';

export const workerConfig = (googleTokenUrl: string) => ({
  configPath: './wrangler.jsonc',
  vars: { PUBLIC_ORIGIN: ORIGIN, GOOGLE_CLIENT_ID, GOOGLE_TOKEN_URL: googleTokenUrl },
  secrets: { GOOGLE_CLIENT_SECRET, ACCOUNT_KEY: 'test-key' },
});

/** 建立帳號資料庫的資料表，和正式環境用同一份檔案 */
export async function migrateAccounts(db: D1Database): Promise<void> {
  for (const name of readdirSync('migrations').sort()) {
    const sql = readFileSync(`migrations/${name}`, 'utf8').replace(/--.*$/gm, '');
    const statements = sql.split(';').filter((statement) => statement.trim());
    await db.batch(statements.map((statement) => db.prepare(statement)));
  }
}

/** 辭典只匯入來源與版本，足夠跑不必查詞條的 taigi_convert */
export async function importSources(db: D1Database): Promise<void> {
  for (const statement of d1Statements('build/taigi.sqlite')) {
    if (/^(CREATE TABLE|INSERT INTO) "?source\b/.test(statement)) await db.batch([db.prepare(statement)]);
  }
}

export type Send = (path: string, init?: RequestInit) => Promise<Response>;

/** 直接連到本機的 Worker，並讓它看到指定的網址。沒有轉址、沒有 Cookie */
export function sender(base: string, origin = ORIGIN): Send {
  let count = 0;
  return (path, init) => {
    const headers = new Headers(init?.headers);
    headers.set('MF-Original-URL', origin + path);
    // 每次用新的連線：本機伺服器會關掉閒置的連線，剛好在關閉時重複使用就會中斷
    headers.set('Connection', 'close');
    // 每個請求換一個來源位址，測試才不會碰到登入前的次數上限
    if (!headers.has('CF-Connecting-IP')) {
      headers.set('CF-Connecting-IP', `10.${count >> 16}.${(count >> 8) & 255}.${count++ & 255}`);
    }
    return fetch(base, { redirect: 'manual', ...init, headers });
  };
}

/** 會記住 Cookie、會送出表單的瀏覽器 */
export class Browser {
  readonly cookies = new Map<string, string>();
  readonly #send: Send;

  constructor(send: Send) {
    this.#send = send;
  }

  async open(path: string, init: RequestInit = {}): Promise<Response> {
    const headers = new Headers(init.headers);
    headers.set('Accept', 'text/html,application/xhtml+xml');
    headers.set('Cookie', [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '));
    const response = await this.#send(path, { ...init, headers });
    for (const line of response.headers.getSetCookie()) {
      const [, name = '', value = ''] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (/max-age=0/i.test(line)) this.cookies.delete(name);
      else this.cookies.set(name, value);
    }
    return response;
  }

  submit(path: string, fields: Record<string, string>, origin = ORIGIN): Promise<Response> {
    return this.open(path, {
      method: 'POST',
      body: new URLSearchParams(fields),
      headers: { Origin: origin },
    });
  }
}

/** AI 工具這一端 */
export class Tool {
  readonly verifier = randomBytes(32).toString('base64url');
  readonly #send: Send;
  readonly clientId: string;

  private constructor(send: Send, clientId: string) {
    this.#send = send;
    this.clientId = clientId;
  }

  static async register(send: Send, name = '測試工具', redirect = REDIRECT): Promise<Tool> {
    const response = await send('/oauth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        client_name: name,
        redirect_uris: [redirect],
        token_endpoint_auth_method: 'none',
      }),
    });
    return new Tool(send, ((await response.json()) as { client_id: string }).client_id);
  }

  loginPath(changes: Record<string, string> = {}): string {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: this.clientId,
      redirect_uri: REDIRECT,
      state: 'client-state',
      code_challenge: createHash('sha256').update(this.verifier).digest('base64url'),
      code_challenge_method: 'S256',
      resource: `${ORIGIN}/mcp`,
      ...changes,
    });
    return `/authorize?${query}`;
  }

  token(fields: Record<string, string>): Promise<Response> {
    const body = new URLSearchParams({
      client_id: this.clientId,
      resource: `${ORIGIN}/mcp`,
      ...fields,
    });
    return this.#send('/oauth/token', { method: 'POST', body });
  }

  exchange(callback: string): Promise<Response> {
    return this.token({
      grant_type: 'authorization_code',
      code: new URL(callback).searchParams.get('code') ?? '',
      redirect_uri: REDIRECT,
      code_verifier: this.verifier,
    });
  }
}

export interface Tokens {
  access_token: string;
  refresh_token: string;
  expires_in: number;
}

export const handleOf = async (response: Response) =>
  /name="handle" value="([^"]+)"/.exec(await response.text())?.[1] ?? '';

/** 走完整個登入流程，拿到憑證 */
export async function signIn(send: Send, sub: string, client?: Tool): Promise<Tokens> {
  const tool = client ?? (await Tool.register(send));
  const browser = new Browser(send);
  const path = tool.loginPath();
  const handle = await handleOf(await browser.open(path));
  const toGoogle = await browser.submit(path, { handle, decision: 'approve' });
  const back = await browser.open(chooseAccount(toGoogle.headers.get('Location') ?? '', sub));
  return (await (await tool.exchange(back.headers.get('Location') ?? '')).json()) as Tokens;
}
