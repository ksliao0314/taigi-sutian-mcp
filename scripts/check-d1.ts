/**
 * 匯入 D1 之後，核對資料版本與每個資料表的筆數都和建置報告一致。參數原樣交給 wrangler：
 *   npm run data:check -- --remote
 */
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const report = JSON.parse(readFileSync('build/report.json', 'utf8')) as {
  data_version: string;
  tables: Record<string, number>;
};
const expected: Record<string, string | number> = { data_version: report.data_version, ...report.tables };
const columns = Object.keys(report.tables).map((name) => `(SELECT count(*) FROM "${name}") AS "${name}"`);
const sql = `SELECT (SELECT id || '@' || version FROM source WHERE id = 'moe') AS data_version, ${columns}`;

const args = ['wrangler', 'd1', 'execute', 'DB', '--json', '--command', sql];
const { status, stdout, stderr } = spawnSync('npx', [...args, ...process.argv.slice(2)], {
  encoding: 'utf8',
});
if (status !== 0) {
  console.error(`查詢失敗：\n${stderr}${stdout}`);
  process.exit(1);
}
const [{ results }] = JSON.parse(stdout.slice(stdout.indexOf('[\n'))) as [{ results: [typeof expected] }];
const wrong = Object.keys(expected).filter((name) => results[0][name] !== expected[name]);
for (const name of wrong) console.error(`✗ ${name}：應該是 ${expected[name]}，實際 ${results[0][name]}`);
if (wrong.length > 0) process.exit(1);
console.log(`資料版本 ${report.data_version}，${columns.length} 個資料表的筆數都與建置報告一致。`);
