/**
 * 辭典沒有單一詞條可以對應的華語說法（「放在」「那天」），例句的台語那一句多半怎麼寫（docs/02-data.md 第 4 節）。
 * 只從官方例句擷取連續的幾個詞，照錄原文，供搜尋時提示（P84）。
 */
import { LongestMatch } from '../../src/core/longest.ts';
import { searchKey } from '../../src/core/text.ts';
import type { ExampleRow, MoeData } from '../adapters/types.ts';
import { usedEntries } from './lexicon.ts';
import type { MandarinTerm } from './terms.ts';
import { mandarinWords } from './usage.ts';

export const PHRASE = {
  /** 華語詞至少出現在幾句，其中至少這個比例的句子這樣寫 */
  sentences: 5,
  share: 0.6,
  /** 這些句子至少分屬幾個詞條。同一個詞條的例句常是同一句話換個說法，不能當成通例 */
  owners: 4,
  /** 出現的比例至少是平常的幾倍 */
  lift: 20,
  /** 用得上對應詞條的句子超過這個比例，就是有合適的詞條，不必提示 */
  explained: 0.3,
  /** 連續幾個詞 */
  words: [2, 3, 4],
  /** 多一、兩個詞的寫法句數至少有它的這個比例，就是還沒說完，改用長的（「睏袂」→ 睏袂去） */
  longer: 0.75,
} as const;

/** 後面一定還有話的字，停在這裡的片段不完整：「看袂」清楚、「舞甲」…… */
const UNFINISHED = /^[甲的]|[甲袂]$/u;

export interface ExamplePhrase {
  key: string;
  han: string;
  /** 幾句這樣寫 */
  times: number;
  /** 華語詞出現在幾句 */
  sentences: number;
}

/** 一句例句裡連續的兩、三個詞；標點隔開的不算連續 */
function* runs(han: string, headwords: LongestMatch): Generator<string> {
  for (const part of han.split(/[\p{P}\p{S}\p{Z}\s]+/u)) {
    const chars = [...part];
    const keys = chars.map(searchKey);
    const ends: number[] = [];
    for (let at = 0; at < chars.length; ) {
      ends.push(at);
      at += headwords.at(keys, at) || 1;
    }
    ends.push(chars.length);
    for (let from = 0; from < ends.length; from++) {
      for (const n of PHRASE.words) {
        if (from + n < ends.length) yield chars.slice(ends[from], ends[from + n]).join('');
      }
    }
  }
}

/** examples 可以只給一部分，供驗證時留下沒看過的句子 */
export function examplePhrases(
  moe: MoeData,
  terms: readonly MandarinTerm[],
  examples: readonly ExampleRow[] = moe.examples,
): ExamplePhrase[] {
  const headwords = new LongestMatch(new Set([...moe.entries.values()].map((e) => searchKey(e.han))));
  const byTerm = Map.groupBy(terms, (t) => t.key);
  const known = new LongestMatch(byTerm);
  /** 華語詞 → 出現在哪些例句、其中幾句用得上對應的詞條 */
  const found = new Map<string, { rows: ExampleRow[]; explained: number }>();
  const phrasesOf = new Map<ExampleRow, Set<string>>();
  const usual = new Map<string, number>();
  for (const [example, used] of usedEntries(moe, examples)) {
    const phrases = new Set(runs(example.han, headwords));
    phrasesOf.set(example, phrases);
    for (const phrase of phrases) usual.set(phrase, (usual.get(phrase) ?? 0) + 1);
    for (const word of mandarinWords(example.mandarin, known)) {
      const term = found.get(word) ?? { rows: [], explained: 0 };
      found.set(word, term);
      term.rows.push(example);
      const direct = (byTerm.get(word) ?? []).filter((t) => t.kind !== 'def');
      if (direct.some((t) => used.has(t.entryId))) term.explained++;
    }
  }
  const out: ExamplePhrase[] = [];
  for (const [key, { rows, explained }] of found) {
    const total = rows.length;
    const surveyed = (byTerm.get(key) ?? []).some((t) => t.dialects > 0 || t.kind === 'usage');
    if (surveyed || [...key].length < 2 || total < PHRASE.sentences) continue;
    if (explained >= PHRASE.explained * total) continue;
    const owners = new Map<string, number[]>();
    for (const row of rows) {
      for (const phrase of phrasesOf.get(row) ?? []) {
        owners.set(phrase, [...(owners.get(phrase) ?? []), row.entryId]);
      }
    }
    const ranked = [...owners].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1));
    const [best] = ranked.filter(([phrase, from]) => {
      const share = from.length / total;
      const ordinary = (usual.get(phrase) ?? 0) / phrasesOf.size;
      return share >= PHRASE.share && share >= PHRASE.lift * ordinary && new Set(from).size >= PHRASE.owners;
    });
    if (!best) continue;
    const [han, from] = ranked
      .filter(([phrase, rows]) => phrase.includes(best[0]) && rows.length >= PHRASE.longer * best[1].length)
      .reduce((a, b) => ([...b[0]].length > [...a[0]].length ? b : a));
    // 查的詞自己就以「的」開頭的除外
    if (UNFINISHED.test(han) && !key.startsWith('的')) continue;
    out.push({ key, han, times: from.length, sentences: total });
  }
  return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}
