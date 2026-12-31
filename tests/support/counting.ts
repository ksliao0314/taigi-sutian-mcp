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
    /** 挑出詞條再讀內容的查詢（sql-store.ts 的 contentStatements），剛才挑中幾個詞條 */
    let picked = 0;
    statements.forEach(({ sql, params }, i) => {
      this.statements.add(sql);
      const found = results[i]?.length ?? 0;
      // 符合的列，加上範圍掃描收尾的一列；以編號清單查詢時，每個編號另計清單本身與收尾各一列
      const lists = sql.split('json_each').length - 1;
      if (lists > 0) {
        this.rows += found + 2 * lists * (JSON.parse(String(params[0])) as unknown[]).length;
      } else if (sql.includes(' entry_doc ')) {
        picked = found;
        this.rows += picked + 1 + found;
      } else if (sql.includes(') p')) {
        // 每個詞條的對應華語各收尾一次
        this.rows += picked + 1 + picked + found;
      } else {
        this.rows += found + 1;
      }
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
