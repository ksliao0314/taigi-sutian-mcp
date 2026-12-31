import { describe, expect, test } from 'vitest';
import { HanziReader, pinyinToTaigi } from '../../src/core/hanzi.ts';

/** 讀法寫成「聲母+母音+韻尾」，備選讀法加上星號 */
const spell = (pinyin: string) =>
  pinyinToTaigi(pinyin).map(
    ({ initial, vowel, coda, penalty }) => `${initial}${vowel}${coda}${penalty ? '*' : ''}`,
  );

describe('華語拼音 → 近似的台語讀法', () => {
  test.each([
    ['mu', ['mu']],
    ['tang', ['thang']],
    // ㄣ、ㄥ 另試成音節的 ng
    ['zhen', ['tsun', 'tsng*']],
    ['deng', ['ting', 'tng*']],
    ['fa', ['hua']],
    ['feng', ['hong']],
    ['nv', ['nu']],
    ['lve', ['lue']],
    // 唇音後的 eng 另試 ong
    ['peng', ['phing', 'phong*', 'phng*']],
    // w- 另試 g-、b-
    ['wo', ['o', 'go*', 'bo*', 'bo*']],
    ['wei', ['ui', 'gui*', 'bi*', 'bui*']],
    ['wan', ['uan', 'guan*', 'ban*', 'buan*']],
    // y- 另試 g-
    ['yue', ['ue', 'gue*']],
    ['yin', ['in', 'gin*']],
    // j q x 另試舌根音
    ['jin', ['tsin', 'kin*']],
    ['qi', ['tshi', 'khi*']],
    ['ju', ['tsu', 'ku*']],
    // ㄜ 另試 e
    ['ke', ['kho', 'khe*']],
  ])('%s', (pinyin, expected) => {
    expect(spell(pinyin)).toEqual(expected);
  });

  test('不成音節的拼音沒有讀法', () => {
    for (const pinyin of ['', 'm', 'ng', 'hng', 'ê', 'xyz']) expect(pinyinToTaigi(pinyin)).toEqual([]);
  });
});

describe('一個字的候選讀法', () => {
  const zhen = { initial: 't', vowel: 'i', nasal: false, coda: 'n', tone: 7, neutral: false } as const;
  const reader = new HanziReader([{ zhen4: '陣', le: '了' }, { liao: '了' }], (c) =>
    c === '陣' ? [zhen] : [],
  );

  test('同時收華語借音與這個字本身的台語讀音，都不計聲調', () => {
    const heard = { char: '陣', tone: 4 };
    expect(reader.read('陣')).toEqual([
      { initial: 'ts', vowel: 'u', nasal: false, coda: 'n', tone: null, penalty: 0, heard },
      { initial: 'ts', vowel: 'ng', nasal: false, coda: '', tone: null, penalty: 0.05 },
      { initial: 't', vowel: 'i', nasal: false, coda: 'n', tone: null, penalty: 0 },
    ]);
  });

  test('多音字的第二個讀音加價 0.05', () => {
    expect(reader.read('了').map((q) => [q.vowel, q.penalty])).toEqual([
      ['o', 0],
      ['e', 0.05],
      ['iau', 0.05],
    ]);
  });

  test('查不到的字沒有讀法', () => {
    expect(reader.read('㐂')).toEqual([]);
  });
});
