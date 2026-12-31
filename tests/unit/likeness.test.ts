/** 借音字的規律：常見的對應、聲調、同一個字。只影響順序，不影響距離。 */
import { describe, expect, test } from 'vitest';
import type { QuerySyllable } from '../../src/core/distance.ts';
import { Likeness, type SoundsFile } from '../../src/core/likeness.ts';
import { Matcher } from '../../src/core/match.ts';
import { parseSyllable, type Syllable } from '../../src/core/tl.ts';

const syllable = (text: string): Syllable => {
  const parsed = parseSyllable(text, { acceptPoj: false });
  if (!parsed) throw new Error(text);
  return parsed;
};
const heard = (char: string, tone: number, initial: string, vowel: string): QuerySyllable => ({
  ...{ initial, vowel, nasal: false, coda: '', tone: null, penalty: 0 },
  heard: { char, tone },
});
const NONE: SoundsFile = { initials: {}, rimes: {} };

describe('每個音節有多合乎規律', () => {
  test('對照表裡常見的對應比沒看過的像', () => {
    const texts = ['ba1', 'ma1', 'pa1'].map(syllable);
    const { final } = new Likeness({ initials: { m: { b: 6, m: 2 } }, rimes: {} }, texts).tables(
      heard('媽', 1, 'm', 'a'),
      1,
    );
    expect(final[0]).toBeGreaterThan(final[1] ?? 0);
    expect(final[1]).toBeGreaterThan(final[2] ?? 0);
  });

  test('詞尾用本調比，詞中用變調比', () => {
    // 華語第四聲是降調，像台語的第 2 調；第 3 調在詞中會變成第 2 調
    const { inner, final } = new Likeness(NONE, ['a2', 'a3'].map(syllable)).tables(
      heard('阿', 4, '', 'a'),
      4,
    );
    expect(final[0]).toBeGreaterThan(final[1] ?? 0);
    expect(inner[1]).toBeGreaterThan(inner[0] ?? 0);
  });
});

describe('用在整詞比對', () => {
  const texts = ['ka1', 'ka3'];
  const words = [0, 1, 2].map((owner) => ({ owner, reading: 0, syllables: [owner === 2 ? 1 : 0] }));
  const syllables = texts.map(syllable);
  const matcher = new Matcher(syllables, words, new Float64Array(3), {
    likeness: new Likeness(NONE, syllables),
    han: (owner) => ['加', '嘉', '教'][owner] ?? '',
  });
  const order = (reading: QuerySyllable, options = {}) =>
    matcher.match(matcher.prepare([[reading]], true), { limit: 3, ...options });

  test('同一個字的在前，其次是聲調像的；距離不變', () => {
    const hits = order(heard('嘉', 1, 'k', 'a'));
    expect(hits.map((h) => h.owner)).toEqual([1, 0, 2]);
    expect(hits.map((h) => h.distance)).toEqual([0, 0, 0]);
  });

  test('沒有華語讀音的（拼音、注音）和切分時不看', () => {
    const { heard: _, ...plain } = heard('嘉', 1, 'k', 'a');
    expect(order(plain).map((h) => h.score)).toEqual([0, 0, 0]);
    expect(order(heard('嘉', 1, 'k', 'a'), { useLikeness: false }).map((h) => h.owner)).toEqual([0, 1, 2]);
  });
});
