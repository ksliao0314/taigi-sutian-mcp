import { describe, expect, test } from 'vitest';
import { baseDistance, type QuerySyllable, toneDistance } from '../../src/core/distance.ts';
import { Matcher, prior, type Wording } from '../../src/core/match.ts';
import { parseWord, type Syllable } from '../../src/core/tl.ts';

const syllable = (tl: string): Syllable => {
  const [first, ...rest] = parseWord(tl, { acceptPoj: false }) ?? [];
  if (!first || rest.length > 0) throw new Error(tl);
  return first;
};
const query = (tl: string, toned = false): QuerySyllable => {
  const s = syllable(tl);
  return { ...s, tone: toned ? s.tone : null, penalty: 0 };
};

describe('音節距離', () => {
  test.each([
    // [查詢, 辭典, 拼音路徑, 漢字路徑]
    ['thang', 'thang', 0, 0],
    ['tang', 'thang', 0.3, 0.3],
    ['ma', 'ba', 0.25, 0.15],
    ['a', 'gua', 0.95, 0.65],
    ['lo', 'loo', 0.15, 0.15],
    ['ka', 'kap', 0.35, 0.1],
    ['ka', 'kah', 0.15, 0.1],
    ['kat', 'kap', 0.25, 0.25],
    ['kan', 'kam', 0.25, 0.1],
    ['kang', 'kam', 0.25, 0.25],
    ['ka', 'kam', 0.6, 0.6],
    ['kan', 'kat', 0.8, 0.8],
    // 鼻化韻寫成鼻音尾
    ['kan', 'kann', 0.25, 0.25],
    ['ka', 'kann', 0.15, 0.1],
    // 成音節鼻音
    ['thang', 'thng', 0.3, 0.3],
    ['mu', 'm', 0.3, 0.3],
    ['ka', 'm', 2.2, 2.2],
  ])('%s ↔ %s', (q, t, romanization, mandarin) => {
    expect(baseDistance(query(q), syllable(t), false)).toBeCloseTo(romanization, 10);
    expect(baseDistance(query(q), syllable(t), true)).toBeCloseTo(mandarin, 10);
  });

  test('聲調：相同 0；不在詞尾而剛好是變調 0.05；其他 0.12；沒標調不計', () => {
    // 1 調變 7 調：先生 sian-sinn 的 sian 聽起來像 siān
    expect(toneDistance(7, syllable('sian'), false)).toBe(0.05);
    expect(toneDistance(7, syllable('sian'), true)).toBe(0.12);
    expect(toneDistance(1, syllable('sian'), false)).toBe(0);
    expect(toneDistance(null, syllable('sian'), false)).toBe(0);
    // 5 調變 7 或 3 調；入聲依韻尾而不同
    expect([7, 3, 2].map((t) => toneDistance(t as 7 | 3 | 2, syllable('lâng'), false))).toEqual([
      0.05, 0.05, 0.12,
    ]);
    expect(toneDistance(8, syllable('kap'), false)).toBe(0.05);
    expect(toneDistance(2, syllable('kah'), false)).toBe(0.05);
    expect(toneDistance(4, syllable('tsa̍p'), false)).toBe(0.05);
    expect(toneDistance(3, syllable('tsia̍h'), false)).toBe(0.05);
  });
});

describe('整詞比對與切分', () => {
  const texts = ['lí hó', 'lí', 'hó', 'm̄ thang', 'm̄', 'pháinn sè', 'pháinn sè miā'];
  const syllables = [...new Set(texts.flatMap((t) => t.split(' ')))];
  const words = texts.map((text, owner) => ({
    owner,
    reading: 0,
    syllables: text.split(' ').map((s) => syllables.indexOf(s)),
  }));
  const matcher = new Matcher(syllables.map(syllable), words, new Float64Array(texts.length));
  const prepare = (...tls: string[]) =>
    matcher.prepare(
      tls.map((tl) => [query(tl)]),
      false,
    );
  const found = (tls: string[], options = {}) =>
    matcher.match(prepare(...tls), { limit: 10, ...options }).map((h) => [texts[h.owner], h.distance]);

  test('依距離排序，取每音節平均', () => {
    expect(found(['m', 'tang'], { allowLengthDifference: false })).toEqual([['m̄ thang', 0.15]]);
  });

  test('音節數差一時用對齊，多出的音節代價 1', () => {
    expect(found(['phainn', 'se'])).toEqual([
      ['pháinn sè', 0],
      ['pháinn sè miā', 0.3333],
    ]);
    expect(found(['phainn', 'se', 'mia'])).toEqual([
      ['pháinn sè miā', 0],
      ['pháinn sè', 0.3333],
    ]);
  });

  test('單音節查詢不比對兩個音節的詞；距離超過上限的不回', () => {
    expect(found(['li'])).toEqual([['lí', 0]]);
    expect(found(['gua'])).toEqual([]);
  });

  test('near：音節數相同、距離總和在上限內的都回，與整詞比對的距離一致', () => {
    const near = (tls: string[], limit: number) =>
      matcher
        .near(
          tls.flatMap((tl) => matcher.table([{ ...query(tl), tone: null }]) ?? []),
          limit,
        )
        .map((n) => [texts[n.owner], Math.round(n.distance * 1e4) / 1e4]);
    expect(near(['m', 'tang'], 0.31)).toEqual([['m̄ thang', 0.3]]);
    expect(near(['m', 'tang'], 0.29)).toEqual([]);
    expect(near(['phainn', 'se'], 0)).toEqual([['pháinn sè', 0]]);
    expect(near(['li', 'ho', 'm', 'thang'], 9)).toEqual([]);
  });

  test('table：一個字有幾個讀音時，每個音節取最近的那個讀音；沒有讀音是 null', () => {
    const read = (...tls: string[]) => matcher.table(tls.map((tl) => ({ ...query(tl), tone: null })));
    const [li, ho, both] = [read('li'), read('ho'), read('li', 'ho')];
    expect(both).toEqual(li?.map((d, i) => Math.min(d, ho?.[i] ?? d)));
    expect(both).not.toEqual(li);
    expect(read()).toBeNull();
  });

  test('加分只影響排序，不影響回報的距離', () => {
    const [first] = matcher.match(prepare('li', 'ho'), {
      limit: 1,
      bonus: (owner) => (owner === 0 ? 0.25 : 0),
    });
    expect(first).toMatchObject({ owner: 0, distance: 0, score: -0.25 });
  });

  test('切分：能整詞比對的不拆開，切不出來回 null', () => {
    const cut = (...tls: string[]) =>
      matcher
        .segment(prepare(...tls), { limit: 5 })
        ?.map((c) => [c.syllables, texts[c.hits[0]?.owner ?? -1]]);
    expect(cut('m', 'thang', 'phainn', 'se')).toEqual([
      [2, 'm̄ thang'],
      [2, 'pháinn sè'],
    ]);
    expect(cut('li', 'm')).toEqual([
      [1, 'lí'],
      [1, 'm̄'],
    ]);
    expect(matcher.segment(prepare('gua', 'm'), { limit: 5 })).toBeNull();
  });

  test('切分時給了詞的常用程度與相鄰的依據：照它們選，聲音一樣近也分得出來', () => {
    const at = (tl: string) => texts.indexOf(tl);
    const first = (wording: Wording) =>
      matcher
        .segment(prepare('li', 'm'), { limit: 5, mustSplit: true, wording })
        ?.map((c) => texts[c.hits[0]?.owner ?? -1]);
    const plain = { rarity: () => 1, joined: () => 0 };
    expect(first(plain)).toEqual(['lí', 'm̄']);
    // 只有這兩個詞接在一起過
    const [left, right] = [at('lí'), at('m̄')];
    expect(first({ ...plain, joined: (a, b) => (a === left && b === right ? 9 : -2) })).toEqual(['lí', 'm̄']);
    expect(matcher.segment(prepare('gua', 'm'), { limit: 5, wording: plain })).toBeNull();
    // 整串當一個詞也在比較之列，很少見又沒有依據就不切開
    const cut = matcher.segment(prepare('m', 'thang'), { limit: 5, wording: plain });
    expect(cut?.map((c) => c.syllables)).toEqual([2]);
  });
});

test('常用度加分上限 0.3，詞目類型每級加 0.01', () => {
  expect(prior(0, 0)).toBeCloseTo(0);
  expect(prior(1, 2)).toBeCloseTo(-0.02);
  expect(prior(1e9, 0)).toBeCloseTo(-0.3);
});
