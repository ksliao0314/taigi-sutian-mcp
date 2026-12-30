/** 以真實資料檢查拼音與轉寫的門檻（docs/08-testing.md 第 3 節）。 */
import { readFileSync } from 'node:fs';
import { beforeAll, describe, expect, test } from 'vitest';
import { type RawReading, splitReadings } from '../../scripts/adapters/readings.ts';
import { readCsv } from '../../scripts/lib/csv.ts';
import { type Row, readOds } from '../../scripts/lib/ods.ts';
import { convert, type Notation } from '../../src/core/convert.ts';
import { parseSyllable, parseWord, type Syllable, toTl } from '../../src/core/tl.ts';

const strict = { acceptPoj: false };
const readings: (RawReading & { sheet: string; parsed: Syllable[] | null })[] = [];
let legacy: Row[] = [];

beforeAll(() => {
  const sheets = readOds(readFileSync('data/sources/moe-official/kautian.ods'));
  for (const sheet of ['詞目', '又唸作', '俗唸作', '合音唸作']) {
    for (const row of sheets.get(sheet) ?? []) {
      for (const r of splitReadings(row.羅馬字 ?? '')) {
        readings.push({ ...r, sheet, parsed: parseWord(r.tl, strict) });
      }
    }
  }
  const dir = 'data/sources/chhoetaigi/ChhoeTaigiDatabase';
  legacy = readCsv(readFileSync(`${dir}/ChhoeTaigi_KauiokpooTaigiSutian.csv`, 'utf8'));
}, 60_000);

describe('拼音門檻', () => {
  test('官方檔全部讀法都能解析', () => {
    expect(readings).toHaveLength(34_058);
    expect(readings.filter((r) => !r.parsed)).toEqual([]);
  });

  test('註記只有文、白、俗三種', () => {
    expect(new Set(readings.map((r) => r.register))).toEqual(new Set(['', '文', '白', '俗']));
  });

  test('解析後再輸出，與原文相符 ≥ 99.99%', () => {
    const plain = readings.filter((r) => r.tl === r.tl.toLowerCase() && !/ |--/.test(r.tl));
    const wrong = plain.filter((r) => r.parsed?.map(toTl).join('-') !== r.tl.normalize('NFC'));
    expect(plain).toHaveLength(30_284);
    expect(wrong.map((r) => r.tl)).toEqual(['siang-ko(-á)']);
  });

  test('寬鬆模式不改變合法臺羅音節的解析結果', () => {
    const syllables = new Set(readings.flatMap((r) => r.parsed?.map(toTl) ?? []));
    expect(syllables.size).toBeGreaterThan(2000);
    for (const s of syllables) {
      expect(parseSyllable(s, { acceptPoj: true }), s).toEqual(parseSyllable(s, strict));
    }
  });
});

describe('轉寫門檻（≥ 99.9%）', () => {
  const clean = (s: string | undefined) =>
    (s ?? '')
      .replace(/\([^)]*\)/g, '')
      .normalize('NFC')
      .trim();
  test.each<[string, string, string, Notation, number]>([
    ['臺羅 → 白話字', 'KipUnicode', 'PojUnicode', 'poj', 24_607],
    ['白話字 → 臺羅', 'PojUnicode', 'KipUnicode', 'tl', 24_607],
    ['臺羅 → 數字調', 'KipUnicode', 'KipInput', 'tl-numeric', 24_604],
    ['數字調 → 臺羅', 'KipInput', 'KipUnicode', 'tl', 24_606],
  ])('%s', (_name, from, expected, notation, baseline) => {
    const rows = legacy.filter((r) => clean(r.KipUnicode));
    const ok = rows.filter((r) => convert(clean(r[from]), notation).text === clean(r[expected])).length;
    expect(rows).toHaveLength(24_608);
    expect(ok / rows.length).toBeGreaterThanOrEqual(0.999);
    expect(ok).toBe(baseline);
  });
});
