/** 登入：AI 工具要求連線、同意、Google、換到憑證，以及各種不該放行的情況。Google 是假的，其餘都是真的流程。 */
import { createHash } from 'node:crypto';
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestHarness } from 'wrangler';
import type { D1Database } from '../../src/store/d1.ts';
import { chooseAccount, GOOGLE_CLIENT_ID, startGoogle } from '../support/google.ts';
import {
  Browser,
  handleOf,
  migrateAccounts,
  ORIGIN,
  REDIRECT,
  type Send,
  sender,
  signIn,
  type Tokens,
  Tool,
  workerConfig,
} from '../support/worker.ts';

interface Kv {
  list(): Promise<{ keys: { name: string }[] }>;
  get(name: string): Promise<string | null>;
}

const google = await startGoogle();
const server = createTestHarness({ workers: [workerConfig(google.url)] });
let base: string;
let send: Send;
let db: D1Database;
let kv: Kv;
let tool: Tool;

beforeAll(async () => {
  base = (await server.listen()).url.href;
  send = sender(base);
  const env = await server.getWorker<{ ACCOUNTS: D1Database; OAUTH_KV: Kv }>().getEnv();
  db = env.ACCOUNTS;
  kv = env.OAUTH_KV;
  await migrateAccounts(db);
  tool = await Tool.register(send);
});
afterAll(async () => {
  await server.close();
  google.close();
});

const listTools = (token?: string) =>
  send('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(token && { Authorization: `Bearer ${token}` }),
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
const accounts = async () => (await db.batch([db.prepare('SELECT * FROM account')]))[0]?.results ?? [];
const errorOf = (response: Response) => new URL(response.headers.get('Location') ?? '').searchParams;

/** 打開同意頁並按下按鈕 */
async function decide(browser: Browser, decision: string, client = tool, path = client.loginPath()) {
  const handle = await handleOf(await browser.open(path));
  return browser.submit(path, { handle, decision });
}

test('沒有憑證時回 401，並指出去哪裡登入', async () => {
  const response = await listTools();
  expect(response.status).toBe(401);
  const metadata = /resource_metadata="([^"]+)"/.exec(response.headers.get('WWW-Authenticate') ?? '')?.[1];
  expect(metadata).toBe(`${ORIGIN}/.well-known/oauth-protected-resource/mcp`);
  expect((await listTools('a:b:c')).status).toBe(401);

  const resource = await (await send(new URL(metadata ?? '').pathname)).json();
  expect(resource).toMatchObject({ resource: `${ORIGIN}/mcp`, authorization_servers: [ORIGIN] });
  // Claude 與 ChatGPT 看這些欄位決定怎麼登入
  expect(await (await send('/.well-known/oauth-authorization-server')).json()).toMatchObject({
    issuer: ORIGIN,
    authorization_endpoint: `${ORIGIN}/authorize`,
    token_endpoint: `${ORIGIN}/oauth/token`,
    registration_endpoint: `${ORIGIN}/oauth/register`,
    code_challenge_methods_supported: ['S256'],
    client_id_metadata_document_supported: true,
    authorization_response_iss_parameter_supported: true,
    token_endpoint_auth_methods_supported: expect.arrayContaining(['none']),
    grant_types_supported: expect.arrayContaining(['authorization_code', 'refresh_token']),
  });
});

test('同意、在 Google 選帳號、回到 AI 工具，換到的憑證可以用', async () => {
  const browser = new Browser(send);
  const path = tool.loginPath();
  const consent = await browser.open(path);
  expect(consent.status).toBe(200);
  expect(consent.headers.get('Content-Security-Policy')).toContain("frame-ancestors 'none'");
  const html = await consent.clone().text();
  expect(html).toContain('測試工具');
  expect(html).toContain('client.example');
  expect(html).toContain('沒有經過查證');
  expect(html).not.toContain('你電腦上的程式');

  const toGoogle = await browser.submit(path, { handle: await handleOf(consent), decision: 'approve' });
  const location = toGoogle.headers.get('Location') ?? '';
  expect(location).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
  expect(Object.fromEntries(new URL(location).searchParams)).toMatchObject({
    client_id: GOOGLE_CLIENT_ID,
    redirect_uri: `${ORIGIN}/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email',
    code_challenge_method: 'S256',
  });

  const back = await browser.open(chooseAccount(location, 'person-1'));
  expect(back.status).toBe(302);
  const callback = back.headers.get('Location') ?? '';
  expect(callback.startsWith(`${REDIRECT}?`)).toBe(true);
  expect(Object.fromEntries(errorOf(back))).toMatchObject({ state: 'client-state', iss: ORIGIN });
  expect(browser.cookies.size).toBe(0);

  const tokens = (await (await tool.exchange(callback)).json()) as Tokens;
  expect(tokens.expires_in).toBe(3600);
  expect((await listTools(tokens.access_token)).status).toBe(200);

  // 憑證過期後，AI 工具用更新憑證換新的，不必再登入
  const refresh = { grant_type: 'refresh_token', refresh_token: tokens.refresh_token };
  const renewed = (await (await tool.token(refresh)).json()) as Tokens;
  expect(renewed.access_token).not.toBe(tokens.access_token);
  expect((await listTools(renewed.access_token)).status).toBe(200);
});

test('授權代碼只能用一次，別的工具也不能拿來用', async () => {
  const browser = new Browser(send);
  const toGoogle = await decide(browser, 'approve');
  const back = await browser.open(chooseAccount(toGoogle.headers.get('Location') ?? '', 'person-1'));
  const callback = back.headers.get('Location') ?? '';
  const stranger = await Tool.register(send, '別的工具');
  expect((await stranger.exchange(callback)).status).toBe(400);
  expect((await tool.exchange(callback)).status).toBe(200);
  expect((await tool.exchange(callback)).status).toBe(400);
});

test('在電腦和手機各登入一次，兩邊都能用；同一個人是同一個帳號', async () => {
  const before = (await accounts()).length;
  const [first, second] = [await signIn(send, 'person-2'), await signIn(send, 'person-2')];
  expect((await listTools(first.access_token)).status).toBe(200);
  expect((await listTools(second.access_token)).status).toBe(200);
  expect(await accounts()).toHaveLength(before + 1);
});

test('AI 工具的名稱是對方提供的，放進頁面前要跳脫', async () => {
  const evil = await Tool.register(send, '<img src=x onerror=alert(1)>"');
  const html = await (await new Browser(send).open(evil.loginPath())).text();
  expect(html).not.toContain('<img');
  expect(html).toContain('&#60;img');
});

test('登入結果會交給電腦上的程式時，同意頁要提醒', async () => {
  const redirect = 'http://127.0.0.1:3118/callback';
  const local = await Tool.register(send, 'Claude Code', redirect);
  // 本機程式每次用的埠號不同
  const path = local.loginPath({ redirect_uri: 'http://127.0.0.1:49152/callback' });
  const response = await new Browser(send).open(path);
  expect(response.status).toBe(200);
  expect(await response.text()).toContain('登入結果會交給你電腦上的程式。');
});

test('按取消，或在 Google 取消，都會告訴 AI 工具沒有登入', async () => {
  const declined = await decide(new Browser(send), 'deny');
  expect(Object.fromEntries(errorOf(declined))).toMatchObject({
    error: 'access_denied',
    state: 'client-state',
  });
  const browser = new Browser(send);
  const state = errorOf(await decide(browser, 'approve')).get('state');
  const back = await browser.open(`/auth/google/callback?error=access_denied&state=${state}`);
  expect(back.headers.get('Location')).toContain(`${REDIRECT}?`);
  expect(errorOf(back).get('error')).toBe('access_denied');
});

test('Google 暫時不能用時，不說成使用者拒絕', async () => {
  const browser = new Browser(send);
  const state = errorOf(await decide(browser, 'approve')).get('state');
  const back = await browser.open(`/auth/google/callback?error=server_error&state=${state}`);
  expect(errorOf(back).get('error')).toBe('temporarily_unavailable');
});

test('送出表單卻沒有按鈕的值：不當成取消，同一頁再按一次仍然有效', async () => {
  const browser = new Browser(send);
  const path = tool.loginPath();
  const handle = await handleOf(await browser.open(path));
  const unclear = await browser.submit(path, { handle });
  expect([unclear.status, await unclear.text()]).toEqual([
    400,
    expect.stringContaining('沒有收到你按的是哪一個按鈕'),
  ]);
  expect((await browser.submit(path, { handle, decision: 'approve' })).status).toBe(302);
});

test('瀏覽器沒有列出中文時，同意頁與 Google 都用英文', async () => {
  const browser = new Browser(send);
  const path = tool.loginPath();
  const open = (languages: string) => browser.open(path, { headers: { 'Accept-Language': languages } });
  expect(await (await open('en-US,en;q=0.9,zh-TW;q=0.8')).text()).toContain('用 Google 登入');
  expect(await (await open('ja')).text()).toContain('Sign in with Google');
  const english = await open('en-US,en;q=0.9');
  const html = await english.clone().text();
  expect(html).toContain('<html lang="en">');
  expect(html).toContain('Let “測試工具” use Taigi Dictionary?');
  expect(html).toContain('href="/privacy-en"');
  const toGoogle = await browser.open(path, {
    method: 'POST',
    body: new URLSearchParams({ handle: await handleOf(english), decision: 'approve' }),
    headers: { 'Accept-Language': 'en-US,en;q=0.9', Origin: ORIGIN },
  });
  expect(errorOf(toGoogle).get('hl')).toBe('en');
});

test('頁面只放行擋下連按兩次的那一段指令碼', async () => {
  const response = await new Browser(send).open(tool.loginPath());
  const [, script = ''] = /<script>(.*?)<\/script>/s.exec(await response.clone().text()) ?? [];
  const hash = createHash('sha256').update(script).digest('base64');
  expect(script).toContain('preventDefault');
  expect(response.headers.get('Content-Security-Policy')).toContain(`script-src 'sha256-${hash}';`);
});

test('每一種回應都要求加密連線，也不讓瀏覽器猜檔案類型', async () => {
  for (const path of ['/healthz', '/nothing-here', '/authorize', '/account', '/', '/mcp', '/oauth/token']) {
    const response = await send(path, path === '/mcp' ? { method: 'POST' } : undefined);
    expect(response.headers.get('X-Content-Type-Options'), path).toBe('nosniff');
    expect(response.headers.get('Strict-Transport-Security'), path).toBe('max-age=31536000');
  }
});

test('同意頁與登入結果只能在同一個瀏覽器用一次', async () => {
  const [victim, attacker] = [new Browser(send), new Browser(send)];
  const path = tool.loginPath();
  const handle = await handleOf(await attacker.open(path));
  expect((await victim.submit(path, { handle, decision: 'approve' })).status).toBe(400);

  const toGoogle = await attacker.submit(path, { handle, decision: 'approve' });
  expect((await attacker.submit(path, { handle, decision: 'approve' })).status).toBe(400);
  const callback = chooseAccount(toGoogle.headers.get('Location') ?? '', 'person-3');
  const before = (await accounts()).length;
  const refused = await victim.open(callback);
  expect(refused.status).toBe(400);
  expect(await refused.text()).toContain('請回到你的 AI 工具，重新連線一次。');
  expect((await attacker.open(callback)).status).toBe(302);
  expect((await attacker.open(callback)).status).toBe(400);
  expect(await accounts()).toHaveLength(before + 1);
});

test('Google 的身分憑證不對就不放行，也不建立帳號', async () => {
  const before = (await accounts()).length;
  for (const claims of [{ aud: '別的服務' }, { iss: 'https://evil.example' }, { exp: 1 }, { sub: '' }]) {
    const browser = new Browser(send);
    const toGoogle = await decide(browser, 'approve');
    const location = toGoogle.headers.get('Location') ?? '';
    const response = await browser.open(chooseAccount(location, 'person-4', claims));
    expect(response.status, JSON.stringify(claims)).toBe(502);
    expect(await response.text()).toContain('Google 沒有確認你的身分。');
  }
  expect(await accounts()).toHaveLength(before);
});

test('連線要求不完整或回到沒登記過的網址，不會轉址過去', async () => {
  const browser = new Browser(send);
  for (const changes of [{ redirect_uri: 'https://evil.example/' }, { client_id: 'nobody' }]) {
    const response = await browser.open(tool.loginPath(changes as Record<string, string>));
    expect(response.status, JSON.stringify(changes)).toBe(400);
    expect(await response.text()).toContain('登入沒有完成');
  }
});

test('網址沒問題、其他欄位不對時：電腦上的程式會收到錯誤；不認識的網站只在頁面上說明，不自動轉過去', async () => {
  const browser = new Browser(send);
  const local = 'http://127.0.0.1:4567/callback';
  const program = await Tool.register(send, '電腦上的程式', local);
  for (const changes of [{ code_challenge_method: 'plain' }, { resource: 'https://evil.example/mcp' }]) {
    const label = JSON.stringify(changes);
    const answer = await browser.open(
      program.loginPath({ ...changes, redirect_uri: local } as Record<string, string>),
    );
    expect(answer.headers.get('Location'), label).toContain(`${local}?`);
    expect(errorOf(answer).get('error')).toMatch(/^invalid_(request|target)$/);

    const stopped = await browser.open(tool.loginPath(changes as Record<string, string>));
    expect([stopped.status, stopped.headers.get('Location')], label).toEqual([400, null]);
    expect(await stopped.text()).toMatch(/AI 工具送來的連線要求有問題（invalid_(request|target)）。/);
  }
});

test('保存的資料裡沒有電子郵件，也沒有 Google 帳號編號', async () => {
  const tokens = await signIn(send, 'secret-person');
  const saved = [JSON.stringify(await accounts()), tokens.access_token];
  for (const { name } of (await kv.list()).keys) saved.push(name, (await kv.get(name)) ?? '');
  expect(saved.length).toBeGreaterThan(5);
  expect(saved.join('\n')).not.toMatch(/secret-person|example\.com/);
  for (const { code } of await accounts()) expect(code).toMatch(/^[\w-]{22}$/);
});

test('舊網址轉到正式網址，路徑不變，也不會被帶去別的網站', async () => {
  const old = sender(base, 'https://taigi.td-news.com');
  for (const path of ['/', '/mcp', '/privacy?from=old', '//evil.example/x']) {
    const response = await old(path);
    expect(response.status).toBe(308);
    expect(response.headers.get('Location')).toBe(`${ORIGIN}${path}`);
  }
});
