/** 以 Cloudflare D1 提供資料（正式環境）。查詢本身在 sql-store.ts，和本機的 SQLite 檔相同。 */
import type { SqlRow, SqlRunner, SqlValue, Statement } from './sql-store.ts';

/** D1 綁定裡用得到的部分 */
export interface D1Database extends D1Session {
  withSession(constraint: 'first-unconstrained'): D1Session;
}
interface D1Session {
  prepare(sql: string): D1Statement;
  batch(statements: D1Statement[]): Promise<{ results: SqlRow[] }[]>;
}
interface D1Statement {
  bind(...params: SqlValue[]): D1Statement;
}

export class D1Runner implements SqlRunner {
  readonly #db: D1Database;

  constructor(db: D1Database) {
    this.#db = db;
  }

  async batch(statements: readonly Statement[]): Promise<SqlRow[][]> {
    // 服務只讀不寫，所以可以用離使用者最近的複本；不這樣寫，每次都會連到亞洲的主資料庫
    const session = this.#db.withSession('first-unconstrained');
    const prepared = statements.map(({ sql, params }) => session.prepare(sql).bind(...params));
    return (await session.batch(prepared)).map(({ results }) => results);
  }
}
