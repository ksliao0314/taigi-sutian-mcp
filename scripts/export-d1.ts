/**
 * build/taigi.sqlite → build/d1.sql：可以匯入 Cloudflare D1 的 SQL 檔。
 * D1 的限制：一個陳述式最多 100 KB，檔案裡不能有交易指令。
 */
import { closeSync, openSync, writeSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';

const MAX_STATEMENT_BYTES = 90_000;

type Value = string | number | null;
const literal = (value: Value) =>
  typeof value === 'string' ? `'${value.replaceAll("'", "''")}'` : String(value);

/** 重建整個資料庫的陳述式。資料表依建立順序，被參照的在前；索引等資料都進去再建 */
export function* d1Statements(database: string): Generator<string> {
  const db = new DatabaseSync(database, { readOnly: true });
  const schema = (type: string) =>
    db
      .prepare('SELECT name, sql FROM sqlite_schema WHERE type = ? AND sql IS NOT NULL ORDER BY rowid')
      .all(type) as { name: string; sql: string }[];
  try {
    for (const { name, sql } of schema('table')) {
      yield sql;
      const select = db.prepare(`SELECT * FROM "${name}"`);
      const columns = select.columns().map((c) => c.name);
      let rows: string[] = [];
      let bytes = 0;
      const insert = () => `INSERT INTO "${name}" VALUES\n${rows.join(',\n')}`;
      for (const record of select.iterate() as Iterable<Record<string, Value>>) {
        const row = `(${columns.map((column) => literal(record[column] ?? null)).join(',')})`;
        const size = Buffer.byteLength(row) + 2;
        if (bytes + size > MAX_STATEMENT_BYTES) {
          yield insert();
          rows = [];
          bytes = 0;
        }
        rows.push(row);
        bytes += size;
      }
      if (rows.length > 0) yield insert();
    }
    for (const { sql } of schema('index')) yield sql;
  } finally {
    db.close();
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = resolve(process.env.BUILD_DIR ?? fileURLToPath(new URL('../build', import.meta.url)));
  const outFile = join(outDir, 'd1.sql');
  const out = openSync(outFile, 'w');
  let count = 0;
  for (const statement of d1Statements(join(outDir, 'taigi.sqlite'))) {
    writeSync(out, `${statement};\n`);
    count++;
  }
  closeSync(out);
  console.log(`已寫入 ${outFile}（${count} 個陳述式）`);
}
