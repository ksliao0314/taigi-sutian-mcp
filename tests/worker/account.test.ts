/**
 * 帳號的用量、上限、停用，以及 /account 頁。這裡另外啟動一個雲端版，辭典只匯入來源與版本，
 * 用不必查詞條的 taigi_convert 來累計用量。
 */
import { afterAll, beforeAll, expect, test } from 'vitest';
import { createTestHarness } from 'wrangler';
import { DAILY_LIMIT, taiwanDay } from '../../src/account/accounts.ts';
import type { D1Database } from '../../src/store/d1.ts';
import type { SqlRow } from '../../src/store/sql-store.ts';
import { chooseAccount, startGoogle } from '../support/google.ts';
import {
  Browser,
  importSources,
  migrateAccounts,
  type Send,
  sender,
  signIn,
  Tool,
  workerConfig,
} from '../support/worker.ts';

const google = await startGoogle();
const server = createTestHarness({ workers: [workerConfig(google.url)] });
let send: Send;
let db: D1Database;

beforeAll(async () => {
  send = sender((await server.listen()).url.href);
  const env = await server.getWorker<{ ACCOUNTS: D1Database; DB: D1Database }>().getEnv();
  db = env.ACCOUNTS;
  await migrateAccounts(db);
  await importSources(env.DB);
});
afterAll(async () => {
  await server.close();
  google.close();
});

async function sql(text: string, ...params: (string | number)[]): Promise<SqlRow[]> {
  return (await db.batch([db.prepare(text).bind(...params)]))[0]?.results ?? [];
}

const request = (token: string, method: string, params: Record<string, unknown> = {}) =>
  send('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
  });

/** 呼叫一次工具，回傳是否被當成錯誤與文字內容 */
async function call(token: string, name = 'taigi_convert', args: object = { text: 'tâi-gí', to: 'poj' }) {
  const response = await request(token, 'tools/call', { name, arguments: args });
  expect(response.status).toBe(200);
  const text = await response.text();
  const json = text.startsWith('event:') ? (/^data: (.*)$/m.exec(text)?.[1] ?? '') : text;
  const { result } = JSON.parse(json) as {
    result: { isError?: boolean; content: { text: string }[] };
  };
  return { isError: result.isError === true, text: result.content[0]?.text ?? '' };
}

/** 登入一個新的人，回傳憑證與帳號代碼 */
async function newPerson(name: string) {
  const { access_token: token } = await signIn(send, name);
  return { token, code: token.split(':')[0] ?? '' };
}

const usageOf = async (code: string) =>
  (await sql('SELECT day, calls, points, refused FROM usage WHERE account = ?', code))[0];

/** 把一個帳號今天的用量改成指定的點數 */
const usePoints = (code: string, points: number) =>
  sql('UPDATE usage SET calls = 1, points = ? WHERE account = ? AND day = ?', points, code, taiwanDay());

/** 登入帳號頁 */
async function openAccount(name: string): Promise<{ browser: Browser; html: string }> {
  const browser = new Browser(send);
  const toGoogle = await browser.submit('/account', { action: 'sign-in' });
  const back = await browser.open(chooseAccount(toGoogle.headers.get('Location') ?? '', name));
  expect([back.status, back.headers.get('Location')]).toEqual([303, '/account']);
  return { browser, html: await (await browser.open('/account')).text() };
}

test('只有呼叫工具才算用量；文字每滿 6,000 字多算 1 點', async () => {
  const { token, code } = await newPerson('counting');
  await (await request(token, 'tools/list')).text();
  expect((await usageOf(code))?.calls).toBe(0);
  expect((await call(token)).isError).toBe(false);
  await call(token, 'taigi_check_text', { text: '一'.repeat(5_999) });
  await call(token, 'taigi_check_text', { text: '一'.repeat(12_000) });
  // 參數不對也算，否則可以無限次亂送
  expect((await call(token, 'taigi_lookup', {})).isError).toBe(true);
  expect(await usageOf(code)).toEqual({ day: taiwanDay(), calls: 4, points: 1 + 1 + 3 + 1, refused: 0 });
});

test('超過每日上限時用中文說明，其他人不受影響；調高之後恢復', async () => {
  const [heavy, other] = [await newPerson('heavy'), await newPerson('other')];
  await sql(
    'UPDATE usage SET calls = ?3, points = ?4 WHERE account = ?1 AND day = ?2',
    heavy.code,
    taiwanDay(),
    DAILY_LIMIT - 1,
    DAILY_LIMIT - 1,
  );
  expect((await call(heavy.token)).isError).toBe(false);
  const refused = await call(heavy.token);
  expect(refused.isError).toBe(true);
  expect(refused.text).toMatch(/^這個帳號今天的用量已經到上限（5,000 點），台灣時間午夜重新計算。/);
  expect(refused.text).toContain('http://localhost/account');
  expect((await usageOf(heavy.code))?.refused).toBe(1);
  // 擋下之後不再寫資料庫，灌再多次也不增加費用
  await call(heavy.token);
  expect((await usageOf(heavy.code))?.calls).toBe(DAILY_LIMIT + 1);
  expect((await call(other.token)).isError).toBe(false);

  const raised = await newPerson('raised');
  await usePoints(raised.code, DAILY_LIMIT);
  await sql('UPDATE account SET daily_limit = 9000 WHERE code = ?', raised.code);
  expect((await call(raised.token)).isError).toBe(false);
});

test('個別調低的上限與停用，下一次呼叫就生效', async () => {
  const { token, code } = await newPerson('limited');
  await sql('UPDATE account SET daily_limit = 2 WHERE code = ?', code);
  expect([await call(token), await call(token), await call(token)].map((r) => r.isError)).toEqual([
    false,
    false,
    true,
  ]);

  const stopped = await newPerson('stopped');
  expect((await call(stopped.token)).isError).toBe(false);
  await sql('UPDATE account SET disabled = 1 WHERE code = ?', stopped.code);
  expect((await call(stopped.token)).text).toMatch(/^這個帳號已經停用。/);
  await expect(signIn(send, 'stopped')).rejects.toThrow();
  const { html } = await openAccount('stopped');
  expect(html).toContain('這個帳號已經停用。');
  expect(html).toContain(stopped.code);
});

test('每分鐘的點數上限：擋下時不是連線錯誤，也不算進當天用量', async () => {
  const { token, code } = await newPerson('fast');
  const long = { text: '一'.repeat(300_000) };
  const replies: { isError: boolean; text: string }[] = [];
  // 一次 51 點。跨過整分鐘時會重新計，所以多送幾次
  for (let i = 0; i < 6; i++) replies.push(await call(token, 'taigi_check_text', long));
  const refused = replies.filter((reply) => reply.text === '使用太頻繁，請等一分鐘再試。');
  expect(refused.length).toBeGreaterThanOrEqual(2);
  expect(replies[0]?.text).not.toBe(refused[0]?.text);
  expect((await usageOf(code))?.calls).toBe(replies.length - refused.length);
});

test('不是呼叫工具的請求也有每分鐘的上限', async () => {
  const { token } = await newPerson('flood');
  const statuses: number[] = [];
  for (let i = 0; i < 28 && !statuses.includes(429); i++) {
    const batch = await Promise.all(Array.from({ length: 50 }, () => request(token, 'tools/list')));
    statuses.push(...batch.map((response) => response.status));
    await Promise.all(batch.map((response) => response.body?.cancel()));
  }
  expect(statuses.slice(0, 500)).not.toContain(429);
  expect(statuses).toContain(429);
});

test('每查一次就重新連線的工具，也能用滿每分鐘的點數', async () => {
  const { token, code } = await newPerson('reconnecting');
  // 重新連線一次要 initialize、initialized、GET、tools/list，加上呼叫本身共 5 個請求
  const connect = async () => {
    const replies = [
      await request(token, 'initialize', {
        protocolVersion: '2025-11-25',
        capabilities: {},
        clientInfo: { name: 'test', version: '1' },
      }),
      await request(token, 'ping'),
      await send('/mcp', { headers: { Accept: 'text/event-stream', Authorization: `Bearer ${token}` } }),
      await request(token, 'tools/list'),
    ];
    for (const reply of replies) {
      expect(reply.status).not.toBe(429);
      await reply.body?.cancel();
    }
    return call(token);
  };
  for (let done = 0; done < 120; done += 20) {
    const replies = await Promise.all(Array.from({ length: 20 }, connect));
    expect(replies.filter(({ isError }) => isError)).toEqual([]);
  }
  expect((await usageOf(code))?.calls).toBe(120);
});

test('帳號頁：看得到用量，沒有登入就看不到', async () => {
  const { token, code } = await newPerson('viewer');
  await call(token);
  const stranger = await (await new Browser(send).open('/account')).text();
  expect(stranger).toContain('用 Google 登入');
  expect(stranger).not.toContain(code);

  const { browser, html } = await openAccount('viewer');
  expect(html).toContain('今天用了 1 點，每天的上限是 5,000 點。');
  expect(html).toContain(code);
  // 次數、點數、超過上限、登入與換發憑證（登入一次、換到憑證一次）
  expect(html).toContain(`<tr><td>${taiwanDay().slice(5)}</td><td>1</td><td>1</td><td>0</td><td>2</td></tr>`);
  expect(html).toContain(`第一次登入是 ${taiwanDay()}，最近一次使用是 ${taiwanDay()}。`);
  const english = await browser.open('/account', { headers: { 'Accept-Language': 'en-US' } });
  expect(await english.text()).toContain('You have used 1 points today. The daily limit is 5,000 points.');

  await browser.submit('/account', { action: 'sign-out' });
  expect(await (await browser.open('/account')).text()).not.toContain(code);
});

test('只是打開帳號頁，不會建立帳號', async () => {
  const { html } = await openAccount('passer-by');
  expect(html).toContain('這個 Google 帳號沒有任何資料。');
  const before = await sql('SELECT count(*) AS n FROM account');
  await openAccount('passer-by');
  expect(await sql('SELECT count(*) AS n FROM account')).toEqual(before);
});

test('偽造或過期的 Cookie、別的網站送來的要求都不算數', async () => {
  const { token, code } = await newPerson('target');
  await call(token);
  const { browser } = await openAccount('target');
  const name = '__Host-taigi-account';
  const [, expires, signed = ''] = (browser.cookies.get(name) ?? '').split('.');
  const forged = [`${code}.${Number(expires) + 1}.${signed}`, `${code}.1.${signed}`, `${code}.${expires}.`];
  for (const value of forged) {
    const attacker = new Browser(send);
    attacker.cookies.set(name, value);
    expect(await (await attacker.open('/account')).text(), value).not.toContain(code);
  }
  for (const origin of ['https://evil.example', 'null']) {
    expect((await browser.submit('/account', { action: 'delete' }, origin)).status).toBe(403);
  }
  // 別人開始的登入，不能塞給這個瀏覽器完成
  const started = await new Browser(send).submit('/account', { action: 'sign-in' });
  const victim = new Browser(send);
  await victim.open(chooseAccount(started.headers.get('Location') ?? '', 'attacker'));
  expect(victim.cookies.size).toBe(0);
  expect((await call(token)).isError).toBe(false);
});

test('刪除資料：AI 工具立即登出，當天的次數隔天清除', async () => {
  const { token, code } = await newPerson('leaver');
  const other = await newPerson('leaver');
  await call(token);
  await sql('INSERT INTO usage (account, day, calls, points) VALUES (?, ?, 7, 7)', code, taiwanDay(-3));
  const { browser } = await openAccount('leaver');
  const deleted = await browser.submit('/account', { action: 'delete' });
  expect(await deleted.text()).toContain('資料已經刪除');
  expect(browser.cookies.size).toBe(0);
  expect((await request(token, 'tools/list')).status).toBe(401);
  expect((await request(other.token, 'tools/list')).status).toBe(401);
  expect(await sql('SELECT day FROM usage WHERE account = ?', code)).toEqual([{ day: taiwanDay() }]);

  // 把日期往前調一天，再執行每天的清除
  await sql('UPDATE account SET last_day = ? WHERE code = ?', taiwanDay(-1), code);
  await sql('UPDATE usage SET day = ? WHERE account = ?', taiwanDay(-1), code);
  await server.getWorker().scheduled({ cron: '30 17 * * *' });
  expect(await sql('SELECT * FROM account WHERE code = ?', code)).toEqual([]);
  expect(await sql('SELECT * FROM usage WHERE account = ?', code)).toEqual([]);
});

test('刪除資料的同時才連上的工具，之後不能再換發憑證', async () => {
  const tool = await Tool.register(send);
  const { access_token, refresh_token } = await signIn(send, 'late', tool);
  await sql('UPDATE account SET deleting = 1 WHERE code = ?', access_token.split(':')[0] ?? '');
  const renewed = await tool.token({ grant_type: 'refresh_token', refresh_token });
  expect([renewed.status, ((await renewed.json()) as { error: string }).error]).toEqual([
    400,
    'invalid_grant',
  ]);
});

test('刪除後同一天再登入，不能藉此繞過每日上限', async () => {
  const { code } = await newPerson('returner');
  await usePoints(code, DAILY_LIMIT);
  await (await openAccount('returner')).browser.submit('/account', { action: 'delete' });
  const { token } = await newPerson('returner');
  expect((await call(token)).text).toContain('今天的用量已經到上限');
});

test('帳號資料庫不能用時照常回答', async () => {
  const { token } = await newPerson('lucky');
  await sql('ALTER TABLE usage RENAME TO broken');
  expect((await call(token)).isError).toBe(false);
  await sql('ALTER TABLE broken RENAME TO usage');
});
