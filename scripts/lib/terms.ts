/**
 * 「用華語找台語」的索引：一個華語詞對到哪些詞條、先列哪一個（docs/02-data.md 第 4 節）。
 * 來源有三種：對應華語、官方「詞彙比較」工作表，以及官方釋義裡獨立成句的短語（「拍拚」的釋義就是「努力。」）。
 */
import { COMMON_DIALECTS, closeness, phrases, surveyTerms } from '../../src/core/mandarin.ts';
import { searchText } from '../../src/core/text.ts';
import type { GlossData } from '../adapters/chhoetaigi-moe.ts';
import type { MoeData } from '../adapters/types.ts';

/**
 * gloss 對應華語；common、local 只在「詞彙比較」裡，半數以上、不到半數的腔調這樣說；def 官方釋義；
 * char 對應華語，但詞條是「單字不成詞者」（「累」luí 只出現在「連累」裡）
 */
export type TermKind = 'gloss' | 'common' | 'def' | 'local' | 'char';

/** 排列的順序 */
const RANK: Record<TermKind, number> = { gloss: 0, common: 0, def: 1, local: 2, char: 3 };

export interface MandarinTerm {
  key: string;
  /** 同一個華語詞之下的順序，從 1 起算 */
  seq: number;
  entryId: number;
  kind: TermKind;
  /** 十個腔調裡有幾個這樣說 */
  dialects: number;
}

/** 一個華語詞與一個詞條的關係 */
interface Link {
  gloss: boolean;
  /** 出現在第幾個釋義，0 是沒有 */
  sense: number;
  /** 十個腔調裡有幾個這樣說 */
  dialects: number;
}

/** 對應華語與通行的說法在前，再來是釋義的、少數腔調的，不成詞的單字最後；同一種之內，主詞目、常用、意思專一的先列 */
export function buildMandarinTerms(moe: MoeData, gloss: GlossData | null): MandarinTerm[] {
  /** 華語詞 → 詞條 → 關係 */
  const found = new Map<string, Map<number, Link>>();
  const link = (key: string, entryId: number): Link => {
    const entries = found.get(key) ?? new Map<number, Link>();
    found.set(key, entries);
    const known = entries.get(entryId) ?? { gloss: false, sense: 0, dialects: 0 };
    entries.set(entryId, known);
    return known;
  };
  for (const [entryId, terms] of gloss?.terms ?? []) {
    for (const term of terms) link(searchText(term), entryId).gloss = true;
  }
  for (const { entryId, term, dialects } of moe.dialectTerms) {
    for (const key of surveyTerms(term)) {
      const known = link(key, entryId);
      known.dialects = Math.max(known.dialects, dialects);
    }
  }
  for (const { entryId, seq, definition } of moe.senses) {
    for (const phrase of phrases(definition)) {
      const known = link(searchText(phrase), entryId);
      known.sense ||= seq;
    }
  }

  const kindOf = (entryId: number, { gloss: glossed, sense, dialects }: Link): TermKind => {
    const common = dialects >= COMMON_DIALECTS;
    if (glossed) {
      const bound = moe.entries.get(entryId)?.type === '單字不成詞者' && !common;
      return bound ? 'char' : 'gloss';
    }
    return common ? 'common' : sense > 0 ? 'def' : 'local';
  };
  /** 每個詞條有幾個對應華語、釋義裡另外有幾個短語。「詞彙比較」不算進來：查到的詞多，不代表意思不專一 */
  const count = { gloss: new Map<number, number>(), def: new Map<number, number>() };
  for (const entries of found.values()) {
    for (const [entryId, known] of entries) {
      if (!known.gloss && known.sense === 0) continue;
      const tally = known.gloss ? count.gloss : count.def;
      tally.set(entryId, (tally.get(entryId) ?? 0) + 1);
    }
  }

  const out: MandarinTerm[] = [];
  for (const [key, entries] of found) {
    const ranked = [...entries].map(([entryId, known]) => {
      const entry = moe.entries.get(entryId);
      const kind = kindOf(entryId, known);
      const { sense, dialects } = known;
      const meanings = (kind === 'def' ? count.def : count.gloss).get(entryId) ?? 1;
      const { han = '', freq = 0, ord = 0, type } = entry ?? {};
      const score = closeness(key, { han, freq, meanings, sense, dialects });
      const main = type === '主詞目' || dialects >= COMMON_DIALECTS;
      return { entryId, kind, dialects, main, ord, score };
    });
    ranked.sort(
      (a, b) =>
        RANK[a.kind] - RANK[b.kind] || Number(b.main) - Number(a.main) || b.score - a.score || a.ord - b.ord,
    );
    ranked.forEach(({ entryId, kind, dialects }, i) => {
      out.push({ key, seq: i + 1, entryId, kind, dialects });
    });
  }
  return out;
}
