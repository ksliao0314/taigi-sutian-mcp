/** 用 Google 確認使用者是誰。只取帳號編號；一起收到的電子郵件不使用、不保存。 */

import type { Env } from '../env.ts';
import type { Language } from './pages.ts';

const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
const ISSUERS = ['https://accounts.google.com', 'accounts.google.com'];
const TIMEOUT = 8_000;

export const CALLBACK_PATH = '/auth/google/callback';

/** Google 沒有確認身分：使用者取消、憑證過期、設定錯誤或連不上 */
export class GoogleError extends Error {
  override name = 'GoogleError';
}

export async function googleSignInUrl(
  env: Env,
  state: string,
  verifier: string,
  language: Language,
): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier));
  const url = new URL(AUTHORIZE_URL);
  url.search = new URLSearchParams({
    client_id: env.GOOGLE_CLIENT_ID,
    redirect_uri: env.PUBLIC_ORIGIN + CALLBACK_PATH,
    response_type: 'code',
    // Google 規定至少要帶 email 或 profile 其中一項
    scope: 'openid email',
    state,
    code_challenge: base64url(new Uint8Array(digest)),
    code_challenge_method: 'S256',
    prompt: 'select_account',
    hl: language === 'en' ? 'en' : 'zh-TW',
  }).toString();
  return url.href;
}

/** 用回呼網址帶回來的代碼換取使用者的帳號編號 */
export async function googleSubject(env: Env, request: Request, verifier: string): Promise<string> {
  const code = new URL(request.url).searchParams.get('code');
  if (!code) throw new GoogleError('no code');
  let claims: Record<string, unknown>;
  try {
    const response = await fetch(env.GOOGLE_TOKEN_URL ?? TOKEN_URL, {
      method: 'POST',
      body: new URLSearchParams({
        code,
        client_id: env.GOOGLE_CLIENT_ID,
        client_secret: env.GOOGLE_CLIENT_SECRET,
        redirect_uri: env.PUBLIC_ORIGIN + CALLBACK_PATH,
        grant_type: 'authorization_code',
        code_verifier: verifier,
      }),
      signal: AbortSignal.timeout(TIMEOUT),
    });
    if (!response.ok) throw new GoogleError(`token endpoint ${response.status}`);
    const { id_token: token } = (await response.json()) as { id_token: string };
    // 直接從 Google 的加密連線取得，依官方文件不必再驗簽章
    claims = JSON.parse(new TextDecoder().decode(fromBase64url(token.split('.')[1] ?? '')));
  } catch (error) {
    throw error instanceof GoogleError ? error : new GoogleError('token endpoint unreachable');
  }
  const { iss, aud, exp, sub } = claims;
  const valid =
    ISSUERS.includes(iss as string) && aud === env.GOOGLE_CLIENT_ID && Number(exp) * 1000 > Date.now();
  if (!valid || typeof sub !== 'string' || !sub) throw new GoogleError('invalid id token');
  return sub;
}

/** 帶密鑰的雜湊，取前 128 位元。用來產生帳號代碼，也用來簽章 */
export async function keyedHash(key: string, text: string): Promise<string> {
  const encoder = new TextEncoder();
  const algorithm = { name: 'HMAC', hash: 'SHA-256' };
  const imported = await crypto.subtle.importKey('raw', encoder.encode(key), algorithm, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', imported, encoder.encode(text));
  return base64url(new Uint8Array(signature).subarray(0, 16));
}

export function randomToken(): string {
  return base64url(crypto.getRandomValues(new Uint8Array(32)));
}

function base64url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');
}

function fromBase64url(text: string): Uint8Array {
  return Uint8Array.from(atob(text.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
}
