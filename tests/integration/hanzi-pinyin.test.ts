import { readFileSync } from 'node:fs';
import { expect, test } from 'vitest';
import { readCsv } from '../../scripts/lib/csv.ts';
import { HanziReader, type PinyinFile } from '../../src/core/hanzi.ts';
import { hasHan } from '../../src/core/text.ts';
import { readBuilt } from '../support/lexicon.ts';

const reader = new HanziReader(readBuilt<PinyinFile>('hanzi-pinyin.json'), () => []);

test('俗寫對照表裡的每個字都查得到華語拼音，而且換得出台語讀法', () => {
  const rows = readCsv(readFileSync('data/variants/seed.csv', 'utf8'));
  const chars = new Set(rows.flatMap((row) => [...(row.variant ?? '')]).filter(hasHan));
  expect(chars.size).toBeGreaterThan(200);
  expect([...chars].filter((c) => reader.pinyinOf(c).length === 0)).toEqual([]);
  expect([...chars].filter((c) => reader.read(c).length === 0)).toEqual([]);
});

test('涵蓋 CJK 基本區 99% 以上的字，多音字取前兩個讀音', () => {
  let known = 0;
  for (let code = 0x4e00; code <= 0x9fff; code++) {
    const readings = reader.pinyinOf(String.fromCodePoint(code));
    expect(readings.length).toBeLessThanOrEqual(2);
    if (readings.length > 0) known++;
  }
  expect(known / (0x9fff - 0x4e00 + 1)).toBeGreaterThan(0.99);
  expect(reader.pinyinOf('湯')).toEqual(['tang', 'shang']);
  expect(reader.pinyinOf('女')).toEqual(['nv', 'ru']);
});
