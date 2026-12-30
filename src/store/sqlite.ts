/** 以 SQLite 檔提供資料（本機與測試）。 */
import { DatabaseSync, type StatementSync } from 'node:sqlite';
import { SqlDictStore, type SqlRow, type SqlRunner, type Statement } from './sql-store.ts';

export class SqliteRunner implements SqlRunner {
  readonly #db: DatabaseSync;
  readonly #prepared = new Map<string, StatementSync>();

  constructor(path: string) {
    this.#db = new DatabaseSync(path, { readOnly: true });
  }

  async batch(statements: readonly Statement[]): Promise<SqlRow[][]> {
    return statements.map(({ sql, params }) => {
      let statement = this.#prepared.get(sql);
      if (!statement) {
        statement = this.#db.prepare(sql);
        this.#prepared.set(sql, statement);
      }
      return statement.all(...params) as SqlRow[];
    });
  }

  close(): void {
    this.#db.close();
  }
}

export function openSqliteStore(path: string): SqlDictStore {
  return new SqlDictStore(new SqliteRunner(path));
}
