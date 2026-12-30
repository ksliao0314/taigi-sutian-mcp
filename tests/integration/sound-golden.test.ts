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

describe('拼音', () => {
  const ranks = new Map<string, number[]>();
  for (const c of readGolden<{ q: string; kind: string; expect: Expected }>('sound_match.tl.jsonl')) {
    const hits = matcher.match(matcher.prepare(romanized(c.q), false), { limit: 10 });
    ranks.set(c.kind, [...(ranks.get(c.kind) ?? []), rankOf(lexicon, hits, c.expect)]);
  }

  test.each([
    ['exact', 1, 91],
    ['exact', 5, 98],
    ['toneless', 5, 97],
    ['toneless', 10, 99],
    ['degraded', 10, 95],
  ])('%s：前 %i 名 ≥ %i%%', (kind, k, threshold) => {
    const list = ranks.get(kind) ?? [];
    expect(list).toHaveLength(155);
    expect(topRate(list, k)).toBeGreaterThanOrEqual(threshold);
  });
});

describe('漢字（華語諧音）', () => {
  const cases = readGolden<{ q: string; expect: Expected[] }>('sound_match.hanzi.jsonl').map((c) => ({
    ...c,
    query: matcher.prepare(
      [...c.q].map((char) => hanzi.read(char)),
      true,
    ),
  }));

  test('單一詞：前 1 名 ≥ 74%，前 5 名 ≥ 87%', () => {
    const ranks = cases.flatMap(({ query, expect: [only, ...rest] }) =>
      only && rest.length === 0 ? [rankOf(lexicon, matcher.match(query, { limit: 10 }), only)] : [],
    );
    expect(ranks).toHaveLength(102);
    expect(topRate(ranks, 1)).toBeGreaterThanOrEqual(74);
    expect(topRate(ranks, 5)).toBeGreaterThanOrEqual(87);
  });

  test('多詞切分：切點正確 ≥ 72%', () => {
    const multi = cases.filter((c) => c.expect.length > 1);
    expect(multi).toHaveLength(33);
    let boundaries = 0;
    let allInTopFive = 0;
    for (const { query, expect: words } of multi) {
      const chunks = matcher.segment(query, { limit: 5 }) ?? [];
      const correct =
        chunks.length === words.length &&
        words.every((w, i) => chunks[i]?.syllables === w.tl.split(/-+/).length);
      if (!correct) continue;
      boundaries++;
      if (words.every((w, i) => rankOf(lexicon, chunks[i]?.hits ?? [], w) <= 5)) allInTopFive++;
    }
    expect((100 * boundaries) / multi.length).toBeGreaterThanOrEqual(72);
    // 沒有門檻，只記錄：基線 28 題中 8 題（28.6%）
    expect(allInTopFive).toBeGreaterThanOrEqual(8);
  });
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
