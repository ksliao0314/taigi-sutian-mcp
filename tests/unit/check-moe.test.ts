/** 官方檔的比對：找得出增、刪、改，順序不同不算變動。列的內容取自官方檔。 */
import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { compareSheets, termsFileOn } from '../../scripts/check-moe.ts';
import { readOds } from '../../scripts/lib/ods.ts';

const before = readOds(readFileSync('data/sources/moe-official/kautian.ods'));
const changed = (name: string, edit: (rows: Record<string, string>[]) => Record<string, string>[]) =>
  new Map(before).set(name, edit([...(before.get(name) ?? [])]));

test('內容相同時沒有變動，列的順序不同也一樣', () => {
  expect(compareSheets(before, new Map(before))).toEqual([]);
  expect(
    compareSheets(
      before,
      changed('例句', (rows) => rows.reverse()),
    ),
  ).toEqual([]);
});

test('改了一列、刪了一列、整張不見', () => {
  const rows = before.get('詞目') ?? [];
  const index = rows.findIndex((row) => row.詞目id === '1060');
  const edited = changed('詞目', (list) => list.with(index, { ...rows[index], 羅馬字: 'x' }));
  expect(compareSheets(before, edited)).toEqual([
    `- 「詞目」：${rows.length} 列 → ${rows.length} 列，新的內容 1 列、不見的內容 1 列。詞目：1060 毋通`,
  ]);
  const shorter = changed('例句', (list) => list.slice(1));
  expect(compareSheets(before, shorter)).toEqual([
    expect.stringMatching(/^- 「例句」：17907 列 → 17906 列，新的內容 0 列、不見的內容 1 列。詞目：\d+/),
  ]);
  const without = new Map(before);
  without.delete('姓');
  expect(compareSheets(before, without)).toEqual(['- 少了工作表「姓」（原本 2473 列）']);
  expect(compareSheets(without, before)).toEqual(['- 多了工作表「姓」（2473 列）']);
});

test('同樣的列多出現一次也算變動；沒有詞目編號的工作表只寫列數', () => {
  const doubled = changed('姓', (rows) => [...rows, ...rows.slice(0, 1)]);
  expect(compareSheets(before, doubled)).toEqual([
    '- 「姓」：2473 列 → 2474 列，新的內容 1 列、不見的內容 0 列',
  ]);
});

test('學科術語下載頁：讀得出彙整檔的檔名，快照紀錄的就是這一個', () => {
  const link = (file: string) =>
    `<div class="col">臺灣台語彙整檔</div><div class="col"><a href="/.galleries/file-download/${file}" title="臺灣台語彙整檔.ods(下載ods檔案)(另開新視窗)" class="icon-file-ods" target="_blank">ODS</a></div>`;
  expect(termsFileOn(link('ttg_20241219.ods'))).toBe('ttg_20241219.ods');
  expect(termsFileOn(link('ttg_20270315.ods'))).toBe('ttg_20270315.ods');
  expect(termsFileOn('<a href="/other.ods">ODS</a>')).toBeNull();
  const snapshot = readFileSync('data/sources/moe-terms/SNAPSHOT.txt', 'utf8');
  expect(snapshot).toMatch(/^file\s+ttg_20241219\.ods$/m);
});
