/**
 * 整詞比對為了快，做了三件事：聲母與韻母的距離分開算、加到一半就超過門檻的不再往下加、
 * 音節數差一的先算下限（docs/04-matching.md 第 4 節）。這裡照規格最直接的寫法全部算一遍，
 * 兩邊的結果必須一樣，連門檻邊上的也一樣。
 * 單字借音用的 near 另外記下「哪幾組的第一個音節夠近」，同樣和逐一算完的比。
 */
import { describe, expect, test } from 'vitest';
import { baseDistance, type QuerySyllable, toneDistance } from '../../src/core/distance.ts';
import type { LexiconFile } from '../../src/core/lexicon.ts';
import { prior } from '../../src/core/match.ts';
import { readSoundInput } from '../../src/core/sound.ts';
import { readGolden } from '../support/golden.ts';
import { loadLexicon, readBuilt } from '../support/lexicon.ts';

const lexicon = loadLexicon();
const { matcher, syllables, hanzi } = lexicon;
const { entries } = readBuilt<LexiconFile>('lexicon.json');
const EVERYTHING = 1_000_000;
const round = (x: number) => Math.round(x * 1e4) / 1e4;

/** 不做任何省略：每個詞的每個讀法都照算式算完 */
function plainly(query: readonly (readonly QuerySyllable[])[], mandarin: boolean, maxDistance: number) {
  const n = query.length;
  const cost = (final: boolean) =>
    query.map((options) =>
      syllables.map((t) =>
        options.reduce(
          (best, q) => Math.min(best, baseDistance(q, t, mandarin) + toneDistance(q.tone, t, final)),
          Number.POSITIVE_INFINITY,
        ),
      ),
    );
  const [inner, final] = [cost(false), cost(true)];
  const at = (i: number, j: number, ids: readonly number[]) =>
    (j === ids.length - 1 ? final : inner)[i]?.[ids[j] ?? -1] ?? Number.NaN;
  const total = (ids: readonly number[]) => {
    if (ids.length === n) return ids.reduce((sum, _, i) => sum + at(i, i, ids), 0);
    let previous = Array.from({ length: ids.length + 1 }, (_, j) => j);
    for (let i = 0; i < n; i++) {
      const current = [i + 1];
      for (let j = 1; j <= ids.length; j++) {
        current[j] = Math.min(
          (previous[j - 1] ?? 0) + at(i, j - 1, ids),
          (previous[j] ?? 0) + 1,
          (current[j - 1] ?? 0) + 1,
        );
      }
      previous = current;
    }
    return previous[ids.length] ?? Number.NaN;
  };
  const best = new Map<number, { owner: number; distance: number; score: number }>();
  for (const length of n >= 2 ? [n, n - 1, n + 1] : [n]) {
    entries.forEach(([, , type, freq, , readings], owner) => {
      for (const [, , , , ids] of readings) {
        if (ids.length !== length) continue;
        const distance = total(ids) / Math.max(n, length);
        if (distance > maxDistance) continue;
        const score = distance + prior(freq, type);
        if (score < (best.get(owner)?.score ?? Number.POSITIVE_INFINITY))
          best.set(owner, { owner, distance, score });
      }
    });
  }
  return [...best.values()]
    .map((hit) => ({ owner: hit.owner, distance: round(hit.distance), score: round(hit.score) }))
    .sort((a, b) => a.score - b.score || a.owner - b.owner);
}

const written = [
  ...readGolden<{ q: string }>('sound_match.hanzi.jsonl').slice(0, 30),
  ...readGolden<{ q: string }>('sound_match_more.hanzi.jsonl').slice(0, 15),
  ...readGolden<{ q: string }>('sound_match.tl.jsonl').slice(0, 30),
].map(({ q }) => q);
// 四個音節以上：門檻到 3，音節數差一的不能只看下限
const longer = ['你好毋通', '食飽未啦', '阮欲來去矣', '今仔日天氣真好', 'tsia̍h-pá-buē', 'gua beh lai khi'];

describe('整詞比對和逐一算完的結果相同', () => {
  test.each([0.6, 0.35, 0.1])('距離上限 %d', (maxDistance) => {
    let compared = 0;
    for (const q of new Set([...written, ...longer])) {
      const input = readSoundInput(lexicon, q);
      if (!('syllables' in input) || !input.syllables) continue;
      const mandarin = input.type === 'hanzi';
      const got = matcher
        .match(matcher.prepare(input.syllables, mandarin), {
          limit: EVERYTHING,
          maxDistance,
          useLikeness: false,
        })
        .map(({ owner, distance, score }) => ({ owner, distance, score }));
      expect(got, q).toEqual(plainly(input.syllables, mandarin, maxDistance));
      compared += got.length;
    }
    // 真的比到東西：上限 0.6 時每個查詢平均有幾百個候選
    expect(compared).toBeGreaterThan(maxDistance >= 0.6 ? 10_000 : 50);
  });
});

describe('near 和逐一算完的結果相同', () => {
  /** 每個字的讀音都不看聲調，每個位置取最近的讀音，音節數相同的讀法全部算完 */
  function plainlyNear(chars: readonly string[], limit: number) {
    const cost = chars.map((char) =>
      syllables.map((t) =>
        hanzi
          .read(char, false)
          .reduce(
            (best, q) => Math.min(best, baseDistance({ ...q, tone: null }, t, true)),
            Number.POSITIVE_INFINITY,
          ),
      ),
    );
    return entries.flatMap(([, , , , , readings], owner) =>
      readings.flatMap(([, , , , ids], reading) => {
        if (ids.length !== chars.length) return [];
        const distance = ids.reduce((sum, id, i) => sum + (cost[i]?.[id] ?? Number.NaN), 0);
        return distance <= limit ? [{ owner, reading, distance: round(distance) }] : [];
      }),
    );
  }
  const byWord = (a: { owner: number; reading: number }, b: { owner: number; reading: number }) =>
    a.owner - b.owner || a.reading - b.reading;

  // 同一組距離表先嚴後寬再嚴：記下來的那幾組不能讓寬的少找，也不能讓嚴的多找。3 是寬到不值得記的情形
  test.each(['拍謝', '母湯', '金罵', '雄雄', '緣投', '水啦', '歹勢啦', '毋通按呢'])('%s', (text) => {
    const chars = [...text];
    const tables = chars.map((char) => matcher.table(hanzi.read(char, false)));
    expect(tables).not.toContain(null);
    let found = 0;
    for (const limit of [0.1, 0.45, 0.2, 3, 0.45, 0]) {
      const got = matcher
        .near(tables as Float64Array[], limit)
        .map(({ owner, reading, distance }) => ({ owner, reading, distance: round(distance) }));
      expect(got.sort(byWord), `${text} ${limit}`).toEqual(plainlyNear(chars, limit).sort(byWord));
      found += got.length;
    }
    expect(found).toBeGreaterThan(0);
  });
});
