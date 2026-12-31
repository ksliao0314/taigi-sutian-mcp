/**
 * 流量限制與紀錄。這裡另外啟動一個沒有匯入資料的雲端版：每次查詢都會出錯，
 * 正好檢查出錯時的紀錄裡有沒有使用者的內容。
 */
import { readFileSync } from 'node:fs';
import { afterAll, expect, test } from 'vitest';
import { createTestHarness } from 'wrangler';
import { SERVER_INFO } from '../../src/mcp/server.ts';
import type { D1Database } from '../../src/store/d1.ts';
import { startGoogle } from '../support/google.ts';
import { migrateAccounts, sender, signIn, workerConfig } from '../support/worker.ts';

const google = await startGoogle();
const server = createTestHarness({ workers: [workerConfig(google.url)] });
const { url } = await server.listen();
const send = sender(url.href);
await migrateAccounts((await server.getWorker<{ ACCOUNTS: D1Database }>().getEnv()).ACCOUNTS);
const { access_token: token } = await signIn(send, 'secret-person');
afterAll(async () => {
  await server.close();
  google.close();
});

const limit = Number(/"limit": (\d+)/.exec(readFileSync('wrangler.jsonc', 'utf8'))?.[1]);

const lookup = (query: string, address: string, authorization?: string) =>
  send('/mcp', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      'CF-Connecting-IP': address,
      'User-Agent': 'secret-agent',
      ...(authorization && { Authorization: authorization }),
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: { name: 'taigi_lookup', arguments: { query } },
    }),
  });

test('出錯時只記工具名稱與錯誤類型，沒有查詢內容、帳號、位址與瀏覽器資訊', async () => {
  server.clearLogs();
  const response = await lookup('毋通', '203.0.113.7', `Bearer ${token}`);
  expect(await response.text()).toContain('伺服器發生內部錯誤，請稍後再試。');
  const logs = JSON.stringify(server.getLogs());
  expect(logs).toContain('taigi_lookup: ');
  expect(logs).not.toMatch(/毋通|203\.0\.113\.7|secret-agent|no such table/);
  expect(logs).not.toContain(token.split(':')[0]);
});

test('資料庫不能用時，健康檢查回 503，不洩漏細節', async () => {
  const response = await send('/healthz');
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ status: 'error', version: SERVER_INFO.version });
});

test('平台的請求紀錄是關閉的', () => {
  const config = readFileSync('wrangler.jsonc', 'utf8');
  expect(config).toMatch(/"observability": \{ "enabled": false \}/);
  expect(config).not.toMatch(/logpush|tail_consumers/);
});

test('還沒登入時，同一個位址超過上限回 429 與中文說明；其他位址與登入過的帳號不受影響', async () => {
  const statuses: number[] = [];
  let blocked: Response | undefined;
  // 以分鐘為單位計數，跨過整分鐘時會重新計，所以送兩倍的量。被擋的回應也從這裡取：
  // 送完再試一次的話，剛好跨過整分鐘就會被放行
  for (let i = 0; i < 2 * limit + 1; i += 25) {
    const batch = await Promise.all(Array.from({ length: 25 }, () => lookup('毋通', '203.0.113.8')));
    statuses.push(...batch.map((r) => r.status));
    blocked ??= batch.find((r) => r.status === 429);
    await Promise.all(batch.map((r) => r !== blocked && r.body?.cancel()));
  }
  expect(statuses.slice(0, 25)).not.toContain(429);
  expect(statuses).toContain(429);

  expect(blocked?.headers.get('Retry-After')).toBe('60');
  expect(await blocked?.json()).toMatchObject({ error: { message: '使用太頻繁，請等一分鐘再試。' } });
  expect((await lookup('毋通', '203.0.113.9')).status).toBe(401);
  expect((await lookup('毋通', '203.0.113.8', `Bearer ${token}`)).status).toBe(200);
});

test('長的請求算多次：900 KB 算 46 次', async () => {
  const text = '一'.repeat(300_000);
  let accepted = 0;
  // 跨過整分鐘時會重新計，最多會收下兩倍
  while ((await lookup(text, '203.0.113.10')).status === 401) accepted++;
  expect(accepted).toBeGreaterThanOrEqual(Math.floor(limit / 46));
  expect(accepted).toBeLessThanOrEqual(2 * Math.ceil(limit / 46));
});

test('說明頁不准平台改寫，流量分析的追蹤程式才不會被自動插入', () => {
  expect(readFileSync('build/site/_headers', 'utf8')).toMatch(/^ {2}Cache-Control: .*no-transform$/m);
});
