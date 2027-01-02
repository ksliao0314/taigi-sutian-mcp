import { expect, test } from 'vitest';
import { LongestMatch } from '../../src/core/longest.ts';

/** 不走捷徑的做法：以這個字開頭的詞有哪些長度，由長到短，每一種都把字接起來查 */
function plainly(words: ReadonlySet<string>, chars: readonly string[], at: number): number[] {
  const lengths = new Set<number>();
  for (const word of words) {
    const [first] = word;
    if (first !== undefined && first === chars[at]) lengths.add([...word].length);
  }
  return [...lengths]
    .sort((a, b) => b - a)
    .filter((length) => at + length <= chars.length && words.has(chars.slice(at, at + length).join('')));
}

test('從某個位置起找收錄的詞，長的優先', () => {
  const known = new LongestMatch(new Set(['下雨', '下雨天', '下', '雨']));
  const chars = [...'明天下雨天冷'];
  expect(known.at(chars, 2)).toBe(3);
  expect([...known.lengths(chars, 2)]).toEqual([3, 2, 1]);
  expect(known.at(chars, 3)).toBe(1);
  expect(known.at(chars, 0)).toBe(0);
  expect(known.at(chars, 9)).toBe(0);
  expect([...known.lengths(chars, 0)]).toEqual([]);
});

test('可以再加條件：不符合的長度跳過，往短的找', () => {
  const known = new LongestMatch(new Set(['下雨', '下雨天', '下']));
  const chars = [...'下雨天'];
  expect(known.at(chars, 0, (end) => end !== 3)).toBe(2);
  expect(known.at(chars, 0, () => false)).toBe(0);
});

test('有沒有兩個字以上的詞以這兩個字開頭', () => {
  const known = new LongestMatch(new Set(['下雨天', '雨']));
  expect(known.begins('下', '雨')).toBe(true);
  expect(known.begins('雨', '天')).toBe(false);
  expect(known.begins('下', undefined)).toBe(false);
});

test('罕用字佔兩個編碼單位，仍然算一個字', () => {
  const known = new LongestMatch(new Set(['𠮷野', '野𠮷家', '𠮷']));
  expect(known.at([...'𠮷野家'], 0)).toBe(2);
  expect(known.at([...'野𠮷家'], 0)).toBe(3);
  expect([...known.lengths([...'𠮷野'], 0)]).toEqual([2, 1]);
});

test('字幕的標記把一個罕用字切成兩格時，和不走捷徑的做法一樣', () => {
  const words = new Set(['\uD840x', '\u{20000}']);
  const known = new LongestMatch(words);
  const chars = ['\uD840', '\uDC00'];
  expect(known.at(chars, 0)).toBe(2);
  expect([...known.lengths(chars, 0)]).toEqual(plainly(words, chars, 0));
});

test('先看第二個字的捷徑不改變結果：隨機的詞表與輸入，和不走捷徑的做法逐一比', () => {
  // 固定種子的亂數，每次跑的輸入都一樣
  let state = 20270101;
  const random = () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const pick = (list: readonly string[]) => list[Math.floor(random() * list.length)] ?? '';
  // 常用的幾個字讓詞和輸入對得上；另外摻罕用字、半個罕用字、組合符號
  const common = ['甲', '乙', '丙', '𠮷', 'a'];
  const rare = ['丁', '𡳞', '\uD840', '\uDC00', 'ê', '\u0301'];
  const char = () => (random() < 0.85 ? pick(common) : pick(rare));
  let found = 0;
  for (let round = 0; round < 4000; round++) {
    const words = new Set<string>();
    for (let w = 1 + Math.floor(random() * 12); w > 0; w--) {
      words.add(Array.from({ length: 1 + Math.floor(random() * 4) }, char).join(''));
    }
    const known = new LongestMatch(words);
    // 像真的文字：多半是詞表裡的詞接起來（一格一個字），中間摻別的字，偶爾有空的格子或一格兩個字
    const list = [...words];
    const chars: string[] = [];
    for (let parts = Math.floor(random() * 5); parts > 0; parts--) {
      const kind = random();
      if (kind < 0.6) chars.push(...pick(list));
      else if (kind < 0.88) chars.push(char());
      else chars.push(kind < 0.94 ? '' : char() + char());
    }
    for (let at = 0; at <= chars.length; at++) {
      const expected = plainly(words, chars, at);
      found += expected.filter((length) => length >= 2).length;
      expect([...known.lengths(chars, at)], JSON.stringify([[...words], chars, at])).toEqual(expected);
      expect(known.at(chars, at)).toBe(expected[0] ?? 0);
      const even = (end: number) => end % 2 === 0;
      expect(known.at(chars, at, even)).toBe(expected.find((length) => even(at + length)) ?? 0);
    }
  }
  // 要真的比到東西：兩個字以上、查得到的要夠多（目前 3,992 個），捷徑才有被用到
  expect(found).toBeGreaterThan(3000);
});

test('收不收以當下的 has 為準：建好之後拿掉的詞（成績單逐列拿掉對照表）不會再比到', () => {
  const words = new Set(['甲', '甲乙']);
  const without = (removed: string) =>
    new LongestMatch({ keys: () => words.keys(), has: (word) => word !== removed && words.has(word) });
  expect(without('甲').at(['甲', '丙'], 0)).toBe(0);
  expect(without('甲').at(['甲', '乙'], 0)).toBe(2);
  expect(without('甲乙').at(['甲', '乙'], 0)).toBe(1);
  expect([...without('甲').lengths(['甲', '丙'], 0)]).toEqual([]);
});
