/**
 * 以音找字題庫（docs/08-testing.md 第 3 節）。量的是比對演算法本身，不經過俗寫對照表。
 * 門檻不可調降；數字有變動時更新 docs/04-matching.md 第 6 節。
 */
import { describe, expect, test } from 'vitest';
import { Lexicon, type LexiconFile } from '../../src/core/lexicon.ts';
import { readSoundInput, soundMatch } from '../../src/core/sound.ts';
import { type Expected, rankOf, readGolden, romanized, topRate } from '../support/golden.ts';
import { loadLexicon, readBuilt } from '../support/lexicon.ts';

const lexicon = loadLexicon();
const { matcher, hanzi } = lexicon;

interface Bank {
  name: string;
  file: string;
  /** 題數：拼音每種寫法、漢字單一詞、漢字多詞 */
  sizes: { tl: number; single: number; multi: number };
  /** 拼音：[寫法, 前幾名, 百分比] */
  tl: [kind: string, k: number, rate: number][];
  /** 單一詞：[前幾名, 百分比] */
  single: [k: number, rate: number][];
  /** 切點正確的百分比；每段前五名都有正解的題數 */
  multi: { boundaries: number; allInTopFive: number };
}

const BANKS: Bank[] = [
  {
    // 門檻是照這一組訂的，題目固定
    name: '原題庫',
    file: 'sound_match',
    sizes: { tl: 163, single: 105, multi: 33 },
    tl: [
      ['exact', 1, 91],
      ['exact', 5, 98],
      ['toneless', 5, 97],
      ['toneless', 10, 99],
      ['degraded', 10, 95],
    ],
    single: [
      [1, 74],
      [5, 87],
    ],
    multi: { boundaries: 72, allInTopFive: 8 },
  },
  {
    // 對照表第 207 到 480 列，多半更難猜（黑輪、雞掰）。沒有門檻，記錄基線，只防退步；題目固定
    name: '後來加進對照表的列',
    file: 'sound_match_more',
    sizes: { tl: 157, single: 123, multi: 88 },
    tl: [
      ['exact', 1, 91],
      ['exact', 5, 99],
      ['toneless', 5, 96],
      ['toneless', 10, 99],
      ['degraded', 10, 98],
    ],
    single: [
      [1, 73],
      [5, 85],
    ],
    multi: { boundaries: 62, allInTopFive: 22 },
  },
];

describe.each(BANKS)('$name：拼音', ({ file, sizes, tl }) => {
  const ranks = new Map<string, number[]>();
  for (const c of readGolden<{ q: string; kind: string; expect: Expected }>(`${file}.tl.jsonl`)) {
    const hits = matcher.match(matcher.prepare(romanized(c.q), false), { limit: 10 });
    ranks.set(c.kind, [...(ranks.get(c.kind) ?? []), rankOf(lexicon, hits, c.expect)]);
  }

  test.each(tl)('%s：前 %i 名 ≥ %i%%', (kind, k, threshold) => {
    const list = ranks.get(kind) ?? [];
    expect(list).toHaveLength(sizes.tl);
    expect(topRate(list, k)).toBeGreaterThanOrEqual(threshold);
  });
});

describe.each(BANKS)('$name：漢字（華語諧音）', ({ file, sizes, single, multi }) => {
  const cases = readGolden<{ q: string; expect: Expected[] }>(`${file}.hanzi.jsonl`).map((c) => ({
    ...c,
    query: matcher.prepare(
      [...c.q].map((char) => hanzi.read(char)),
      true,
    ),
  }));

  test('單一詞', () => {
    const ranks = cases.flatMap(({ query, expect: [only, ...rest] }) =>
      only && rest.length === 0 ? [rankOf(lexicon, matcher.match(query, { limit: 10 }), only)] : [],
    );
    expect(ranks).toHaveLength(sizes.single);
    for (const [k, threshold] of single) {
      expect(topRate(ranks, k), `前 ${k} 名`).toBeGreaterThanOrEqual(threshold);
    }
  });

  test('多詞切分', () => {
    const several = cases.filter((c) => c.expect.length > 1);
    expect(several).toHaveLength(sizes.multi);
    let boundaries = 0;
    let allInTopFive = 0;
    for (const { query, expect: words } of several) {
      const chunks = matcher.segment(query, { limit: 5 }) ?? [];
      const correct =
        chunks.length === words.length &&
        words.every((w, i) => chunks[i]?.syllables === w.tl.split(/-+/).length);
      if (!correct) continue;
      boundaries++;
      if (words.every((w, i) => rankOf(lexicon, chunks[i]?.hits ?? [], w) <= 5)) allInTopFive++;
    }
    expect((100 * boundaries) / several.length).toBeGreaterThanOrEqual(multi.boundaries);
    // 沒有門檻，只記錄基線
    expect(allInTopFive).toBeGreaterThanOrEqual(multi.allInTopFive);
  });
});

/** 對照表第 481 列起。題數少、又會一直增加，百分比沒有意義，只記錄每一題的名次 */
test('最近加進對照表的列：名次', () => {
  const tl = readGolden<{ q: string; kind: string; expect: Expected }>('sound_match_new.tl.jsonl')
    .filter((c) => c.kind === 'exact')
    .map((c) => {
      const hits = matcher.match(matcher.prepare(romanized(c.q), false), { limit: 10 });
      return [c.expect.han, rankOf(lexicon, hits, c.expect)];
    });
  // 「𢼌」只有一個音節，同音的字太多，排不進前十
  expect(Object.fromEntries(tl)).toEqual({
    死好: 1,
    刺耙耙: 1,
    刺查某: 1,
    摃: 4,
    盼仔: 1,
    𢼌: Number.POSITIVE_INFINITY,
    頭: 1,
  });
  const hanziRanks = readGolden<{ q: string; expect: Expected[] }>('sound_match_new.hanzi.jsonl').flatMap(
    ({ q, expect: [only, ...rest] }) => {
      const query = matcher.prepare(
        [...q].map((char) => hanzi.read(char)),
        true,
      );
      return only && rest.length === 0
        ? [[q, rankOf(lexicon, matcher.match(query, { limit: 10 }), only)]]
        : [];
    },
  );
  expect(Object.fromEntries(hanziRanks)).toEqual({ 夕鶴: 2, 恰北北: 1, 恰查某: 1 });
});

/** 提示由人工撰寫，寫的是使用者會說的意思，不是照抄辭典的對應華語。 */
describe('意思提示的效果', () => {
  const cases = readGolden<{ q: string; expect: Expected[] }>('sound_match.hanzi.jsonl');
  const hints = new Map(
    readGolden<{ q: string; hint: string }>('sound_match.hints.jsonl').map((h) => [h.q, h.hint]),
  );
  // 只量聲音比對：把對照表拿掉
  const withoutTable = new Lexicon(
    { ...readBuilt<LexiconFile>('lexicon.json'), variants: [] },
    readBuilt('hanzi-pinyin.json'),
  );
  const run = (q: string, hint: string) => {
    const input = readSoundInput(lexicon, q);
    if (!('text' in input)) throw new Error(q);
    return soundMatch(withoutTable, input, { limit: 10, hint, segment: true });
  };

  test('單一詞的前 1 名：沒有提示約 75%，有提示 ≥ 85%', () => {
    const single = cases.filter((c) => c.expect.length === 1);
    const ranks = (hinted: boolean) =>
      single.map((c) =>
        rankOf(lexicon, run(c.q, hinted ? (hints.get(c.q) ?? '') : '').candidates, c.expect[0] as Expected),
      );
    expect(topRate(ranks(true), 1)).toBeGreaterThanOrEqual(85);
    expect(topRate(ranks(true), 1)).toBeGreaterThan(topRate(ranks(false), 1) + 10);
  });
});
