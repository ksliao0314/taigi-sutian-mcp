import { describe, expect, test } from 'vitest';
import { toTraditional } from '../../src/core/simplified.ts';
import {
  asTyped,
  bigrams,
  halfWidth,
  hanKey,
  mandarinChar,
  mandarinKey,
  mandarinText,
  searchKey,
  searchText,
  unigrams,
} from '../../src/core/text.ts';

test('詞目鍵去掉註記、標點、空白並轉小寫', () => {
  expect(hanKey('一【替】')).toBe('一');
  expect(hanKey('a-lú-mih')).toBe('alúmih');
  expect(hanKey('食緊挵破碗，緊紡無好紗。')).toBe('食緊挵破碗緊紡無好紗');
  expect(hanKey('拓 ')).toBe('拓');
});

test('查詢鍵把全形與半形的英數字視為同一字，標點不動', () => {
  expect(searchKey('Ｘ光')).toBe(searchKey('x光'));
  expect(searchText('二十四Ｋ金，７分')).toBe('二十四k金，7分');
});

test('減號當成連字號；查詢鍵不受看不見的字元影響', () => {
  expect(halfWidth('pháinn\u2212sè')).toBe('pháinn-sè');
  expect(hanKey('毋\u200b通')).toBe('毋通');
});

test('看起來和 - 一樣的連字號視為同一個', () => {
  expect(halfWidth('m̄\u2011thang\u2010tsia̍h－pn̄g')).toBe('m̄-thang-tsia̍h-pn̄g');
});

test('查詢鍵把「台」與「臺」視為同一字，正規形不變', () => {
  expect(searchKey('台灣')).toBe(searchKey('臺灣'));
  expect(searchText('台中市')).toBe('臺中市');
  expect(hanKey('台灣')).toBe('台灣');
});

test('二字組不跨標點，並正確處理擴充區漢字', () => {
  expect([...bigrams('不可以、不要')]).toEqual(['不可', '可以', '不要']);
  expect([...bigrams('𪜶兜')]).toEqual(['𪜶兜']);
  expect([...bigrams('。')]).toEqual([]);
  expect([...unigrams('不要，不行')]).toEqual(['不', '要', '行']);
});

test('華語的異體字互通，只用在華語那一邊', () => {
  expect(mandarinText('濕衣服曬太陽')).toBe(mandarinText('溼衣服晒太陽'));
  expect(mandarinText('抽菸')).toBe(mandarinText('抽煙'));
  // 台語的字照原樣
  expect(searchText('溼')).not.toBe(searchText('濕'));
});

test('只在詞裡互通的字，單獨一個字時意思不同，不互通', () => {
  expect(mandarinKey('姊')).toBe('姊');
  expect(mandarinKey('姐')).toBe('姐');
  expect(mandarinKey('小姐')).toBe(mandarinKey('小姊'));
  expect(mandarinKey('溼')).toBe(mandarinKey('濕'));
});

test('顯示時換回使用者的寫法', () => {
  expect(asTyped('贊成他', mandarinText('贊成'))).toBe('贊成');
  expect(asTyped('不知道', '知道')).toBe('知道');
});

describe('簡體字', () => {
  test.each([
    ['吃饭', '吃飯'],
    ['谢谢', '謝謝'],
    ['什么', '什麼'],
    ['头发', '頭髮'],
    ['以后', '以後'],
    ['里面', '裡面'],
    ['干净', '乾淨'],
    ['面包', '麵包'],
    ['一个人', '一個人'],
    ['日历', '日曆'],
    ['没关系', '沒關係'],
    ['鼓励', '鼓勵'],
  ])('查「%s」和查「%s」相同', (simplified, traditional) => {
    expect(mandarinKey(toTraditional(simplified))).toBe(mandarinKey(traditional));
  });

  test('台語和簡體字同形的用字不動', () => {
    for (const han of ['這个', '干焦', '皇后', '體', '𪜶']) expect(toTraditional(han)).toBe(han);
  });

  test('在台語句子裡，「个」「里」不當成簡體字', () => {
    expect(['个', '里', '裏'].map(mandarinChar)).toEqual(['个', '里', '裡']);
  });
});

test('異體字的對照表接得起來：換過一次就不會再變', () => {
  for (let code = 0x3400; code < 0xa000; code++) {
    const once = mandarinText(`一${String.fromCodePoint(code)}`);
    expect(mandarinText(once)).toBe(once);
  }
});
