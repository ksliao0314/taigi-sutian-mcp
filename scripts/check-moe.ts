/**
 * 比對教育部官方辭典檔有沒有更新：下載最新的檔案，和版本庫裡的快照逐列比對內容。
 *   node scripts/check-moe.ts [已經下載好的檔案]
 * 官方檔每天重新產生，內容沒變，位元組也會不同，所以不能比檔案指紋。
 * 結束代碼：0 沒有變動、3 有變動（說明印在標準輸出）、其他是檢查本身失敗。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Row, readOds } from './lib/ods.ts';

const URL = 'https://sutian.moe.edu.tw/media/senn/ods/kautian.ods';
const SNAPSHOT = 'data/sources/moe-official/kautian.ods';
export const CHANGED = 3;
/** 每張工作表最多列出幾個詞目 */
const MAX_LISTED = 20;

type Sheets = ReadonlyMap<string, readonly Row[]>;

/** 有變動的工作表，每張一段說明。順序不同但內容相同，不算變動。 */
export function compareSheets(before: Sheets, after: Sheets): string[] {
  const names = new Set([...before.keys(), ...after.keys()]);
  return [...names].flatMap((name) => {
    const old = before.get(name);
    const now = after.get(name);
    if (!old) return [`- 多了工作表「${name}」（${now?.length} 列）`];
    if (!now) return [`- 少了工作表「${name}」（原本 ${old.length} 列）`];
    const added = missingFrom(old, now);
    const removed = missingFrom(now, old);
    if (added.length + removed.length === 0) return [];
    const entries = new Map<string, string>();
    for (const row of [...added, ...removed]) {
      const id = row.詞目id;
      if (id && !entries.has(id)) entries.set(id, row.漢字 ?? row.詞目漢字 ?? '');
    }
    const listed = [...entries].slice(0, MAX_LISTED).map(([id, han]) => `${id}${han && ` ${han}`}`);
    const more = entries.size > MAX_LISTED ? `……共 ${entries.size} 個` : '';
    const which = listed.length > 0 ? `。詞目：${listed.join('、')}${more}` : '';
    return [
      `- 「${name}」：${old.length} 列 → ${now.length} 列，新的內容 ${added.length} 列、不見的內容 ${removed.length} 列${which}`,
    ];
  });
}

/** 在 rows 裡、但不在 known 裡的列；同樣的列出現幾次也要算 */
function missingFrom(known: readonly Row[], rows: readonly Row[]): Row[] {
  const left = new Map<string, number>();
  for (const row of known) left.set(key(row), (left.get(key(row)) ?? 0) + 1);
  return rows.filter((row) => {
    const count = left.get(key(row)) ?? 0;
    left.set(key(row), count - 1);
    return count <= 0;
  });
}

const key = (row: Row) => JSON.stringify(Object.entries(row).sort(([a], [b]) => (a < b ? -1 : 1)));

async function main(): Promise<void> {
  const [file] = process.argv.slice(2);
  const latest = file ? readFileSync(file) : await download();
  const changes = compareSheets(readOds(readFileSync(SNAPSHOT)), readOds(latest));
  if (changes.length === 0) {
    console.log('教育部官方辭典檔的內容和版本庫裡的快照相同。');
    return;
  }
  console.log(
    `教育部官方辭典檔的內容有變動：\n\n${changes.join('\n')}\n\n更新的步驟見 docs/10-deploy.md「更新教育部資料」。`,
  );
  process.exitCode = CHANGED;
}

async function download(): Promise<Uint8Array> {
  const response = await fetch(URL, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`下載失敗：${response.status}`);
  return new Uint8Array(await response.arrayBuffer());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
