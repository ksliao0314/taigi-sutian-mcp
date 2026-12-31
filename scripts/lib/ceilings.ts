/**
 * 關卡：每個假設最多能救回幾題（docs/12-optimization.md 第 4 節）。只讀資料，不改程式。
 * 上限：正解在前十名、不是第一名，而且排在前面的詞在這個特徵上全部輸給正解的題數。
 * 淨增：把特徵乘上係數加進排序分數，在同一批題目上挑最好的係數，救回的減掉弄錯的。對著同一批題目挑，所以偏樂觀。
 * 輪流驗證的淨增：題目分五份，每一份用其他四份挑出來的係數，五份加起來。同一個正解的題目放在同一份。
 */
import { pinyin } from 'pinyin-pro';
import type { QuerySyllable } from '../../src/core/distance.ts';
import type { Lexicon, LexiconFile } from '../../src/core/lexicon.ts';
import type { Hit } from '../../src/core/match.ts';
import { stripHanMarks } from '../../src/core/text.ts';
import type { Syllable } from '../../src/core/tl.ts';
import { type Expected, rankOf } from '../../tests/support/golden.ts';

/** 每個詞條在詞庫裡的其他常用度訊號 */
export interface Signals {
  /** 「詞彙比較」最多幾個腔調這樣說 */
  dialects: ReadonlyMap<number, number>;
  /** 詞條自己有幾個例句 */
  examples: ReadonlyMap<number, number>;
  /** 幾個擴充詞庫也收 */
  extended: ReadonlyMap<number, number>;
}

export interface Ceiling {
  name: string;
  /** 最多救回幾題 */
  most: number;
  /** 最好的係數、救回幾題、弄錯幾題 */
  weight: number;
  rescued: number;
  broken: number;
  /** 係數用其他四份挑，五份合計的淨增 */
  validated: number;
}

interface Case {
  q: string;
  want: Expected;
  hits: Hit[];
  /** 正解的名次，0 是不在候選裡 */
  rank: number;
}
type Feature = (c: Case, hit: Hit) => number;

const WEIGHTS = [0.01, 0.02, 0.03, 0.05, 0.08, 0.1, 0.15, 0.2, 0.3];
const FOLDS = 5;
/** 華語的四個聲調，聽起來最接近的台語調值：高平、升、低、降 */
const HEARD: Readonly<Record<number, readonly number[]>> = { 1: [1], 2: [5], 3: [3, 7], 4: [2] };
/** 本調 → 後面還有字時的調 */
const SANDHI: Readonly<Record<number, number>> = { 1: 7, 2: 1, 3: 2, 5: 7, 7: 3, 4: 8, 8: 4 };

export function ceilings(
  lexicon: Lexicon,
  file: LexiconFile,
  signals: Signals,
  questions: readonly { q: string; want: Expected }[],
): Ceiling[] {
  const { matcher, hanzi } = lexicon;
  const cases = questions.map(({ q, want }): Case => {
    const query = matcher.prepare(
      [...q].map((char) => hanzi.read(char)),
      true,
    );
    const hits = matcher.match(query, { limit: 300 });
    const rank = rankOf(lexicon, hits, want);
    return { q, want, hits, rank: Number.isFinite(rank) ? rank : 0 };
  });
  const syllables = ({ owner, reading }: Hit): Syllable[] =>
    (file.entries[owner]?.[5][reading]?.[4] ?? []).flatMap((i) => lexicon.syllables[i] ?? []);
  const id = ({ owner }: Hit) => file.entries[owner]?.[0] ?? 0;

  const sameChar: Feature = ({ q }, { owner }) => {
    const han = [...stripHanMarks(lexicon.entry(owner).han)];
    const chars = [...q];
    return han.length === chars.length ? chars.filter((c, i) => c === han[i]).length / chars.length : 0;
  };
  const tone: Feature = ({ q }, hit) => {
    const chars = [...q];
    const spoken = syllables(hit);
    if (spoken.length !== chars.length) return 0;
    const matched = chars.filter((char, i) => {
      const own = spoken[i]?.tone ?? 0;
      const heard = i < chars.length - 1 ? (SANDHI[own] ?? own) : own;
      const number = Number(pinyin(char, { toneType: 'num' }).slice(-1));
      // 入聲聽起來短，高的像高平或降，低的像低
      const like = heard === 8 ? [1, 4] : heard === 4 ? [3] : [];
      return HEARD[number]?.includes(heard) || like.includes(number);
    });
    return matched.length / chars.length;
  };
  const register: Feature = (_, { owner, reading }) => {
    const { register: mark, kind } = lexicon.reading(owner, reading);
    if (mark === '文') return -1;
    return mark !== '' || kind === 'contracted' || kind === 'colloquial' ? 1 : 0;
  };
  const log = (n: number, max: number) => Math.min(1, Math.log2(1 + n) / Math.log2(1 + max));

  const fold = folds(cases);
  const mapped = soundMap(lexicon, cases, fold, syllables);
  const features: [string, Feature][] = [
    ['同一個位置用了同一個字', sameChar],
    ['華語聲調對變調後的聲調', tone],
    ['常用度：幾個腔調這樣說', (_, h) => log(signals.dialects.get(id(h)) ?? 0, 10)],
    ['常用度：義項數', (_, h) => log((file.entries[h.owner]?.[7].length ?? 1) - 1, 7)],
    ['常用度：詞條的例句數', (_, h) => log(signals.examples.get(id(h)) ?? 0, 7)],
    ['常用度：對應華語的數量', (_, h) => log(file.entries[h.owner]?.[6].length ?? 0, 7)],
    ['擴充詞庫也收', (_, h) => (signals.extended.get(id(h)) ?? 0) / 2],
    ['白讀、合音、俗讀優先於文讀', register],
    ['聲母韻母的代價改用對照表的實際對應（五份輪流驗證）', mapped],
    ['同一個字、聲調、實際對應三項一起', (c, h) => mapped(c, h) + sameChar(c, h) / 2 + tone(c, h) / 3],
  ];
  return features.map(([name, feature]) => ({ name, ...gain(lexicon, cases, fold, feature) }));
}

type Fold = (c: Pick<Case, 'want'>) => number;

function folds(cases: readonly Case[]): Fold {
  const ids = [...new Set(cases.map((c) => c.want.id))].sort();
  const table = new Map(ids.map((id, i) => [id, i % FOLDS]));
  return ({ want }) => table.get(want.id) ?? 0;
}

function gain(lexicon: Lexicon, cases: readonly Case[], fold: Fold, feature: Feature): Omit<Ceiling, 'name'> {
  const valued = cases.map((c) => ({ ...c, values: c.hits.map((hit) => feature(c, hit)) }));
  const most = valued.filter(({ rank, values }) => {
    const mine = values[rank - 1];
    return rank > 1 && rank <= 10 && mine !== undefined && values.slice(0, rank - 1).every((v) => v < mine);
  }).length;
  const results = WEIGHTS.map((weight) => {
    let rescued = 0;
    let broken = 0;
    const nets: number[] = new Array(FOLDS).fill(0);
    for (const { hits, values, want, rank } of valued) {
      let top = 0;
      const score = (i: number) => (hits[i]?.score ?? 0) - weight * (values[i] ?? 0);
      for (let i = 1; i < hits.length; i++) if (score(i) < score(top)) top = i;
      const first = rankOf(lexicon, hits.slice(top, top + 1), want) === 1;
      const change = Number(first) - Number(rank === 1);
      if (change > 0) rescued++;
      if (change < 0) broken++;
      const part = fold({ want });
      nets[part] = (nets[part] ?? 0) + change;
    }
    return { weight, rescued, broken, nets };
  });
  // 都沒有進步就不加（係數 0）
  const options = [{ weight: 0, rescued: 0, broken: 0, nets: new Array<number>(FOLDS).fill(0) }, ...results];
  const total = (nets: readonly number[]) => nets.reduce((a, b) => a + b, 0);
  const pick = (score: (nets: readonly number[]) => number) =>
    options.reduce((best, option) => (score(option.nets) > score(best.nets) ? option : best));
  const { weight, rescued, broken } = pick(total);
  const held = Array.from({ length: FOLDS }, (_, part) => {
    const chosen = pick((nets) => total(nets) - (nets[part] ?? 0));
    return chosen.nets[part] ?? 0;
  });
  return { most, weight, rescued, broken, validated: total(held) };
}

/**
 * 華語的聲母、韻母實際對到哪些台語的聲母、韻母，用題目自己的正解統計；同一個正解的題目放在同一份，
 * 每一份用其他四份的統計來算，免得看著答案評分。
 */
function soundMap(
  lexicon: Lexicon,
  cases: readonly Case[],
  fold: Fold,
  syllables: (hit: Hit) => Syllable[],
): Feature {
  const sides = (q: QuerySyllable, t: Syllable): [string, string][] => [
    [`聲${q.initial}`, t.initial],
    [`韻${q.vowel}${q.coda}`, `${t.vowel}${t.nasal ? 'nn' : ''}${t.coda}`],
  ];
  /** 這個字照華語唸的第一個讀法 */
  const heard = (char: string) => lexicon.hanzi.read(char)[0];
  const seen = Array.from({ length: FOLDS }, () => new Map<string, Map<string, number>>());
  for (const { q, want, hits, rank } of cases) {
    const hit = hits[rank - 1];
    const spoken = hit ? syllables(hit) : [];
    if (spoken.length !== [...q].length) continue;
    [...q].forEach((char, i) => {
      const [read, target] = [heard(char), spoken[i]];
      if (!read || !target) return;
      for (const [from, to] of sides(read, target)) {
        seen.forEach((table, part) => {
          if (part === fold({ want })) return;
          const row = table.get(from) ?? new Map<string, number>();
          table.set(from, row.set(to, (row.get(to) ?? 0) + 1));
        });
      }
    });
  }
  return ({ q, want }, hit) => {
    const table = seen[fold({ want })];
    const spoken = syllables(hit);
    const chars = [...q];
    if (spoken.length !== chars.length) return -1;
    let sum = 0;
    chars.forEach((char, i) => {
      const [read, target] = [heard(char), spoken[i]];
      if (!read || !target) return;
      for (const [from, to] of sides(read, target)) {
        const row = table?.get(from);
        const total = [...(row?.values() ?? [])].reduce((a, b) => a + b, 0);
        // 沒看過的對應給很低、但不是零的機率
        sum += Math.log(((row?.get(to) ?? 0) + 0.1) / (total + 2));
      }
    });
    return sum / chars.length / 4;
  };
}
