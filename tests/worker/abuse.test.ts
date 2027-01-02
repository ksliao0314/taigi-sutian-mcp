/**
 * 惡意使用：每一種灌量都要被擋下，而且其他人照常能用。
 * KV 的寫入不在 Cloudflare 的花費上限內，所以另外檢查沒登入的人寫不到 KV。
 */
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest';
import { createTestHarness } from 'wrangler';
import { BUSY_LIMITS, DAILY_LOGINS, PER_MINUTE, taiwanDay } from '../../src/account/accounts.ts';
import type { D1Database } from '../../src/store/d1.ts';
import type { SqlRow } from '../../src/store/sql-store.ts';
import { chooseAccount, startGoogle } from '../support/google.ts';
import {
  Browser,
  handleOf,
  importSources,
  migrateAccounts,
  ORIGIN,
  type Send,
  sender,
  signIn,
  type Tokens,
  Tool,
  workerConfig,
} from '../support/worker.ts';

interface Kv {
  get(key: string): Promise<string | null>;
  list(): Promise<{ keys: { name: string }[] }>;
}

const google = await startGoogle();
const server = createTestHarness({ workers: [workerConfig(google.url)] });
let send: Send;
let db: D1Database;
let kv: Kv;

beforeAll(async () => {
  send = sender((await server.listen()).url.href);
  const env = await server.getWorker<{ ACCOUNTS: D1Database; DB: D1Database; OAUTH_KV: Kv }>().getEnv();
  db = env.ACCOUNTS;
  kv = env.OAUTH_KV;
  await migrateAccounts(db);
  await importSources(env.DB);
});
beforeEach(() => sql('DELETE FROM login_rate'));
afterAll(async () => {
  await server.close();
  google.close();
});

async function sql(text: string, ...params: (string | number)[]): Promise<SqlRow[]> {
  return (await db.batch([db.prepare(text).bind(...params)]))[0]?.results ?? [];
}
const kvSize = async () => (await kv.list()).keys.length;

/** 固定來源位址的連線 */
const from =
  (address: string): Send =>
  (path, init) => {
    const headers = new Headers(init?.headers);
    headers.set('CF-Connecting-IP', address);
    return send(path, { ...init, headers });
  };

const mcp = (token: string, method = 'tools/list', params: object = {}, via = send) =>
  via('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });
const convert = async (token: string) =>
  (
    await mcp(token, 'tools/call', { name: 'taigi_convert', arguments: { text: 'tâi-gí', to: 'poj' } })
  ).text();

/** 同時送出很多次，回傳每一次的狀態碼 */
async function flood(times: number, attempt: () => Promise<Response>): Promise<number[]> {
  const statuses: number[] = [];
  for (let sent = 0; sent < times; sent += 25) {
    const batch = await Promise.all(Array.from({ length: Math.min(25, times - sent) }, attempt));
    statuses.push(...batch.map((response) => response.status));
    await Promise.all(batch.map((response) => response.body?.cancel()));
  }
  return statuses;
}
const times = (statuses: number[], status: number) => statuses.filter((s) => s === status).length;
/** 有這麼多個不同欄位的表單 */
const formOf = (fields: number) =>
  new URLSearchParams(Object.fromEntries(Array.from({ length: fields }, (_, i) => [`k${i}`, ''])));
const PAGE = { headers: { Accept: 'text/html' } };

test('沒有登入的人不論做什麼，都不會寫進 KV', async () => {
  const tool = await Tool.register(send);
  const browser = new Browser(send);
  const path = tool.loginPath();
  const handle = await handleOf(await browser.open(path));
  await browser.submit(path, { handle, decision: 'approve' });
  const other = new Browser(send);
  await other.submit(path, { handle: await handleOf(await other.open(path)), decision: 'deny' });
  await new Browser(send).submit('/account', { action: 'sign-in' });
  await tool.token({ grant_type: 'authorization_code', code: 'a:b:c', code_verifier: tool.verifier });
  await tool.token({ grant_type: 'refresh_token', refresh_token: 'a:b:c' });
  await mcp('a:b:c');
  expect(await kvSize()).toBe(0);

  await signIn(send, 'real-person');
  expect(await kvSize()).toBe(2);
});

test('同一個來源不能一直開登入頁或登記工具；別的來源照常登入', async () => {
  const tool = await Tool.register(send);
  const [attacker, stranger] = [from('203.0.113.1'), from('203.0.113.2')];
  // 跨過整分鐘時會重新計，所以最多會收下兩倍
  // 被擋的回應從這裡取：送完再試一次的話，剛好跨過整分鐘就會被放行
  let blocked: (string | null)[] = [];
  const opened = await flood(100, async () => {
    const response = await attacker(tool.loginPath(), PAGE);
    if (response.status !== 429) return response;
    blocked = [response.headers.get('Retry-After'), await response.text()];
    return new Response(null, { status: 429 });
  });
  expect(times(opened, 200)).toBeGreaterThanOrEqual(30);
  expect(times(opened, 200)).toBeLessThanOrEqual(60);
  expect(blocked).toEqual(['60', expect.stringContaining('使用太頻繁，請等一分鐘再試。')]);

  const registered = await flood(100, () => attacker('/oauth/register', { method: 'POST', body: '{}' }));
  expect(times(registered, 429)).toBeGreaterThanOrEqual(40);
  const returned = await flood(100, () => attacker('/auth/google/callback?state=account.x&code=y', PAGE));
  expect(times(returned, 429)).toBeGreaterThanOrEqual(40);

  expect((await signIn(stranger, 'neighbour')).access_token).toBeTruthy();
});

test('換 IPv6 位址，或在同一個客戶的範圍（/48）裡換一段，都不能重新計數', async () => {
  const tool = await Tool.register(send);
  let host = 1;
  const opened = await flood(100, () => {
    const n = (host++).toString(16);
    return from(`2001:db8:1:${n}::${n}`)(tool.loginPath(), PAGE);
  });
  expect(times(opened, 429)).toBeGreaterThanOrEqual(40);
  expect((await from('2001:db8:2:1::1')(tool.loginPath(), PAGE)).status).toBe(200);
});

test('登記工具時不能塞大量資料；沒有人用它登入的，一天後清除', async () => {
  const huge = await send('/oauth/register', {
    method: 'POST',
    body: JSON.stringify({
      redirect_uris: ['https://client.example/callback'],
      contacts: ['x'.repeat(5_000)],
    }),
  });
  expect(huge.status).toBe(400);

  const days = async (tool: Tool) => {
    const [row] = await sql('SELECT expires FROM login_state WHERE key = ?', `client:${tool.clientId}`);
    return Math.round((Number(row?.expires) - Date.now() / 1000) / 86_400);
  };
  const [unused, used] = [await Tool.register(send), await Tool.register(send)];
  expect(await days(unused)).toBe(1);
  await signIn(send, 'client-user', used);
  expect(await days(used)).toBe(90);

  await sql('UPDATE login_state SET expires = 1 WHERE key = ?', `client:${unused.clientId}`);
  expect((await send(unused.loginPath(), PAGE)).status).toBe(400);
  await server.getWorker().scheduled({ cron: '10 * * * *' });
  expect(await days(unused)).toBeNaN();
  expect(await days(used)).toBe(90);
});

test('登記時填的聯絡人（多半是電子郵件）不保存', async () => {
  const response = await send('/oauth/register', {
    method: 'POST',
    body: JSON.stringify({
      client_name: '有聯絡人的工具',
      redirect_uris: ['https://client.example/callback'],
      contacts: ['someone@example.com'],
      token_endpoint_auth_method: 'none',
    }),
  });
  const { client_id } = (await response.json()) as { client_id: string };
  const [row] = await sql('SELECT value FROM login_state WHERE key = ?', `client:${client_id}`);
  expect(String(row?.value)).toContain('有聯絡人的工具');
  expect(String(row?.value)).not.toContain('example.com"]');
  expect(String(row?.value)).not.toContain('someone');
});

test('登入相關的網址不收大表單、很多欄位與過長的網址，而且很快就拒絕', async () => {
  const fields = formOf(40_000);
  const began = performance.now();
  for (const path of ['/oauth/token', '/authorize', '/account', '/oauth/register', '/']) {
    const response = await send(path, { method: 'POST', body: fields });
    expect(response.status, path).toBe(413);
    await response.body?.cancel();
  }
  const few = formOf(60);
  expect((await send('/oauth/token', { method: 'POST', body: few })).status).toBe(413);
  // 標頭的大小寫不同也一樣
  const shouted = { 'Content-Type': 'APPLICATION/X-WWW-FORM-URLENCODED' };
  const loud = { method: 'POST', body: few.toString(), headers: shouted };
  expect((await send('/oauth/token', loud)).status).toBe(413);
  expect(performance.now() - began).toBeLessThan(3_000);

  const tool = await Tool.register(send);
  expect((await send(tool.loginPath({ state: 'x'.repeat(2_000) }), PAGE)).status).toBe(200);
  expect((await send(tool.loginPath({ state: 'x'.repeat(9_000) }), PAGE)).status).toBe(414);
});

test('不是表單的內容回 400，不當成伺服器錯誤', async () => {
  const wrong = { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } };
  expect((await send('/authorize', wrong)).status).toBe(400);
  const own = { ...wrong, headers: { ...wrong.headers, Origin: ORIGIN } };
  expect((await send('/account', own)).status).toBe(400);
});

test('同一個同意頁同時送出很多次，只有一次有效', async () => {
  const tool = await Tool.register(send);
  const browser = new Browser(send);
  const path = tool.loginPath();
  const handle = await handleOf(await browser.open(path));
  const rows = async () => Number((await sql('SELECT count(*) AS n FROM login_state'))[0]?.n);
  const before = await rows();
  const answers = await Promise.all(
    Array.from({ length: 20 }, () => browser.submit(path, { handle, decision: 'approve' })),
  );
  const statuses = answers.map((answer) => answer.status);
  expect(times(statuses, 302)).toBe(1);
  expect(times(statuses, 400)).toBe(19);
  // 用掉一筆，換成等 Google 回來的那一筆
  expect(await rows()).toBe(before);
});

test('一直送出同意頁也有次數上限', async () => {
  const attacker = from('203.0.113.3');
  const body = new URLSearchParams({ handle: 'x', decision: 'approve' });
  const statuses = await flood(100, () => attacker('/authorize', { method: 'POST', body }));
  expect(times(statuses, 429)).toBeGreaterThanOrEqual(40);
});

test('不認識的工具用簽章換發憑證有次數上限；登入過的人與登入不受影響', async () => {
  const tool = await Tool.register(send);
  const { refresh_token } = await signIn(send, 'regular', tool);
  const body = new URLSearchParams({
    client_id: tool.clientId,
    grant_type: 'refresh_token',
    refresh_token: 'a:b:c',
    client_assertion: 'a.b.c',
    client_assertion_type: 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer',
  });
  const attacker = from('203.0.113.4');
  const statuses = await flood(100, () => attacker('/oauth/token', { method: 'POST', body }));
  expect(times(statuses, 429)).toBeGreaterThanOrEqual(40);

  // 換很多來源：整個服務也有上限，額滿後不再寫資料庫
  let host = 1;
  const many = await flood(PER_MINUTE.token * 3, () =>
    from(`198.51.100.${host++}`)('/oauth/token', { method: 'POST', body }),
  );
  expect(times(many, 429)).toBeGreaterThanOrEqual(PER_MINUTE.token);
  expect((await tool.token({ grant_type: 'refresh_token', refresh_token })).status).toBe(200);
  expect((await signIn(send, 'newcomer')).access_token).toBeTruthy();
});

test('一個請求裡放很多則訊息，有幾則算幾次', async () => {
  const { access_token } = await signIn(send, 'batcher');
  const batch = (count: number) =>
    send('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${access_token}`,
      },
      body: JSON.stringify(
        Array.from({ length: count }, (_, id) => ({ jsonrpc: '2.0', id, method: 'ping' })),
      ),
    });
  const small = await batch(3);
  expect(small.status).toBe(200);
  expect((await small.text()).match(/"result"/g)).toHaveLength(3);
  // 每分鐘 600 次；測試可能跨過整分鐘，所以最多收下兩倍
  const statuses = await flood(25, () => batch(100));
  expect(times(statuses, 200)).toBeLessThanOrEqual(12);
  expect(times(statuses, 429)).toBeGreaterThanOrEqual(13);
});

test('送來的不是 JSON 或不是 MCP 的訊息：回 400，不當成伺服器錯誤', async () => {
  const { access_token } = await signIn(send, 'odd');
  for (const body of ['{bad', '', 'null', '5', '[]', '[1]', '{}']) {
    const response = await send('/mcp', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Accept: 'application/json, text/event-stream',
        Authorization: `Bearer ${access_token}`,
      },
      body,
    });
    expect(response.status, body).toBe(400);
    expect(((await response.json()) as { error: { code: number } }).error.code, body).toBeLessThan(0);
  }
});

test('一個帳號不能無限次換發憑證；已經拿到的憑證照常可用', async () => {
  const own = from('203.0.113.62');
  const tool = await Tool.register(own);
  const { access_token, refresh_token } = await signIn(own, 'renewer', tool);
  const code = access_token.split(':')[0] ?? '';
  const renew = (token: string) => tool.token({ grant_type: 'refresh_token', refresh_token: token });
  const setLogins = (n: number) =>
    sql('UPDATE usage SET logins = ? WHERE account = ? AND day = ?', n, code, taiwanDay());

  await setLogins(DAILY_LOGINS - 1);
  const last = (await (await renew(refresh_token)).json()) as Tokens;
  const saved = async () => {
    const names = (await kv.list()).keys.map(({ name }) => name);
    return Promise.all(names.map(async (name) => [name, await kv.get(name)]));
  };
  const before = await saved();
  for (let i = 0; i < 3; i++) {
    const refused = await renew(last.refresh_token);
    expect([refused.status, refused.headers.get('Retry-After')]).toEqual([429, '3600']);
  }
  // 保存的憑證完全沒變，所以隔天不必重新登入就能再換；也沒有每次都寫資料庫
  expect(await saved()).toEqual(before);
  const counted = await sql('SELECT logins FROM usage WHERE account = ?', code);
  expect(counted).toEqual([{ logins: DAILY_LOGINS + 1 }]);
  expect((await mcp(last.access_token)).status).toBe(200);
  await expect(signIn(send, 'renewer')).rejects.toThrow();
});

test('登入太多次時，頁面說明原因', async () => {
  const { access_token } = await signIn(send, 'looper');
  await sql('UPDATE usage SET logins = ? WHERE account = ?', DAILY_LOGINS, access_token.split(':')[0] ?? '');
  const tool = await Tool.register(send);
  const browser = new Browser(send);
  const path = tool.loginPath();
  const toGoogle = await browser.submit(path, {
    handle: await handleOf(await browser.open(path)),
    decision: 'approve',
  });
  const back = await browser.open(chooseAccount(toGoogle.headers.get('Location') ?? '', 'looper'));
  expect(back.status).toBe(429);
  expect(await back.text()).toContain('這個 Google 帳號今天登入太多次了，請明天再試。');
});

test('一直送無效的憑證會被擋；同一個來源裡正常的人照常可用', async () => {
  const shared = from('203.0.113.50');
  const { access_token } = await signIn(send, 'honest');
  expect((await mcp(access_token, 'tools/list', {}, shared)).status).toBe(200);
  const forged = () => [16, 12, 24].map((bytes) => randomBytes(bytes).toString('base64url')).join(':');
  const statuses = await flood(800, () => mcp(forged(), 'tools/list', {}, shared));
  expect(statuses.slice(0, 250)).not.toContain(429);
  expect(statuses).toContain(429);
  expect((await mcp(access_token, 'tools/list', {}, shared)).status).toBe(200);
  expect((await mcp(access_token, 'tools/list', {}, from('203.0.113.51'))).status).toBe(200);
});

test('一直拿亂編的憑證來換發或註銷會被擋；同一個來源裡查詢照常，別的來源照常換發', async () => {
  const own = from('203.0.113.62');
  const tool = await Tool.register(own);
  const { access_token, refresh_token } = await signIn(own, 'steady-tool', tool);
  for (const [address, fields] of [
    ['203.0.113.60', { grant_type: 'refresh_token', refresh_token: 'a:b:c' }],
    ['203.0.113.61', { token: 'a:b:c' }],
  ] as const) {
    const attacker = from(address);
    const body = new URLSearchParams({ client_id: tool.clientId, ...fields });
    const statuses = await flood(250, () => attacker('/oauth/token', { method: 'POST', body }));
    expect(statuses.slice(0, 50)).not.toContain(429);
    expect(times(statuses, 429)).toBeGreaterThanOrEqual(50);
    expect((await mcp(access_token, 'tools/list', {}, attacker)).status).toBe(200);
  }
  expect((await tool.token({ grant_type: 'refresh_token', refresh_token })).status).toBe(200);
});

test('整個服務用量特別大時，每個帳號的上限調低，一般人仍然能用', async () => {
  const person = async (name: string, points: number) => {
    const { access_token: token } = await signIn(send, name);
    const code = token.split(':')[0] ?? '';
    await sql('UPDATE usage SET calls = 1, points = ? WHERE account = ?', points, code);
    return { token, code };
  };
  const total = (points: number) =>
    sql(
      `INSERT INTO usage (account, day, points) VALUES ('', ?, ?)
       ON CONFLICT DO UPDATE SET points = excluded.points`,
      taiwanDay(),
      points,
    );
  const [crowded, critical] = [BUSY_LIMITS[1], BUSY_LIMITS[0]];
  const [light, middle, heavy, trusted] = [
    await person('light', 20),
    await person('middle', 200),
    await person('heavy-user', 600),
    await person('trusted', 600),
  ];
  await sql('UPDATE account SET daily_limit = 9000 WHERE code = ?', trusted.code);
  await total(Number(crowded?.total));
  for (const { token } of [light, middle, trusted]) expect(await convert(token)).toContain('tâi-gí');
  const refused = await convert(heavy.token);
  expect(refused).toContain('今天整個服務的用量特別大，每個帳號的上限暫時降為 500 點');
  // 被擋下的不算進整個服務的合計
  expect(await sql("SELECT points FROM usage WHERE account = ''")).toEqual([
    { points: Number(crowded?.total) + 3 },
  ]);

  await total(Number(critical?.total));
  expect(await convert(middle.token)).toContain('暫時降為 100 點');
  for (const { token } of [light, trusted]) expect(await convert(token)).toContain('tâi-gí');
  await sql("DELETE FROM usage WHERE account = ''");
});

test('登入資料庫不能用時：已經登入的人照常查詢，換發憑證回 503 而不是要求重新登入', async () => {
  const tool = await Tool.register(send);
  const { access_token, refresh_token } = await signIn(send, 'patient', tool);
  await sql('ALTER TABLE login_state RENAME TO broken');
  expect(await convert(access_token)).toContain('tâi-gí');
  const renewed = await tool.token({ grant_type: 'refresh_token', refresh_token });
  expect([renewed.status, await renewed.json()]).toEqual([503, { error: 'temporarily_unavailable' }]);
  expect(renewed.headers.get('Access-Control-Allow-Origin')).toBe('*');
  expect((await send(tool.loginPath(), PAGE)).status).toBe(500);
  await sql('ALTER TABLE broken RENAME TO login_state');
  expect((await tool.token({ grant_type: 'refresh_token', refresh_token })).status).toBe(200);
});

// 放在最後：額滿之後，同一分鐘內不會再有人能登入
test('很多來源一起灌登入：整個服務有上限，已經登入的人不受影響', async () => {
  const tool = await Tool.register(send);
  const { access_token, refresh_token } = await signIn(send, 'already-in', tool);
  const forged = () => {
    const browser = new Browser(send);
    browser.cookies.set('__Host-taigi-login', 'account.x.y');
    return browser.open('/auth/google/callback?state=account.x&code=y');
  };
  expect(await (await forged()).text()).toContain('Google 沒有確認你的身分');
  const minute = Math.floor(Date.now() / 60_000);
  const fill = 'INSERT INTO login_rate VALUES (?, ?) ON CONFLICT DO UPDATE SET count = excluded.count';
  // 測試可能跨過整分鐘，兩分鐘都填滿
  for (const m of [minute, minute + 1]) await sql(fill, m, PER_MINUTE.login);
  const before = await sql('SELECT count(*) AS n FROM login_state');

  const refused = await send(tool.loginPath(), PAGE);
  expect(refused.status).toBe(429);
  expect(await refused.text()).toContain('現在登入的人太多，請等一分鐘再試。');
  expect(await sql('SELECT count(*) AS n FROM login_state')).toEqual(before);
  // 帳號頁的登入也算在內：那個 Cookie 誰都能自己做，不算的話可以讓本服務一直連到 Google
  expect(await (await forged()).text()).toContain('現在登入的人太多');

  // 登記工具另外計算
  expect((await Tool.register(send)).clientId).toBeTruthy();
  const registered = await sql('SELECT count(*) AS n FROM login_state');
  for (const m of [minute, minute + 1]) await sql(fill, m + 1e9, PER_MINUTE.register);
  const register = await send('/oauth/register', {
    method: 'POST',
    body: JSON.stringify({ redirect_uris: ['https://client.example/callback'] }),
  });
  expect([register.status, ((await register.json()) as { error: string }).error]).toEqual([
    429,
    'temporarily_unavailable',
  ]);
  expect(await sql('SELECT count(*) AS n FROM login_state')).toEqual(registered);

  expect((await mcp(access_token)).status).toBe(200);
  expect((await tool.token({ grant_type: 'refresh_token', refresh_token })).status).toBe(200);
});
