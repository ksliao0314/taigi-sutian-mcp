/** 帳號與時間有關的規則：台灣時間換日、保存期限、擋下後多久重新檢查、資料庫沒有回應。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { account } from '../../src/account/account-page.ts';
import { Accounts, DAILY_LIMIT, DAILY_LOGINS, PER_MINUTE, taiwanDay } from '../../src/account/accounts.ts';
import { keyedHash } from '../../src/account/google.ts';
import type { Env } from '../../src/env.ts';
import type { D1Database } from '../../src/store/d1.ts';
import { d1 } from '../support/d1.ts';

// 登入程式庫只能在 Workers 裡載入；這裡只用到帳號頁
vi.mock('@cloudflare/workers-oauth-provider', () => ({}));

let sqlite: DatabaseSync;
let accounts: Accounts;

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2027-01-01T15:59:00Z') });
  sqlite = new DatabaseSync(':memory:');
  sqlite.exec(readFileSync('migrations/0001_accounts.sql', 'utf8'));
  accounts = new Accounts(d1(sqlite));
});
afterEach(() => vi.useRealTimers());

async function use(code: string, points = 1): Promise<string> {
  const admission = accounts.admit(code, points, 'https://example.com');
  const refusal = 'refusal' in admission ? admission.refusal : await admission.confirmed;
  return refusal?.reason ?? 'ok';
}
const codes = () =>
  sqlite
    .prepare('SELECT code FROM account ORDER BY code')
    .all()
    .map((row) => row.code);

test('以台灣時間午夜換日，換日後重新計算', async () => {
  await accounts.signIn('a');
  expect(taiwanDay()).toBe('2027-01-01');
  expect(await use('a', DAILY_LIMIT)).toBe('ok');
  expect(await use('a')).toBe('day');
  vi.advanceTimersByTime(60_000);
  expect(taiwanDay()).toBe('2027-01-02');
  expect(taiwanDay(-1)).toBe('2027-01-01');
  expect(await use('a')).toBe('ok');
});

test('調高上限或解除停用，最慢一分鐘生效', async () => {
  await accounts.signIn('a');
  sqlite.exec('UPDATE account SET disabled = 1');
  expect(await use('a')).toBe('disabled');
  sqlite.exec('UPDATE account SET disabled = 0');
  expect(await use('a')).toBe('disabled');
  vi.advanceTimersByTime(60_000);
  expect(await use('a')).toBe('ok');
});

test('用量保存 90 天，帳號連續 12 個月沒使用就刪除', async () => {
  for (const code of ['active', 'idle']) await accounts.signIn(code);
  await use('active');
  vi.advanceTimersByTime(90 * 86_400_000);
  await accounts.purge();
  expect((await accounts.get('active'))?.usage).toHaveLength(1);
  vi.advanceTimersByTime(86_400_000);
  await accounts.purge();
  expect((await accounts.get('active'))?.usage).toEqual([]);
  await use('active');
  vi.advanceTimersByTime(275 * 86_400_000);
  await accounts.purge();
  expect(codes()).toEqual(['active']);
});

test('刪除資料時，被停用或調低上限的帳號保留註記；調高的不保留', async () => {
  for (const code of ['disabled', 'lowered', 'normal', 'raised']) {
    await accounts.signIn(code);
    await use(code);
  }
  sqlite.exec(`UPDATE account SET disabled = 1 WHERE code = 'disabled'`);
  sqlite.exec(`UPDATE account SET daily_limit = 10 WHERE code = 'lowered'`);
  sqlite.exec(`UPDATE account SET daily_limit = 9000 WHERE code = 'raised'`);
  for (const code of codes()) await accounts.delete(String(code));
  await accounts.purge();
  expect(codes()).toHaveLength(4);
  vi.advanceTimersByTime(86_400_000);
  await accounts.purge();
  expect(codes()).toEqual(['disabled', 'lowered']);
  // 整個服務的合計不屬於任何帳號，留到過期
  expect(sqlite.prepare('SELECT DISTINCT account FROM usage').all()).toEqual([{ account: '' }]);
  expect(await accounts.signIn('disabled')).toBe('disabled');
});

test('資料庫一直沒有回應時，3 秒後放行', async () => {
  const stuck = new Accounts({
    prepare: () => ({ bind: () => ({}) }),
    batch: () => new Promise(() => {}),
  } as unknown as D1Database);
  const admission = stuck.admit('a', 1, 'https://example.com');
  const confirmed = 'confirmed' in admission ? admission.confirmed : undefined;
  await vi.advanceTimersByTimeAsync(3_000);
  expect(await confirmed).toBeNull();
});

test('整個服務每分鐘能開始的登入次數有上限，額滿後不再寫資料庫，下一分鐘恢復', async () => {
  for (let i = 0; i < PER_MINUTE.login; i++) expect(await accounts.take('login')).toBe(true);
  for (let i = 0; i < 50; i++) expect(await accounts.take('login')).toBe(false);
  expect(sqlite.prepare('SELECT count FROM login_rate').all()).toEqual([{ count: PER_MINUTE.login + 1 }]);
  vi.advanceTimersByTime(60_000);
  expect(await accounts.take('login')).toBe(true);
  await accounts.purgeLogins();
  expect(sqlite.prepare('SELECT count FROM login_rate').all()).toEqual([{ count: 1 }]);
});

test('登記工具、不認識的工具換發憑證，和開始登入分開計算：灌其中一種不影響其他', async () => {
  for (const step of ['register', 'token'] as const) {
    for (let i = 0; i < PER_MINUTE[step]; i++) expect(await accounts.take(step)).toBe(true);
    expect(await accounts.take(step)).toBe(false);
  }
  expect(await accounts.take('login')).toBe(true);
  expect(sqlite.prepare('SELECT count(*) AS n FROM login_rate').get()).toEqual({ n: 3 });
  vi.advanceTimersByTime(60_000);
  await accounts.purgeLogins();
  expect(sqlite.prepare('SELECT count(*) AS n FROM login_rate').get()).toEqual({ n: 0 });
});

test('換發憑證的次數滿了之後，一分鐘內不再寫資料庫', async () => {
  vi.setSystemTime(new Date('2027-01-01T04:00:00Z'));
  for (let i = 0; i < DAILY_LOGINS; i++) expect(await accounts.countLogin('a')).toBe(true);
  for (let i = 0; i < 50; i++) expect(await accounts.countLogin('a')).toBe(false);
  const logins = () => sqlite.prepare("SELECT logins FROM usage WHERE account = 'a'").get();
  expect(logins()).toEqual({ logins: DAILY_LOGINS + 1 });
  expect(await accounts.countLogin('b')).toBe(true);
  vi.advanceTimersByTime(60_000);
  expect(await accounts.countLogin('a')).toBe(false);
  expect(logins()).toEqual({ logins: DAILY_LOGINS + 2 });
  // 剛被擋下就換日，不必再等一分鐘
  vi.setSystemTime(new Date('2027-01-01T15:59:50Z'));
  expect(await accounts.countLogin('a')).toBe(false);
  vi.advanceTimersByTime(20_000);
  expect(await accounts.countLogin('a')).toBe(true);
});

test('要求刪除的帳號不能再換發憑證；重新登入之後可以', async () => {
  expect(await accounts.exists('a')).toBe(false);
  await accounts.signIn('a');
  expect(await accounts.exists('a')).toBe(true);
  await accounts.delete('a');
  expect(await accounts.exists('a')).toBe(false);
  await accounts.signIn('a');
  expect(await accounts.exists('a')).toBe(true);
});

test('每天的清除沒有照做時，健康檢查會發現', async () => {
  await accounts.signIn('a');
  await accounts.ping();
  vi.advanceTimersByTime(93 * 86_400_000);
  await expect(accounts.ping()).rejects.toThrow('purge overdue');
  await accounts.purge();
  await accounts.ping();
});

test('整個服務的合計：只算有回答的，換日重新計算', async () => {
  await accounts.signIn('a');
  await accounts.signIn('b');
  const total = () =>
    sqlite.prepare("SELECT day, calls, points FROM usage WHERE account = '' ORDER BY day").all();
  await use('a', DAILY_LIMIT);
  expect(await use('a', 50)).toBe('day');
  await use('b', 7);
  expect(total()).toEqual([{ day: '2027-01-01', calls: 2, points: DAILY_LIMIT + 7 }]);
  vi.advanceTimersByTime(60_000);
  await use('b', 3);
  expect(total().at(-1)).toEqual({ day: '2027-01-02', calls: 1, points: 3 });
});

test('刪除後再登入算新的開始，不留原來的第一次登入日期；上限與停用的註記照留', async () => {
  await accounts.signIn('a');
  sqlite.exec("UPDATE account SET created = '2026-12-01', daily_limit = 10");
  await accounts.signIn('a');
  expect(await accounts.get('a')).toMatchObject({ created: '2026-12-01', limit: 10 });
  await accounts.delete('a');
  await accounts.signIn('a');
  expect(await accounts.get('a')).toMatchObject({ created: '2027-01-01', limit: 10 });
});

test('重複送出刪除：沒有東西可以刪時，不再列出憑證（每一次都要付 KV 的費用）', async () => {
  const listUserGrants = vi.fn(async () => ({ items: [{ id: 'g' }] }));
  const revokeGrant = vi.fn(async () => {});
  const env = {
    PUBLIC_ORIGIN: 'https://example.com',
    ACCOUNT_KEY: 'key',
    OAUTH_PROVIDER: { listUserGrants, revokeGrant },
  } as unknown as Env;
  const session = `a.${Math.floor(Date.now() / 1000) + 60}`;
  const cookie = `__Host-taigi-account=${session}.${await keyedHash('key', `session:${session}`)}`;
  const remove = () =>
    account(
      new Request('https://example.com/account', {
        method: 'POST',
        headers: { Origin: 'https://example.com', Cookie: cookie },
        body: new URLSearchParams({ action: 'delete' }),
      }),
      env,
      accounts,
    );
  // 從來沒有連過工具的
  expect((await remove()).status).toBe(200);
  expect(listUserGrants).not.toHaveBeenCalled();
  await accounts.signIn('a');
  for (let i = 0; i < 3; i++) expect((await remove()).status).toBe(200);
  expect(listUserGrants).toHaveBeenCalledTimes(1);
  expect(revokeGrant).toHaveBeenCalledWith('g', 'a');
});
