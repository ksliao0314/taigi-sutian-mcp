/** 帳號與時間有關的規則：台灣時間換日、保存期限、擋下後多久重新檢查、資料庫沒有回應。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { Accounts, DAILY_LIMIT, LOGINS_PER_MINUTE, taiwanDay } from '../../src/account/accounts.ts';
import type { D1Database } from '../../src/store/d1.ts';
import type { SqlValue } from '../../src/store/sql-store.ts';

let sqlite: DatabaseSync;
let accounts: Accounts;

/** 用 SQLite 檔模擬 D1 */
function d1(database: DatabaseSync): D1Database {
  const prepare = (sql: string, params: SqlValue[] = []) => ({
    bind: (...values: SqlValue[]) => prepare(sql, values),
    run: () => database.prepare(sql).all(...params),
  });
  const batch = async (statements: { run(): unknown }[]) => statements.map((s) => ({ results: s.run() }));
  return { prepare, batch } as unknown as D1Database;
}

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
  for (let i = 0; i < LOGINS_PER_MINUTE; i++) expect(await accounts.startLogin()).toBe(true);
  for (let i = 0; i < 50; i++) expect(await accounts.startLogin()).toBe(false);
  expect(sqlite.prepare('SELECT count FROM login_rate').all()).toEqual([{ count: LOGINS_PER_MINUTE + 1 }]);
  vi.advanceTimersByTime(60_000);
  expect(await accounts.startLogin()).toBe(true);
  await accounts.purge();
  expect(sqlite.prepare('SELECT count FROM login_rate').all()).toEqual([{ count: 1 }]);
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
