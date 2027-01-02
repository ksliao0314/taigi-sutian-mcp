/** 公視台語台「台語新詞辭庫」怎麼讀進來（docs/02-data.md 第 8 節）：逐字保存，不合格的不收、不修補。 */
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, describe, expect, inject, test } from 'vitest';
import { EXTENDED_SOURCES } from '../../scripts/adapters/extended.ts';
import { loadPtsWords } from '../../scripts/adapters/pts-taigi.ts';

const report = inject('report');
const db = new DatabaseSync(inject('database'), { readOnly: true });
afterAll(() => db.close());

interface Word {
  id: number;
  title: string;
  pn: string[];
  zh: string;
}
const words: Word[] = JSON.parse(readFileSync(`data/sources/${EXTENDED_SOURCES['pts-taigi'].file}`, 'utf8'));
const upstream = new Map(words.map((word) => [String(word.id), word]));
const rows = db.prepare("SELECT * FROM ext_entry WHERE source_id = 'pts-taigi' ORDER BY id").all() as Record<
  string,
  string | number | null
>[];

describe('來源檔讀進來', () => {
  test('收了幾個詞、沒收的原因', () => {
    expect(report.extended['pts-taigi']).toEqual({
      rows: 2_157,
      kept: 1_980,
      dropped: {
        '寫法含拼音、英文或數字': 171,
        寫法含標點或不是漢字: 5,
        '拼音無法解析，或字數與音節數不同': 1,
      },
      same_as_moe: 226,
    });
    expect(report.sources['pts-taigi']).toBe('2026-06-18');
  });

  test('寫法、讀音、華語都照來源原文', () => {
    const wrong = rows.filter((r) => {
      const word = upstream.get(String(r.upstream_id));
      const readings: string[] = JSON.parse(String(r.readings));
      const typed = word?.pn.map((tl) => tl.trim()) ?? [];
      return (
        word?.title.trim() !== r.han ||
        word?.zh.trim() !== r.mandarin ||
        !readings.includes(String(r.tl)) ||
        readings.some((tl) => !typed.includes(tl))
      );
    });
    expect(wrong).toEqual([]);
    expect(new Set(rows.map((r) => r.upstream_id)).size).toBe(1_980);
  });

  test('標示為教育部以外的來源', () => {
    expect(db.prepare("SELECT * FROM source WHERE id = 'pts-taigi'").get()).toMatchObject({
      name: '公視台語台「台語新詞辭庫」（Kemdict 整理）',
      license: 'CC BY 4.0',
      is_moe: 0,
    });
  });
});

const load = (word: Partial<Word>) =>
  loadPtsWords(
    JSON.stringify([{ id: 1, title: '泅水鏡', pn: ['siû-tsuí-kiànn'], zh: '蛙鏡', ...word }]),
    new Map(),
  );

test('華語有幾種說法時，每一種都查得到；括號裡的說明不算', () => {
  const keys = (zh: string) => load({ zh }).entries.map((e) => [e.mandarin, e.mandarinKey]);
  expect(keys('泳鏡、蛙鏡')).toEqual([
    ['泳鏡、蛙鏡', '泳鏡'],
    ['泳鏡、蛙鏡', '蛙鏡'],
  ]);
  expect(keys('裁判（棒球）')).toEqual([['裁判（棒球）', '裁判']]);
});

test('字數對不上的讀音不收，其他讀音照收', () => {
  const [entry] = load({ title: '釘鞋', pn: ['ting-ê', 'su-pái-kù'] }).entries;
  expect(entry?.readings.map(({ tl }) => tl)).toEqual(['ting-ê']);
});

test.each([
  ['漢字夾拼音', { title: 'phòng-phuh', pn: ['phòng-phuh'] }, '寫法含拼音、英文或數字'],
  ['夾英文', { title: 'K他命' }, '寫法含拼音、英文或數字'],
  ['有標點', { title: '粉腸（仔）' }, '寫法含標點或不是漢字'],
  ['拼音是英文', { title: '葉克膜', pn: ['ECMO'] }, '拼音無法解析，或字數與音節數不同'],
])('不收：%s', (_, word, reason) => {
  expect(load(word)).toEqual({ entries: [], rows: 1, dropped: { [reason]: 1 }, sameAsMoe: 0 });
});
