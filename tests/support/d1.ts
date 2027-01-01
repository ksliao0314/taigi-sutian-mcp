/** 用 SQLite 檔模擬 D1。delay 是每次往返的毫秒數 */
import type { DatabaseSync } from 'node:sqlite';
import type { D1Database } from '../../src/store/d1.ts';
import type { SqlValue } from '../../src/store/sql-store.ts';

export function d1(database: DatabaseSync, delay = 0): D1Database {
  const prepare = (sql: string, params: SqlValue[] = []) => ({
    bind: (...values: SqlValue[]) => prepare(sql, values),
    run: () => database.prepare(sql).all(...params),
  });
  const batch = async (statements: { run(): unknown }[]) => {
    if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
    return statements.map((s) => ({ results: s.run() }));
  };
  return { prepare, batch } as unknown as D1Database;
}
