/** 登入流程：AI 工具要求連線 → 本服務的同意頁 → Google → 回到 AI 工具。憑證的核發與檢查都交給程式庫。 */
import {
  AuthorizationError,
  authorizationErrorRedirect,
  CimdFetchError,
} from '@cloudflare/workers-oauth-provider';
import { count, type Env } from '../env.ts';
import type { Accounts } from './accounts.ts';
import { GoogleError, googleSignInUrl, googleSubject, keyedHash, randomToken } from './google.ts';
import { isKnownClient, isOwnComputer } from './known-clients.ts';
import type { LoginStore } from './login-store.ts';
import { consentPage, disabledPage, type Language, languageOf, loginFailedPage } from './pages.ts';

/** AI 工具開啟的登入頁 */
export async function authorize(request: Request, env: Env, accounts: Accounts): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const language = languageOf(request);
  if (request.method !== 'POST') {
    // 先算次數：下一步可能要讀工具自己指定的網址
    if (!(await accounts.take('login'))) return loginFailedPage('busy', 429, language);
    const wanted = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(wanted);
    const { handle, headers } = await oauth.beginConsent(wanted);
    return consentPage(details, handle, headers, language);
  }
  const form = await request.formData().catch(() => null);
  if (!form) return loginFailedPage('incomplete', 400, language);
  const handle = String(form.get('handle'));
  const decision = form.get('decision');
  if (decision === 'deny') {
    const { headers } = await oauth.denyConsent(request, handle);
    count(env, 'login', 'cancelled');
    return new Response(null, { status: 302, headers });
  }
  // 有些外掛會自己送出表單，不帶按鈕的值。那不是取消，不能告訴 AI 工具使用者拒絕了
  if (decision !== 'approve') {
    count(env, 'login', 'undecided');
    return loginFailedPage('undecided', 400, language);
  }
  const approved = await oauth.approveConsent(request, handle);
  const verifier = randomToken();
  const { state, headers } = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  });
  headers.set('Location', await googleSignInUrl(env, state, verifier, language));
  return new Response(null, { status: 302, headers });
}

/** 從 Google 回來 */
export async function finishLogin(
  request: Request,
  env: Env,
  accounts: Accounts,
  store: LoginStore,
): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  const { request: wanted, data, headers } = await oauth.finishUpstream<{ verifier: string }>(request);
  const refused = new URL(request.url).searchParams.get('error');
  if (refused !== null) {
    // 使用者在 Google 按取消是 access_denied；其他的（暫時不能用、公司的管理員不允許）是沒有成功，分開記
    const cancelled = refused === 'access_denied';
    count(env, 'login', cancelled ? 'declined' : 'google');
    const answer =
      cancelled || refused === 'admin_policy_enforced' ? 'access_denied' : 'temporarily_unavailable';
    headers.set('Location', authorizationErrorRedirect(wanted, answer));
    return new Response(null, { status: 302, headers });
  }
  const code = await accountCode(env, request, data.verifier);
  const signedIn = await accounts.signIn(code);
  if (signedIn !== 'ok') {
    count(env, 'login', signedIn);
    return signedIn === 'disabled'
      ? disabledPage(code, headers, languageOf(request))
      : loginFailedPage('too_many', 429, languageOf(request), { headers });
  }
  const { redirectTo } = await oauth.completeAuthorization({
    request: wanted,
    userId: code,
    metadata: {},
    scope: wanted.scope,
    props: { account: code },
  });
  await store.keepClient(wanted.clientId);
  count(env, 'login', 'ok');
  headers.set('Location', redirectTo);
  return new Response(null, { status: 302, headers });
}

/** 帳號代碼：Google 帳號編號經過帶密鑰的雜湊，沒有密鑰就無法反推 */
export async function accountCode(env: Env, request: Request, verifier: string): Promise<string> {
  return keyedHash(env.ACCOUNT_KEY, `google:${await googleSubject(env, request, verifier)}`);
}

/** 登入過程的錯誤：能安全送回 AI 工具的就送回去，其餘顯示在頁面上 */
export function loginError(error: unknown, env: Env, language: Language): Response {
  if (error instanceof AuthorizationError) {
    count(env, 'login', error.code);
    // 誰都能登記工具，所以還沒有人按下同意之前，不自動轉到不認識的網站，免得本服務的網址被拿去騙人點
    if (error.redirectTo && (isKnownClient(error.redirectTo) || isOwnComputer(error.redirectTo))) {
      return new Response(null, { status: 302, headers: { Location: error.redirectTo } });
    }
    if (error.redirectTo) return loginFailedPage('bad_request', 400, language, { code: error.code });
    return loginFailedPage('expired', 400, language);
  }
  if (error instanceof CimdFetchError) {
    count(env, 'login', 'unknown_client');
    return loginFailedPage('unknown_client', 400, language);
  }
  if (error instanceof GoogleError) {
    count(env, 'login', 'google');
    return loginFailedPage('google', 502, language);
  }
  console.error(`login: ${error instanceof Error ? error.name : 'unknown error'}`);
  count(env, 'login', 'error');
  return loginFailedPage('error', 500, language);
}
