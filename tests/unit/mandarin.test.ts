import { expect, test } from 'vitest';
import { isDefinedAs, phrases, pieces, simpler, split } from '../../src/core/mandarin.ts';

test.each([
  ['不可以、不要。', '不要', true],
  ['日本。', '日本', true],
  ['蕈菇類。原產於中國、日本。', '日本', false],
  ['高粱，產於金門。', '金門', false],
  ['形容人很客氣。', '客氣', false],
])('釋義「%s」是不是就在說「%s」：%s', (definition, term, expected) => {
  expect(isDefinedAs(definition, term)).toBe(expected);
});

test('去掉程度副詞：問句不拆，「好不好」不是「不好」', () => {
  expect(simpler('很累')).toContain('累');
  expect(simpler('好不好')).not.toContain('不好');
  expect(simpler('真的假的')).not.toContain('假的');
  expect(simpler('真假')).not.toContain('假');
});

test('全是單字的不拆，除非有「這」「太」這種字、每個字都查得到，那是一句話', () => {
  const known = new Set(['這', '個', '太', '貴', '水', '燙', '趴', '走', '我', '甲']);
  expect(split('水太燙', known)).toEqual(['水', '太', '燙']);
  expect(split('這個太貴了', known)).toEqual(['這', '個', '太', '貴']);
  expect(split('趴趴走', known)).toEqual([]);
  expect(split('我甲意', known)).toEqual([]);
});

test('拆開來找：拼音與英文整串算一段，不拆成字母', () => {
  expect(pieces('guá m̄ tsai')).toEqual([]);
  expect(split('guá m̄ tsai', new Set(['uá', 'tsa', 'm̄']))).toEqual([]);
  expect(pieces('買3C產品')).toContain('3c產品');
  expect(pieces('買3C產品')).not.toContain('3');
  expect(split('我想唱KTV', new Set(['我', '想', '唱', 'ktv', 'k', 't', 'v']))).toEqual([
    '我',
    '想',
    '唱',
    'ktv',
  ]);
});

test.each([
  // 獨立成句的短語算
  ['不可以、不要。', ['不可以', '不要'], []],
  ['形容人很生氣的樣子。', ['很生氣'], ['人很生氣的樣子']],
  // 引號裡的詞自己算一個，引號旁邊的半句不算
  ['因為形狀像「布袋」，才有「布袋戲」之名。', ['布袋', '布袋戲'], ['才有', '之名']],
  // 括號裡是補充
  ['吃飯（書面語）。', ['吃飯'], ['書面語']],
  // 列舉裡有一段是長句的，短的那幾段只是句子的一部分
  ['臺灣、閩南、潮州等地區的民間俗文學。', [], ['臺灣', '閩南']],
  // 反過來的意思
  ['方位名。與「南」相對。', ['方位名'], ['南']],
])('釋義裡的短語：「%s」', (definition, some, none) => {
  const found = phrases(definition);
  for (const phrase of some) expect(found.has(phrase), phrase).toBe(true);
  for (const phrase of none) expect(found.has(phrase), phrase).toBe(false);
});

test('去掉說明用的字以後只剩一個字的不收；「比喻」本身是查得到的詞', () => {
  expect(phrases('比喻。').has('比喻')).toBe(true);
  expect(phrases('指頭。').has('頭')).toBe(false);
});
