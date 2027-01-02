/** 查詢裡不是要查的字：問句的外殼、附上的拼音、括號裡的意思。docs/05-tools.md「查詢的寫法」 */
import { describe, expect, test } from 'vitest';
import { plainWord, sameReading, separateWords, unwrapQuestion } from '../../src/core/query.ts';
import { parseWord } from '../../src/core/tl.ts';

describe('問句的外殼', () => {
  test.each([
    ['不可以台語怎麼說', '不可以'],
    ['不可以 台語怎麼說？', '不可以'],
    ['「不可以」的台語怎麼說', '不可以'],
    ['不可以的台語', '不可以'],
    ['不可以用臺語怎麼講', '不可以'],
    ['台語怎麼說謝謝', '謝謝'],
    ['請問台語怎麼說謝謝', '謝謝'],
    ['怎麼用台語說謝謝', '謝謝'],
    ['台語：謝謝', '謝謝'],
    ['台語的「謝謝」', '謝謝'],
    ['台語的「謝謝」怎麼說', '謝謝'],
    ['台語「謝謝」是什麼', '謝謝'],
    ['請問謝謝台語怎麼講', '謝謝'],
    ['請問一下，謝謝的台語怎麼說？', '謝謝'],
    ['謝謝要怎麼用台語說', '謝謝'],
    ['「謝謝」這個詞台語怎麼說', '謝謝'],
    ['謝謝 台語', '謝謝'],
    ['台語 謝謝', '謝謝'],
  ])('%s → %s', (query, word) => expect(unwrapQuestion(query)).toBe(word));

  test.each([
    '我愛臺語',
    '台語',
    '台語怎麼說',
    '這個字怎麼寫',
    '怎麼說',
    '說台語',
    '台語歌',
    '請問你要去哪裡',
    '台語歌怎麼唱',
    '學台語',
  ])('「%s」照原樣', (query) => expect(unwrapQuestion(query)).toBe(query));
});

describe('只查裡面的詞', () => {
  test.each([
    ['毋通（m̄-thang）', '毋通', 'm̄-thang'],
    ['毋通 m7-thang1', '毋通', 'm7-thang1'],
    ['m̄-thang（毋通）', '毋通', 'm̄-thang'],
    ['毋通怎麼唸？', '毋通', ''],
    ['毋通是什麼意思', '毋通', ''],
    ['飯怎麼唸', '飯', ''],
    ['毋通怎麼說', '毋通', ''],
    ['台語毋通怎麼唸', '毋通', ''],
    ['台語的毋通是什麼意思', '毋通', ''],
    ['「毋通」這個詞怎麼唸', '毋通', ''],
    ['毋通這個詞是什麼意思', '毋通', ''],
    ['毋通的意思', '毋通', ''],
  ])('%s', (query, han, written) => expect(plainWord(query)).toMatchObject({ han, written }));

  test('中間只有空白、只有一個字的，也可能是漢羅', () => {
    expect(plainWord('代 tsì')).toMatchObject({ han: '代', sure: false });
    expect(plainWord('毋通 m̄-thang')).toMatchObject({ sure: true });
  });

  test.each([
    '毋通',
    '你的意思',
    '去 tshī-tiûnn',
    '你食飽未？',
    'A賽',
    '食飯 abc xyz',
    '怎麼唸',
    '這是什麼意思',
    'm̄-thang',
  ])('「%s」看不出來', (query) => expect(plainWord(query)).toBeNull());

  test('附的拼音：有標調的連聲調一起比', () => {
    const read = (tl: string) => parseWord(tl, { acceptPoj: true }) ?? [];
    expect(sameReading(read('m̄-thang'), 'm̄-thang', true)).toBe(true);
    expect(sameReading(read('m-thang'), 'm̄-thang', true)).toBe(false);
    expect(sameReading(read('m-thang'), 'm̄-thang', false)).toBe(true);
    expect(sameReading(read('chia̍h-pn̄g'), 'tsia̍h-pn̄g', true)).toBe(true);
    expect(sameReading(read('thang'), 'm̄-thang', false)).toBe(false);
  });
});

describe('以音找字一次送好幾個', () => {
  test.each([
    ['母湯、拍謝', ['母湯', '拍謝'], ''],
    ['母湯 拍謝', ['母湯', '拍謝'], ''],
    ['m thang, phai se', ['m thang', 'phai se'], ''],
    ['母 湯', ['母 湯'], ''],
    ['毋通 m̄-thang', ['毋通'], ''],
    ['食飽 beh khì', ['食飽 beh khì'], ''],
    ['青筍筍、郎', ['青筍筍', '郎'], ''],
    ['m thang', ['m thang'], ''],
    ['母湯（不可以）', ['母湯'], '不可以'],
    ['母湯（bu thong）', ['母湯'], ''],
    ['母湯是什麼意思', ['母湯'], ''],
  ])('%s', (query, words, hint) => expect(separateWords(query)).toEqual({ words, hint }));
});
