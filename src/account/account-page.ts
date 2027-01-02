/** /account：使用者看自己的用量、刪除資料。沒有存電子郵件，所以只能用 Google 登入來確認是誰的資料。 */
import type { Env } from '../env.ts';
import type { Accounts } from './accounts.ts';
import { GoogleError, googleSignInUrl, keyedHash, randomToken } from './google.ts';
import { accountCode } from './login.ts';
import { accountPage, deletedPage, type Language, languageOf, reopenPage, signInPage } from './pages.ts';

/** 和 AI 工具的登入共用同一個回呼網址，用開頭分辨 */
const STATE_PREFIX = 'account.';
const LOGIN_COOKIE = '__Host-taigi-login';
const SESSION_COOKIE = '__Host-taigi-account';
const LOGIN_SECONDS = 600;
const SESSION_SECONDS = 3_600;

export function isAccountLogin(url: URL): boolean {
  return url.searchParams.get('state')?.startsWith(STATE_PREFIX) ?? false;
}

export async function account(request: Request, env: Env, accounts: Accounts): Promise<Response> {
  const code = await signedIn(request, env);
  const language = languageOf(request);
  if (request.method !== 'POST') {
    return code ? accountPage(await accounts.get(code), language) : signInPage(language);
  }
  // 只接受這個頁面自己送出的要求
  if (request.headers.get('Origin') !== env.PUBLIC_ORIGIN) return reopenPage(403, language);

  const form = await request.formData().catch(() => null);
  if (!form) return reopenPage(400, language);
  const action = form.get('action');
  if (action === 'sign-in') return beginLogin(env, language);
  if (action === 'sign-out') return redirect('/account', cookie(SESSION_COOKIE, '', 0));
  if (action !== 'delete' || !code) return redirect('/account');
  // 已經刪除過、或從來沒有連過工具的，就沒有東西要刪。列出憑證要付 KV 的費用，不能讓人一直重送
  if (await accounts.exists(code)) {
    // 先登出所有 AI 工具，之後才不會又產生新的用量
    await signOutTools(env, code);
    await accounts.delete(code);
  }
  return deletedPage(new Headers({ 'Set-Cookie': cookie(SESSION_COOKIE, '', 0) }), language);
}

async function signOutTools({ OAUTH_PROVIDER: oauth }: Env, code: string): Promise<void> {
  let cursor: string | undefined;
  do {
    const grants = await oauth.listUserGrants(code, cursor ? { cursor } : {});
    await Promise.all(grants.items.map(({ id }) => oauth.revokeGrant(id, code)));
    cursor = grants.cursor;
  } while (cursor);
}

async function beginLogin(env: Env, language: Language): Promise<Response> {
  const state = STATE_PREFIX + randomToken();
  const verifier = randomToken();
  const location = await googleSignInUrl(env, state, verifier, language);
  return redirect(location, cookie(LOGIN_COOKIE, `${state}.${verifier}`, LOGIN_SECONDS));
}

/** 從 Google 回來 */
export async function finishAccountLogin(request: Request, env: Env, accounts: Accounts): Promise<Response> {
  const language = languageOf(request);
  const query = new URL(request.url).searchParams;
  const [prefix, random, verifier] = (readCookie(request, LOGIN_COOKIE) ?? '').split('.');
  // 只認同一個瀏覽器剛才開始的登入
  if (!verifier || query.get('state') !== `${prefix}.${random}`) {
    return signInPage(language, 'expired');
  }
  if (query.has('error')) return redirect('/account', cookie(LOGIN_COOKIE, '', 0));
  // 這個 Cookie 沒有簽章，誰都能自己做一個來讓本服務連到 Google，所以也算進整個服務的登入次數
  if (!(await accounts.take('login'))) return signInPage(language, 'busy');
  try {
    const code = await accountCode(env, request, verifier);
    const expires = Math.floor(Date.now() / 1000) + SESSION_SECONDS;
    const session = `${code}.${expires}`;
    const value = `${session}.${await signature(env, session)}`;
    return redirect('/account', cookie(LOGIN_COOKIE, '', 0), cookie(SESSION_COOKIE, value, SESSION_SECONDS));
  } catch (error) {
    if (error instanceof GoogleError) return signInPage(language, 'google');
    throw error;
  }
}

/** 已登入帳號頁的帳號代碼 */
async function signedIn(request: Request, env: Env): Promise<string | null> {
  const [code, expires, signed] = (readCookie(request, SESSION_COOKIE) ?? '').split('.');
  if (!code || !signed || !(Number(expires) * 1000 > Date.now())) return null;
  return sameText(signed, await signature(env, `${code}.${expires}`)) ? code : null;
}

function signature(env: Env, session: string): Promise<string> {
  return keyedHash(env.ACCOUNT_KEY, `session:${session}`);
}

/** 不論從哪個字開始不同，都花一樣的時間 */
function sameText(a: string, b: string): boolean {
  let difference = a.length ^ b.length;
  for (let i = 0; i < b.length; i++) difference |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return difference === 0;
}

function readCookie(request: Request, name: string): string | undefined {
  const pairs = request.headers.get('Cookie')?.split('; ') ?? [];
  return pairs.find((pair) => pair.startsWith(`${name}=`))?.slice(name.length + 1);
}

function cookie(name: string, value: string, seconds: number): string {
  return `${name}=${value}; Path=/; Max-Age=${seconds}; Secure; HttpOnly; SameSite=Lax`;
}

function redirect(location: string, ...cookies: string[]): Response {
  const headers = new Headers({ Location: location, 'Cache-Control': 'no-store' });
  for (const value of cookies) headers.append('Set-Cookie', value);
  return new Response(null, { status: 303, headers });
}
