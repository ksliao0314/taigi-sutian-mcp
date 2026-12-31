/**
 * 辭典例句的佐證：華語翻譯裡有某個華語詞的例句，台語那一句用的是哪個詞條（docs/02-data.md 第 4 節）。
 * 「房子」的對應華語有房屋、厝，例句幾乎都用厝，所以先列厝。只數次數，不保存句子。
 */
import { LongestMatch } from '../../src/core/longest.ts';
import { searchText } from '../../src/core/text.ts';
import type { ExampleRow, MoeData } from '../adapters/types.ts';
import { usedEntries } from './lexicon.ts';

export const USAGE = {
  /** 佐證至少是前一個的幾倍才往前移。差一兩句的不動，免得順序跟著幾個例句搖擺 */
  ahead: 2,
  /** 而且至少要有幾句：詞目和這個華語詞寫法相同的（「建議」的建議）一句就夠，其他的要三句 */
  least: { same: 1, other: 3 },
  /** 對應華語只是包含這個華語詞的詞條（「小孩子」的囡仔 → 小孩），要在幾個例句裡出現才補進來 */
  times: { word: 3, char: 10 },
  /** 而且這個華語詞的例句裡，至少這個比例用的是它 */
  share: 0.5,
};

export interface TermUsage {
  /** 詞條 → 幾個例句這樣用 */
  counts: Map<number, number>;
  /** 要補進來的詞條，佐證多的在前 */
  added: number[];
}

/** 華語詞 → 有連結的詞條；gloss 表示這個華語詞就是它的對應華語 */
export type Links = ReadonlyMap<string, ReadonlyMap<number, { gloss: boolean }>>;

/** 一句華語翻譯裡查得到的華語詞，最長的優先 */
export function mandarinWords(text: string, known: LongestMatch): Set<string> {
  const chars = [...searchText(text)];
  const words = new Set<string>();
  for (let at = 0; at < chars.length; ) {
    const length = known.at(chars, at);
    if (length > 0) words.add(chars.slice(at, at + length).join(''));
    at += length || 1;
  }
  return words;
}

/** 對應華語包含這個華語詞的詞條：「給予」「小孩子」「疲累」 */
function widerLinks(links: Links): Map<string, Set<number>> {
  const wider = new Map<string, Set<number>>();
  for (const [term, entries] of links) {
    const glossed = [...entries].filter(([, link]) => link.gloss).map(([entryId]) => entryId);
    if (glossed.length === 0) continue;
    const chars = [...term];
    for (let from = 0; from < chars.length; from++) {
      for (let to = from + 1; to <= chars.length; to++) {
        if (to - from === chars.length) continue;
        const part = chars.slice(from, to).join('');
        if (!links.has(part)) continue;
        const known = wider.get(part) ?? new Set<number>();
        wider.set(part, known);
        for (const entryId of glossed) known.add(entryId);
      }
    }
  }
  return wider;
}

/**
 * 逐句數：這個華語詞的例句裡，每個詞條出現在幾句。
 * 詞條自己名下的例句不算，否則每個詞條都有幾句；對應華語只是包含的詞條，要這一句裡沒有別的連結解釋得了才算。
 */
export function exampleUsage(
  moe: MoeData,
  links: Links,
  examples: readonly ExampleRow[] = moe.examples,
): Map<string, TermUsage> {
  const known = new LongestMatch(links);
  const wider = widerLinks(links);
  const counts = new Map<string, Map<number, number>>();
  const loose = new Map<string, Map<number, number>>();
  const seen = new Map<string, number>();
  const add = (table: Map<string, Map<number, number>>, term: string, entryId: number) => {
    const tally = table.get(term) ?? new Map<number, number>();
    table.set(term, tally);
    tally.set(entryId, (tally.get(entryId) ?? 0) + 1);
  };
  for (const [example, used] of usedEntries(moe, examples)) {
    for (const term of mandarinWords(example.mandarin, known)) {
      seen.set(term, (seen.get(term) ?? 0) + 1);
      const linked = links.get(term);
      let explained = false;
      for (const entryId of linked?.keys() ?? []) {
        if (!used.has(entryId)) continue;
        explained = true;
        if (entryId !== example.entryId) add(counts, term, entryId);
      }
      if (explained) continue;
      for (const entryId of wider.get(term) ?? []) {
        if (used.has(entryId) && entryId !== example.entryId && !linked?.has(entryId))
          add(loose, term, entryId);
      }
    }
  }

  const usage = new Map<string, TermUsage>();
  for (const term of new Set([...counts.keys(), ...loose.keys()])) {
    const sentences = seen.get(term) ?? 1;
    const times = [...term].length > 1 ? USAGE.times.word : USAGE.times.char;
    const enough = [...(loose.get(term) ?? [])]
      .filter(([, count]) => count >= times && count / sentences >= USAGE.share)
      .sort(([, a], [, b]) => b - a);
    const tally = counts.get(term) ?? new Map<number, number>();
    for (const [entryId, count] of enough) tally.set(entryId, count);
    usage.set(term, { counts: tally, added: enough.map(([entryId]) => entryId) });
  }
  return usage;
}

/**
 * 照佐證調整順序：rows 已經照種類排好，只在同一組（group 相同）裡移動，
 * 佐證至少 least 句、而且是前一個的 USAGE.ahead 倍以上才超過它。
 */
export function orderByUsage<T extends { entryId: number }>(
  rows: readonly T[],
  counts: ReadonlyMap<number, number>,
  group: (row: T) => number,
  least: (row: T) => number = () => 1,
): T[] {
  const out: T[] = [];
  for (const row of rows) {
    const count = counts.get(row.entryId) ?? 0;
    const enough = count >= least(row);
    let at = out.length;
    while (at > 0) {
      const ahead = out[at - 1] as T;
      const better = group(row) - group(ahead);
      const passes = enough && count >= USAGE.ahead * (counts.get(ahead.entryId) ?? 0);
      if (better < 0 || (better === 0 && passes)) at--;
      else break;
    }
    out.splice(at, 0, row);
  }
  return out;
}
