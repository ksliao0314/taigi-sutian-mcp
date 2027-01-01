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
import { consentPage, disabledPage, loginFailedPage } from './pages.ts';

/** AI 工具開啟的登入頁 */
export async function authorize(request: Request, env: Env, accounts: Accounts): Promise<Response> {
  const oauth = env.OAUTH_PROVIDER;
  if (request.method !== 'POST') {
    const wanted = await oauth.parseAuthRequest(request);
    const details = await oauth.describeConsent(wanted);
    if (!(await accounts.take('login'))) {
      return loginFailedPage('現在登入的人太多，請等一分鐘再試。', 429);
    }
    const { handle, headers } = await oauth.beginConsent(wanted);
    return consentPage(details, handle, headers);
  }
  const form = await request.formData().catch(() => null);
  if (!form) return loginFailedPage('送出的內容不完整。', 400);
  const handle = String(form.get('handle'));
  if (form.get('decision') !== 'approve') {
    count(env, 'login', 'declined');
    return new Response(null, { status: 302, headers: (await oauth.denyConsent(request, handle)).headers });
  }
  const approved = await oauth.approveConsent(request, handle);
  const verifier = randomToken();
  const { state, headers } = await oauth.beginUpstream(approved.request, {
    data: { verifier },
    headers: approved.headers,
  });
  headers.set('Location', await googleSignInUrl(env, state, verifier));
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
  if (new URL(request.url).searchParams.has('error')) {
    count(env, 'login', 'declined');
    headers.set('Location', authorizationErrorRedirect(wanted, 'access_denied'));
    return new Response(null, { status: 302, headers });
  }
  const code = await accountCode(env, request, data.verifier);
  const signedIn = await accounts.signIn(code);
  if (signedIn !== 'ok') {
    count(env, 'login', signedIn);
    return signedIn === 'disabled'
      ? disabledPage(code, headers)
      : loginFailedPage('這個 Google 帳號今天登入太多次了，請明天再試。', 429, headers);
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
export function loginError(error: unknown, env: Env): Response {
  if (error instanceof AuthorizationError) {
    count(env, 'login', error.code);
    // 誰都能登記工具，所以還沒有人按下同意之前，不自動轉到不認識的網站，免得本服務的網址被拿去騙人點
    if (error.redirectTo && (isKnownClient(error.redirectTo) || isOwnComputer(error.redirectTo))) {
      return new Response(null, { status: 302, headers: { Location: error.redirectTo } });
    }
    if (error.redirectTo) return loginFailedPage(`AI 工具送來的連線要求有問題（${error.code}）。`, 400);
    return loginFailedPage('這個登入頁已經過期、用過，或是連線要求不完整。', 400);
  }
  if (error instanceof CimdFetchError) {
    count(env, 'login', 'unknown_client');
    return loginFailedPage('暫時無法確認這個 AI 工具的身分。', 400);
  }
  if (error instanceof GoogleError) {
    count(env, 'login', 'google');
    return loginFailedPage('Google 沒有確認你的身分。', 502);
  }
  console.error(`login: ${error instanceof Error ? error.name : 'unknown error'}`);
  count(env, 'login', 'error');
  return loginFailedPage('伺服器發生內部錯誤，請稍後再試。', 500);
}
