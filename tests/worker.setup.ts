/**
 * 用 wrangler.jsonc 的設定，在本機的 Workers 執行環境（workerd）啟動雲端版，資料匯入模擬的 D1。
 * 讀 build/ 裡建好的資料，要先執行 npm run data:build。
 */
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { TestProject } from 'vitest/node';
import { createTestHarness } from 'wrangler';
import type { BuildReport } from '../scripts/build-data.ts';
import { d1Statements } from '../scripts/export-d1.ts';
import type { D1Database } from '../src/store/d1.ts';
import { startGoogle } from './support/google.ts';
import { migrateAccounts, sender, signIn, workerConfig } from './support/worker.ts';

declare module 'vitest' {
  interface ProvidedContext {
    /** 雲端版的網址；只有 vitest.worker.config.ts 會提供 */
    workerUrl?: string;
    /** 已登入的帳號的憑證。帳號有很多個，測試才不會碰到每分鐘的上限 */
    workerTokens?: string[];
    /** 匯入模擬的 D1 之後，各資料表的筆數 */
    d1Tables?: Record<string, number>;
  }
}

const BATCH = 50;
const ACCOUNTS = 40;

export default async function setup(project: TestProject) {
  const build = join(import.meta.dirname, '../build');
  const database = join(build, 'taigi.sqlite');
  if (!existsSync(database)) throw new Error('請先執行 npm run data:build。');

  const google = await startGoogle();
  const server = createTestHarness({ workers: [workerConfig(google.url)] });
  const { url } = await server.listen();
  const { DB, ACCOUNTS: accounts } = await server
    .getWorker<{ DB: D1Database; ACCOUNTS: D1Database }>()
    .getEnv();
  await migrateAccounts(accounts);
  let pending: string[] = [];
  const flush = async () => {
    if (pending.length > 0) await DB.batch(pending.map((sql) => DB.prepare(sql)));
    pending = [];
  };
  for (const statement of d1Statements(database)) {
    pending.push(statement);
    if (pending.length === BATCH) await flush();
  }
  await flush();

  const report = JSON.parse(readFileSync(join(build, 'report.json'), 'utf8')) as BuildReport;
  const names = Object.keys(report.tables);
  const counts = await DB.batch(names.map((name) => DB.prepare(`SELECT count(*) AS n FROM ${name}`)));
  project.provide('d1Tables', Object.fromEntries(names.map((n, i) => [n, Number(counts[i]?.results[0]?.n)])));
  project.provide('database', database);
  project.provide('report', report);
  project.provide('workerUrl', url.href);
  const send = sender(url.href);
  const signedIn = Array.from({ length: ACCOUNTS }, (_, i) => signIn(send, `setup-${i}`));
  project.provide(
    'workerTokens',
    (await Promise.all(signedIn)).map((tokens) => tokens.access_token),
  );
  return async () => {
    await server.close();
    google.close();
  };
}
