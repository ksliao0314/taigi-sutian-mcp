/**
 * 「用華語找台語」的索引：一個華語詞對到哪些詞條、先列哪一個（docs/02-data.md 第 4 節）。
 * 來源有兩種：對應華語，以及官方釋義裡獨立成句的短語（「拍拚」的釋義就是「努力。」）。
 */
import { closeness, phrases } from '../../src/core/mandarin.ts';
import { searchText } from '../../src/core/text.ts';
import type { GlossData } from '../adapters/chhoetaigi-moe.ts';
import type { MoeData } from '../adapters/types.ts';

/** 排列的順序 */
const KINDS = ['gloss', 'def', 'char'];

export interface MandarinTerm {
  key: string;
  /** 同一個華語詞之下的順序，從 1 起算 */
  seq: number;
  entryId: number;
  /** gloss 對應華語；def 官方釋義；char 對應華語，但詞條是「單字不成詞者」（「累」luí 只出現在「連累」裡） */
  kind: 'gloss' | 'def' | 'char';
}

/** 對應華語的在前，再來是釋義的，不成詞的單字最後；同一種之內，主詞目、常用、意思專一的先列 */
export function buildMandarinTerms(moe: MoeData, gloss: GlossData | null): MandarinTerm[] {
  /** 華語詞 → 詞條 → 來源與出現在第幾個釋義（0 是沒有） */
  const found = new Map<string, Map<number, { kind: 'gloss' | 'def'; sense: number }>>();
  const count = { gloss: new Map<number, number>(), def: new Map<number, number>() };
  const add = (text: string, entryId: number, kind: 'gloss' | 'def', sense: number) => {
    const key = searchText(text);
    const entries = found.get(key) ?? new Map();
    found.set(key, entries);
    const known = entries.get(entryId);
    if (!known) count[kind].set(entryId, (count[kind].get(entryId) ?? 0) + 1);
    entries.set(entryId, { kind: known?.kind ?? kind, sense: known?.sense || sense });
  };
  for (const [entryId, terms] of gloss?.terms ?? []) {
    for (const term of terms) add(term, entryId, 'gloss', 0);
  }
  for (const { entryId, seq, definition } of moe.senses) {
    for (const phrase of phrases(definition)) add(phrase, entryId, 'def', seq);
  }

  const out: MandarinTerm[] = [];
  for (const [key, entries] of found) {
    const ranked = [...entries].map(([entryId, { kind, sense }]) => {
      const entry = moe.entries.get(entryId);
      const meanings = count[kind].get(entryId) ?? 1;
      const score = closeness(key, { han: entry?.han ?? '', freq: entry?.freq ?? 0, meanings, sense });
      const bound = kind === 'gloss' && entry?.type === '單字不成詞者';
      const shown: MandarinTerm['kind'] = bound ? 'char' : kind;
      return { entryId, kind: shown, main: entry?.type === '主詞目', ord: entry?.ord ?? 0, score };
    });
    ranked.sort(
      (a, b) =>
        KINDS.indexOf(a.kind) - KINDS.indexOf(b.kind) ||
        Number(b.main) - Number(a.main) ||
        b.score - a.score ||
        a.ord - b.ord,
    );
    ranked.forEach(({ entryId, kind }, i) => void out.push({ key, seq: i + 1, entryId, kind }));
  }
  return out;
}
