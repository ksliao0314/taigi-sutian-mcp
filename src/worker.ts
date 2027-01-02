/**
 * Cloudflare Workers 進入點。MCP 端點要登入才能用（docs/11-accounts.md）。
 * 不寫任何紀錄檔，也不保存 IP 與請求內容；只計匿名次數與每個帳號的用量（docs/06-architecture.md 第 7 節）。
 */
import { OAuthError, OAuthProvider } from '@cloudflare/workers-oauth-provider';
import { createMcpHandler } from '@modelcontextprotocol/server';
import extendedText from '#data/extended.tsv';
import pinyinText from '#data/hanzi-pinyin.json';
import lexiconText from '#data/lexicon.json';
import siteText from '#data/site.json';
import { account, finishAccountLogin, isAccountLogin } from './account/account-page.ts';
import { Accounts } from './account/accounts.ts';
import { CALLBACK_PATH } from './account/google.ts';
import { isKnownClient } from './account/known-clients.ts';
import { authorize, finishLogin, loginError } from './account/login.ts';
import { LoginStore } from './account/login-store.ts';
import { page as htmlPage, languageOf } from './account/pages.ts';
import { ExtendedLexicon } from './core/extended.ts';
import { Lexicon } from './core/lexicon.ts';
import { count, type Env } from './env.ts';
import { checkHealth } from './health.ts';
import {
  allowed,
  FailingSources,
  MAX_BODY_BYTES,
  readForm,
  readText,
  siteOf,
  sourceOf,
  within,
} from './limits.ts';
import { createServer, DEFAULT_ENTRY_URL, SERVER_INFO } from './mcp/server.ts';
import type { Admission, ToolContext, ToolEvent } from './mcp/tool.ts';
import { HTTPS_ONLY, type PageFile, servePage } from './pages.ts';
import { D1Runner } from './store/d1.ts';
import { SqlDictStore } from './store/sql-store.ts';

const HOUR = 3_600;
const DAY = 24 * HOUR;

/** AI 工具登記的資料最多這麼大，和登入程式庫對公開身分文件的限制差不多 */
const MAX_CLIENT_BYTES = 5_000;
/** 每個來源每分鐘能送 300 次無效的憑證（wrangler.jsonc）；換發憑證失敗一次算 5 次，也就是 60 次 */
const FAILED_RENEWAL_COST = 5;
/** 登入網址最多這麼長。整串會存進資料庫，正常的不到 1,000 字 */
const MAX_LOGIN_URL = 8_000;
/** 每天清一次過期的帳號資料；其他時間只清登入到一半的狀態 */
const DAILY = '30 17 * * *';

// 詞表到第一次用到時才解析，之後同一個執行個體的所有請求共用。平台限制啟動只能花 1 秒，
// 而說明頁、登入與 taigi_search 都用不到詞表（docs/09-decisions.md P43）
let lexicon: Lexicon | undefined;
let extended: ExtendedLexicon | undefined;
let site: Record<string, PageFile> | undefined;

/** 登入時交給程式庫保管、通過憑證檢查後取回的資料 */
type RequestContext = { props: { account: string } };

type Service = ReturnType<typeof createService>;
let service: Service | undefined;

function serviceFor(env: Env): Service {
  service ??= createService(env);
  return service;
}

function loadLexicon(): Lexicon {
  lexicon ??= new Lexicon(JSON.parse(lexiconText), JSON.parse(pinyinText));
  return lexicon;
}

function createService(env: Env) {
  const store = new SqlDictStore(new D1Runner(env.DB));
  const accounts = new Accounts(env.ACCOUNTS);
  const logins = new LoginStore(env.OAUTH_KV, env.ACCOUNTS);
  /** 每個請求一份。不用展開語法複製，那會當場把詞表載進來 */
  const context = (code: string): ToolContext => ({
    store,
    get lexicon() {
      return loadLexicon();
    },
    get extended() {
      extended ??= new ExtendedLexicon(extendedText);
      return extended;
    },
    entryUrlTemplate: env.ENTRY_URL_TEMPLATE ?? DEFAULT_ENTRY_URL,
    record: ({ tool, outcome, error, size, time }: ToolEvent) => count(env, tool, outcome, error, size, time),
    admit: (points) => admit(env, accounts, code, points),
  });
  const mcp = createMcpHandler(({ authInfo }) => createServer(context(String(authInfo?.extra?.account))), {
    responseMode: 'json',
    maxRequestBodySize: MAX_BODY_BYTES,
  });
  const provider = new OAuthProvider<Env>({
    apiRoute: '/mcp',
    apiHandler: {
      async fetch(request: Request, env: Env, ctx: RequestContext) {
        const { account: code } = ctx.props;
        if (!(await allowed(env.ACCOUNT_LIMITER, code, request))) return tooMany(request, env);
        // 憑證已經由程式庫檢查過，這裡只需要知道是哪個帳號
        const authInfo = { token: '', clientId: '', scopes: [], extra: { account: code } };
        if (request.method !== 'POST') return mcp.fetch(request, { authInfo });
        const text = await readText(request, MAX_BODY_BYTES);
        if (text === null) return mcpError(413, '送來的內容太大，上限 2 MB。請把文字分成幾段再送。');
        let parsedBody: unknown;
        try {
          parsedBody = JSON.parse(text);
        } catch {
          return mcpError(400, '送來的內容不是 JSON。', {}, -32700);
        }
        // 一個請求可以帶很多則訊息，有幾則就算幾次
        const more = Array.isArray(parsedBody) ? parsedBody.length - 1 : 0;
        if (more > 0 && !(await within(env.ACCOUNT_LIMITER, code, more))) return tooMany(request, env);
        return mcp.fetch(request, { authInfo, parsedBody });
      },
    },
    defaultHandler: { fetch: page },
    authorizeEndpoint: '/authorize',
    tokenEndpoint: '/oauth/token',
    clientRegistrationEndpoint: '/oauth/register',
    clientRegistrationCallback: async ({ clientMetadata }) => {
      const { size } = new Blob([JSON.stringify(clientMetadata)]);
      if (size > MAX_CLIENT_BYTES) {
        return { description: 'Client metadata is too large' };
      }
      if (await accounts.take('register')) return;
      return { code: 'temporarily_unavailable', description: 'Too many registrations', status: 429 };
    },
    clientIdMetadataDocumentEnabled: true,
    clientIdMetadataDocumentFallback: { eligible: isKnownClient },
    resourceMetadata: {
      resource: `${env.PUBLIC_ORIGIN}/mcp`,
      authorization_servers: [env.PUBLIC_ORIGIN],
      resource_name: '台語正字查詢',
    },
    accessTokenTTL: HOUR,
    // 持續使用就不必再登入，連續 90 天沒用才失效
    refreshTokenTTL: 90 * DAY,
    refreshTokenIdleTTL: 90 * DAY,
    // 核發或換發憑證之前。資料庫不能用時照常核發，已經登入的人才不會被登出
    tokenExchangeCallback: async ({ userId }) => {
      if (!(await accounts.exists(userId).catch(() => true))) {
        throw new OAuthError('invalid_grant', { description: 'This account has been deleted' });
      }
      if (await accounts.countLogin(userId).catch(() => true)) return;
      throw new OAuthError('temporarily_unavailable', {
        description: 'This account has renewed its login too many times today',
        statusCode: 429,
        headers: { 'Retry-After': String(HOUR) },
      });
    },
    // 預設會把錯誤細節寫進紀錄
    onError: ({ code }) => count(env, 'oauth_error', code),
  });
  const handle = async (request: Request, ctx: RequestContext): Promise<Response> => {
    try {
      return await provider.fetch(request, { ...env, OAUTH_KV: logins }, ctx);
    } catch (error) {
      // 存放登入資料的地方暫時不能用。回 503，AI 工具才知道要再試，不會以為要重新登入
      console.error(`login: ${error instanceof Error ? error.name : 'unknown error'}`);
      return unavailable(new URL(request.url).pathname);
    }
  };
  return { store, accounts, logins, failing: new FailingSources(), handle };
}

export default {
  async fetch(request: Request, env: Env, ctx: RequestContext): Promise<Response> {
    return secured(await respond(request, env, ctx));
  },
  async scheduled({ cron }: { cron: string }, env: Env): Promise<void> {
    const { accounts } = serviceFor(env);
    await (cron === DAILY ? accounts.purge() : accounts.purgeLogins());
  },
};

async function respond(request: Request, env: Env, ctx: RequestContext): Promise<Response> {
  const { origin, pathname, search } = new URL(request.url);
  // 登入憑證綁定正式網址，所以舊網址與未加密的連線都轉過去
  if (origin !== env.PUBLIC_ORIGIN) return redirect(308, env.PUBLIC_ORIGIN + pathname + search);
  // 有人用瀏覽器打開端點網址時，帶到說明頁
  if (pathname === '/mcp' && request.method === 'GET' && wantsPage(request)) return redirect(302, '/');
  const { accounts, handle, failing, logins } = serviceFor(env);
  // 帶著憑證的 MCP 請求依帳號計算；其他請求還不知道是誰，依來源計算
  const source = sourceOf(request);
  if (pathname !== '/mcp' || !request.headers.has('Authorization')) {
    if (!(await allowed(env.RATE_LIMITER, source, request))) return tooMany(request, env);
    if (startsLogin(pathname, request.method)) {
      const step = `${request.method === 'POST' ? 'POST ' : ''}${pathname} ${siteOf(request)}`;
      if (!(await within(env.LOGIN_LIMITER, step))) return tooMany(request, env);
    }
    if (pathname === '/authorize' && request.url.length > MAX_LOGIN_URL) {
      return plain(414, '登入網址太長，請回到 AI 工具重新連線。');
    }
    if (request.method !== 'POST' || pathname === '/mcp') return handle(request, ctx);
    const form = await readForm(request).catch(() => null);
    if (!form) return oauthError(413, 'invalid_request', 'Request body is too large');
    if (pathname !== '/oauth/token') return handle(form.request, ctx);
    if (isUnknownClient(form.request, form.text)) {
      // 不認識的工具證明身分時，要讀它的公開文件，還會寫資料庫，而且不必有人登入就能送
      if (!(await within(env.LOGIN_LIMITER, `${pathname} ${siteOf(request)}`))) return tooMany(request, env);
      const free = await accounts.take('token').catch(() => true);
      if (!free) return oauthError(429, 'temporarily_unavailable');
    }
    // 亂編的憑證也要查 KV 才知道是假的。只算沒有成功的，因為同一家 AI 工具的使用者共用位址
    const renewing = `token ${source}`;
    if (failing.has(renewing)) return oauthError(429, 'temporarily_unavailable');
    const response = await handle(form.request, ctx);
    // 註銷憑證不論有沒有這張都回 200，而且要查兩次
    const revoking = !new URLSearchParams(form.text).get('grant_type');
    if (revoking || response.status >= 400) {
      await failing.add(env.FAILURE_LIMITER, renewing, FAILED_RENEWAL_COST);
    }
    return response;
  }
  // 剛剛才確認過的憑證不受影響，因為 AI 工具的使用者共用位址
  if (failing.has(source) && !(await logins.remembers(request))) return tooMany(request, env);
  const response = await handle(request, ctx);
  if (response.status === 401) await failing.add(env.FAILURE_LIMITER, source);
  return response;
}

/** 說明頁與登入頁自己有設，其他的回應（JSON、純文字、轉址、程式庫產生的）在這裡補 */
function secured(response: Response): Response {
  if (response.headers.has('X-Content-Type-Options')) return response;
  const copy = new Response(response.body, response);
  copy.headers.set('X-Content-Type-Options', 'nosniff');
  copy.headers.set('Strict-Transport-Security', HTTPS_ONLY);
  return copy;
}

/** 會寫進資料庫、讀外部網址或連到 Google 的步驟 */
function startsLogin(pathname: string, method: string): boolean {
  if (pathname === '/oauth/register' || pathname === '/account') return method === 'POST';
  return pathname === CALLBACK_PATH || pathname === '/authorize';
}

/** 換發憑證的人自稱是一個公開網址，或要用簽章證明身分，而且不是常見的那幾家 */
function isUnknownClient(request: Request, form: string): boolean {
  const fields = new URLSearchParams(form);
  const basic = /^Basic\s+(\S+)$/i.exec(request.headers.get('Authorization') ?? '')?.[1];
  // 空的欄位程式庫會略過，所以取第一個有內容的
  const client = fields.getAll('client_id').find(Boolean) ?? (basic ? basicUser(basic) : '');
  if (isKnownClient(client)) return false;
  return fields.has('client_assertion') || /^https:/i.test(client);
}

function basicUser(credentials: string): string {
  try {
    return decodeURIComponent(atob(credentials).split(':')[0] ?? '');
  } catch {
    return '';
  }
}

/** MCP 端點與憑證端點以外的網址 */
async function page(request: Request, env: Env): Promise<Response> {
  const url = new URL(request.url);
  const { accounts, logins } = serviceFor(env);
  try {
    switch (url.pathname) {
      case '/authorize':
        return await authorize(request, env, accounts);
      case CALLBACK_PATH:
        return isAccountLogin(url)
          ? await finishAccountLogin(request, env, accounts)
          : await finishLogin(request, env, accounts, logins);
      case '/account':
        return await account(request, env, accounts);
      case '/healthz':
        return await health(env);
    }
  } catch (error) {
    return loginError(error, env, languageOf(request));
  }
  site ??= JSON.parse(siteText) as Record<string, PageFile>;
  return servePage(site, request) ?? plain(404, '找不到這個網址。MCP 端點是 /mcp，使用說明在首頁 /。');
}

/** 不用登入。每次都實際查一次，所以放在依來源計算的次數上限後面 */
async function health(env: Env): Promise<Response> {
  const { store, accounts } = serviceFor(env);
  const result = await checkHealth({ lexicon: loadLexicon, store, pingAccounts: () => accounts.ping() });
  const { version } = SERVER_INFO;
  return 'failed' in result
    ? Response.json({ status: 'error', version, failed: result.failed }, { status: 503 })
    : Response.json({ status: 'ok', version, data_version: result.dataVersion });
}

// ---- 用量上限

/** 工具執行前的檢查：先看每分鐘的點數，再記進當天的用量 */
async function admit(env: Env, accounts: Accounts, code: string, points: number): Promise<Admission> {
  if (!(await within(env.POINT_LIMITER, code, points))) {
    return { refusal: { reason: 'minute', message: TOO_MANY } };
  }
  return accounts.admit(code, points, env.PUBLIC_ORIGIN);
}

// ---- 回應

const TOO_MANY = '使用太頻繁，請等一分鐘再試。';
const CROSS_ORIGIN = { 'Access-Control-Allow-Origin': '*' };

function tooMany(request: Request, env: Env): Response {
  count(env, 'rate_limited');
  const headers = { 'Retry-After': '60' };
  if (!wantsPage(request)) return mcpError(429, TOO_MANY, headers);
  return languageOf(request) === 'en'
    ? htmlPage(
        'Please wait',
        '<p class="lead">Too many requests. Please try again in a minute.</p>',
        429,
        new Headers(headers),
        'en',
      )
    : htmlPage('請等一下', `<p class="lead">${TOO_MANY}</p>`, 429, new Headers(headers));
}

function unavailable(pathname: string): Response {
  return pathname === '/mcp'
    ? mcpError(503, '伺服器發生內部錯誤，請稍後再試。', { 'Retry-After': '60' })
    : oauthError(503, 'temporarily_unavailable');
}

/** 以 MCP 用戶端看得懂的格式回報錯誤 */
function mcpError(
  status: number,
  message: string,
  headers: Record<string, string> = {},
  code = -32000,
): Response {
  const body = { jsonrpc: '2.0', error: { code, message }, id: null };
  return Response.json(body, { status, headers: { ...CROSS_ORIGIN, ...headers } });
}

/** 登入端點的錯誤格式 */
function oauthError(status: number, error: string, description?: string): Response {
  const headers = { ...CROSS_ORIGIN, 'Cache-Control': 'no-store', 'Retry-After': '60' };
  return Response.json({ error, error_description: description }, { status, headers });
}

function plain(status: number, message: string): Response {
  return new Response(`${message}\n`, { status, headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
}

function redirect(status: number, location: string): Response {
  return new Response(null, { status, headers: { Location: location } });
}

function wantsPage(request: Request): boolean {
  return request.headers.get('Accept')?.includes('text/html') ?? false;
}
