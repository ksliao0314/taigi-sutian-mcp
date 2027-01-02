/** ChhoeTaigi 整理的擴充詞庫（docs/02-data.md 第 5 節）。學科術語、公視的新詞另有測試。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, inject, test } from 'vitest';
import { type ChhoeTaigiSource, EXTENDED_SOURCES, loadExtended } from '../../scripts/adapters/extended.ts';
import { readCsv } from '../../scripts/lib/csv.ts';
import { searchKey } from '../../src/core/text.ts';

const report = inject('report');
const db = new DatabaseSync(inject('database'), { readOnly: true });
afterAll(() => db.close());
const rows = db.prepare("SELECT * FROM ext_entry WHERE source_id IN ('itaigi', 'taihoa')").all() as Record<
  string,
  string | number | null
>[];
const read = (id: ChhoeTaigiSource) =>
  new Map(
    readCsv(readFileSync(`data/sources/${EXTENDED_SOURCES[id].file}`, 'utf8')).map((r) => [r.DictWordID, r]),
  );
const upstream = { itaigi: read('itaigi'), taihoa: read('taihoa') };

describe('建置報告', () => {
  test('各來源收了幾列、濾掉幾列與原因', () => {
    const { 'moe-terms': _terms, 'pts-taigi': _words, places: _places, ...extended } = report.extended;
    expect(extended).toEqual({
      itaigi: {
        rows: 19_775,
        kept: 18_955,
        dropped: {
          漢字夾拼音: 588,
          '拼音無法解析，或兩個拼音欄不一致': 123,
          字數與音節數不同: 56,
          '沒有漢字，或含缺字記號、假名': 41,
          沒有拼音: 12,
        },
        same_as_moe: 3_799,
      },
      taihoa: {
        rows: 91_339,
        kept: 80_795,
        dropped: {
          漢字夾拼音: 6_788,
          沒有拼音: 3_669,
          字數與音節數不同: 58,
          '沒有漢字，或含缺字記號、假名': 28,
          '拼音無法解析，或兩個拼音欄不一致': 1,
        },
        same_as_moe: 29_666,
      },
    });
    for (const { rows: total, kept, dropped } of Object.values(extended)) {
      expect(kept + Object.values(dropped).reduce((a, b) => a + b, 0)).toBe(total);
    }
  });
});

describe('保存', () => {
  test('漢字、拼音、華語照來源原文', () => {
    const wrong = rows.filter((r) => {
      const source = upstream[r.source_id as ChhoeTaigiSource].get(String(r.upstream_id));
      const readings = [source?.KipUnicode, source?.KipUnicodeOthers].join('/').split('/');
      return (
        source?.HanLoTaibunKip?.trim() !== r.han ||
        (r.mandarin !== null && source?.HoaBun?.trim() !== r.mandarin) ||
        !readings.map((t) => t?.trim()).includes(String(r.tl)) ||
        !JSON.parse(String(r.readings)).includes(r.tl)
      );
    });
    expect(wrong).toEqual([]);
  });

  test('沒有拉丁字母與缺字記號', () => {
    expect(rows.filter((r) => /[|&/\p{Script=Latin}]/u.test(String(r.han)))).toEqual([]);
  });

  test('標成「與教育部詞條相同」的，漢字與讀音確實相同', () => {
    const official = new Set(
      db
        .prepare('SELECT e.id, e.han_key, r.tl, r.key_tonal FROM entry e JOIN reading r ON r.entry_id = e.id')
        .all()
        .map((r) => `${r.id}|${r.han_key}|${r.key_tonal}`),
    );
    const byRow = new Map<string, boolean>();
    for (const r of rows.filter((x) => x.moe_entry_id !== null)) {
      const key = `${r.source_id} ${r.upstream_id}`;
      const same = official.has(`${r.moe_entry_id}|${searchKey(String(r.han))}|${r.key_tonal}`);
      byRow.set(key, same || byRow.get(key) === true);
    }
    expect(byRow.size).toBe(3_799 + 29_666);
    expect([...byRow].filter(([, same]) => !same)).toEqual([]);
  });

  test('貢獻者的名字不在資料庫裡', () => {
    const names = new Set([...upstream.itaigi.values()].map((r) => r.DataProvidedBy?.trim()));
    names.delete('匿名');
    names.delete('');
    expect(names.size).toBeGreaterThan(200);
    const columns = db.prepare('SELECT name FROM pragma_table_info(?)').all('ext_entry');
    expect(columns.map((c) => c.name)).not.toContain('data_provided_by');
    const text = ['han', 'tl', 'readings', 'mandarin', 'upstream_id'] as const;
    expect(rows.filter((r) => text.some((c) => names.has(String(r[c]))))).toEqual([]);
  });
});

test.each([
  ['沒有拼音', { KipInput: '', KipUnicode: '' }, '沒有拼音'],
  ['漢羅混寫', { HanLoTaibunKip: 'khok仔' }, '漢字夾拼音'],
  ['拼音無法解析', { KipUnicode: 'xyz', KipInput: 'xyz' }, '拼音無法解析，或兩個拼音欄不一致'],
  ['兩個拼音欄不同音', { KipInput: 'gua1-lai5' }, '拼音無法解析，或兩個拼音欄不一致'],
  ['缺字記號', { HanLoTaibunKip: '規|髟' }, '沒有漢字，或含缺字記號、假名'],
  ['字數不符', { HanLoTaibunKip: '我來去' }, '字數與音節數不同'],
])('不收：%s', (_, change, reason) => {
  const row = {
    DictWordID: '1',
    KipUnicode: 'guá-lâi',
    KipInput: 'gua2-lai5',
    HanLoTaibunKip: '我來',
    HoaBun: '我來',
    ...change,
  };
  const csv = [Object.keys(row), Object.values(row)]
    .map((r) => r.map((v) => `"${v}"`).join(','))
    .join('\r\n');
  expect(loadExtended('itaigi', csv, new Map())).toEqual({
    entries: [],
    rows: 1,
    dropped: { [reason]: 1 },
    sameAsMoe: 0,
  });
});

test('並列的讀音只寫了不同的那個音節時，不把它當成整個詞的讀音', () => {
  const wrong = rows.filter(({ readings }) => {
    const counts = (JSON.parse(String(readings)) as string[]).map(
      (reading) => reading.split(/[-\s]+/).filter(Boolean).length,
    );
    return new Set(counts).size > 1;
  });
  expect(wrong.slice(0, 5)).toEqual([]);
});
