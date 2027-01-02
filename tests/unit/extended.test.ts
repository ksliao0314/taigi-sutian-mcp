/** 擴充詞庫的檔案格式：寫進去再讀出來要相同。詞是編的，只用來測格式。 */
import { describe, expect, test } from 'vitest';
import { type ExtendedFile, ExtendedLexicon, packExtended } from '../../src/core/extended.ts';

const file: ExtendedFile = {
  syllables: ['tai5', 'uan5', 'gi2', 'gu2'],
  sources: ['first', 'second'],
  entries: [
    [0, '台灣', [['Tâi-uân', [0, 1]]], [], null],
    [1, '台灣語', [['Tâi-uân-gí', [0, 1, 2]]], ['台語', '閩南語'], { han: '臺語', chars: [] }],
    [
      1,
      '語',
      [
        ['gí', [2]],
        ['gú', [3]],
      ],
      ['話'],
      { han: null, chars: [['語', 'gí']] },
    ],
    [0, '話', [['gí', [2]]], ['語'], null],
    [0, '臺灣', [['Uân-tâi', [1, 0]]], ['寶島'], null],
  ],
};
const lexicon = new ExtendedLexicon(packExtended(file));

describe('擴充詞庫的格式', () => {
  test('每個詞的內容相同', () => {
    expect(lexicon.size).toBe(file.entries.length);
    file.entries.forEach(([source, han, readings, mandarin, spelling], owner) => {
      const entry = lexicon.entry(owner);
      expect(entry).toMatchObject({
        id: null,
        // 顯示正字，原書的寫法另外留著
        han: spelling?.han ?? han,
        original: spelling?.han ? han : null,
        unlisted: spelling?.chars ?? [],
        mandarin,
        sourceId: file.sources[source],
      });
      expect(entry.readings.map((r) => r.tl)).toEqual(readings.map(([tl]) => tl));
    });
    expect(() => lexicon.entry(file.entries.length)).toThrow();
  });

  test('每個讀法都拿來比對聲音', () => {
    const table = (index: number) => Float64Array.from(file.syllables, (_, i) => (i === index ? 0 : 1));
    const near = (...syllables: number[]) =>
      lexicon.matcher.near(syllables.map(table), 0).map(({ owner, reading }) => [owner, reading]);
    expect(near(0, 1)).toEqual([[0, 0]]);
    expect(near(1, 0)).toEqual([[4, 0]]);
    expect(near(0, 1, 2)).toEqual([[1, 0]]);
    expect(near(2)).toEqual([
      [2, 0],
      [3, 0],
    ]);
    expect(near(3)).toEqual([[2, 1]]);
  });

  test('以漢字找：「台」「臺」相同；對應華語相同的、是長詞後半的都不算', () => {
    expect(lexicon.byHan('台灣')).toEqual([0, 4]);
    expect(lexicon.byHan('臺灣')).toEqual([0, 4]);
    expect(lexicon.byHan('語')).toEqual([2]);
    // 正字與原書的寫法都找得到
    expect(lexicon.byHan('臺語')).toEqual([1]);
    expect(lexicon.byHan('台灣語')).toEqual([1]);
    expect(lexicon.byHan('閩南語')).toEqual([]);
    expect(lexicon.byHan('tai5')).toEqual([]);
    expect(lexicon.byHan('，')).toEqual([]);
  });

  test('意思包含提示', () => {
    expect(lexicon.means(1, '臺語')).toBe(true);
    expect(lexicon.means(1, '臺灣')).toBe(false);
    expect(lexicon.means(0, '臺')).toBe(false);
  });

  test('文字裡有分隔用的字元時，建置就停下來', () => {
    const broken = (han: string, tl: string): ExtendedFile => ({
      ...file,
      entries: [[0, han, [[tl, [0]]], [], null]],
    });
    expect(() => packExtended(broken('台\t灣', 'tâi'))).toThrow();
    expect(() => packExtended(broken('台', 'tâi/tai'))).toThrow();
  });
});
