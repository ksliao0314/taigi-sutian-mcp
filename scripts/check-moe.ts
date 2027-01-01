/**
 * 比對教育部官方辭典檔有沒有更新：下載最新的檔案，和版本庫裡的快照逐列比對內容。
 *   node scripts/check-moe.ts [已經下載好的檔案]
 * 官方檔每天重新產生，內容沒變，位元組也會不同，所以不能比檔案指紋。
 * 也看學科術語彙整檔有沒有換版：它的檔名帶版本日期，下載頁上的檔名和快照不同就是換了。
 * 結束代碼：0 沒有變動、3 有變動（說明印在標準輸出）、其他是檢查本身失敗。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { type Row, readOds } from './lib/ods.ts';

const URL = 'https://sutian.moe.edu.tw/media/senn/ods/kautian.ods';
const SNAPSHOT = 'data/sources/moe-official/kautian.ods';
const TERMS_PAGE = 'https://stti.moe.edu.tw/file-download/newsData/?lang=sutgi';
const TERMS_SNAPSHOT = 'data/sources/moe-terms/SNAPSHOT.txt';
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

/** 學科術語下載頁上，臺灣台語彙整檔的檔名（ttg_年月日.ods）；找不到是 null */
export function termsFileOn(page: string): string | null {
  return /href="[^"]*\/(ttg_\d{8}\.ods)"/.exec(page)?.[1] ?? null;
}

/** 學科術語彙整檔換版時的說明；沒換是 null */
async function compareTerms(): Promise<string | null> {
  const ours = /^file\s+(\S+)$/m.exec(readFileSync(TERMS_SNAPSHOT, 'utf8'))?.[1];
  const theirs = termsFileOn(new TextDecoder().decode(await download(TERMS_PAGE)));
  if (!ours || !theirs) throw new Error('學科術語的下載頁或快照紀錄裡找不到彙整檔的檔名');
  if (ours === theirs) return null;
  return `教育部學科術語的臺灣台語彙整檔換版了：版本庫裡是 ${ours}，下載頁（${TERMS_PAGE}）現在是 ${theirs}。更新的步驟見 docs/02-data.md 第 7 節。`;
}

async function main(): Promise<void> {
  const [file] = process.argv.slice(2);
  const latest = file ? readFileSync(file) : await download(URL);
  const changes = compareSheets(readOds(readFileSync(SNAPSHOT)), readOds(latest));
  // 指定檔案是離線比對辭典檔，不連學科術語的網站
  const terms = file ? null : await compareTerms();
  const notes = [
    changes.length === 0
      ? '教育部官方辭典檔的內容和版本庫裡的快照相同。'
      : `教育部官方辭典檔的內容有變動：\n\n${changes.join('\n')}\n\n更新的步驟見 docs/10-deploy.md「更新教育部資料」。`,
    terms ?? (file ? [] : '教育部學科術語彙整檔沒有換版。'),
  ].flat();
  console.log(notes.join('\n\n'));
  if (changes.length > 0 || terms) process.exitCode = CHANGED;
}

async function download(url: string): Promise<Uint8Array> {
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`下載失敗：${response.status} ${url}`);
  return new Uint8Array(await response.arrayBuffer());
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
