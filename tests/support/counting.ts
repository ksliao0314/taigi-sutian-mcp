/** 估算讀取列數的 SqlRunner。D1 的計法是在官方的本機模擬器上量出來的（docs/09-decisions.md）。 */
import type { SqlRow, SqlRunner, Statement } from '../../src/store/sql-store.ts';
import { SqliteRunner } from '../../src/store/sqlite.ts';

export class CountingRunner implements SqlRunner {
  readonly #inner: SqliteRunner;
  readonly statements = new Set<string>();
  rows = 0;
  roundTrips = 0;

  constructor(path: string) {
    this.#inner = new SqliteRunner(path);
  }

  async batch(statements: readonly Statement[]): Promise<SqlRow[][]> {
    this.roundTrips++;
    const results = await this.#inner.batch(statements);
    statements.forEach(({ sql, params }, i) => {
      this.statements.add(sql);
      // 符合的列，加上範圍掃描收尾的一列；以編號清單查詢時，每個編號另計清單本身與收尾各一列
      const lists = sql.split('json_each').length - 1;
      const ids = lists > 0 ? (JSON.parse(String(params[0])) as unknown[]).length : 0;
      this.rows += (results[i]?.length ?? 0) + (lists > 0 ? 2 * ids * lists : 1);
    });
    return results;
  }

  reset(): void {
    this.rows = 0;
    this.roundTrips = 0;
  }

  close(): void {
    this.#inner.close();
  }
}
