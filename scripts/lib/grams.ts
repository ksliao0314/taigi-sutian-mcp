/** 建立二字組倒排表的內容（docs/02-data.md 第 4 節）。 */
import { bigrams, mandarinText, searchKey, searchText, unigrams } from '../../src/core/text.ts';
import type { GlossData } from '../adapters/chhoetaigi-moe.ts';
import type { MoeData } from '../adapters/types.ts';

export type GramField = 'han' | 'gloss' | 'def' | 'ex' | 'exm';

/** 欄位 → 字組 → 詞條編號 */
export type GramIndex = Map<GramField, Map<string, Set<number>>>;

/** 詞條數達到這個數字的字組列入 gram_common */
export const COMMON_GRAM = 50;

export function buildGramIndex(moe: MoeData, gloss: GlossData | null): GramIndex {
  const index: GramIndex = new Map();
  const add = (field: GramField, entryId: number, grams: Iterable<string>) => {
    const byGram = index.get(field) ?? new Map<string, Set<number>>();
    index.set(field, byGram);
    for (const gram of grams) {
      const ids = byGram.get(gram);
      if (ids) ids.add(entryId);
      else byGram.set(gram, new Set([entryId]));
    }
  };

  for (const e of moe.entries.values()) {
    for (const han of [e.han, ...e.hanVariants]) {
      const key = searchKey(han);
      add('han', e.id, bigrams(key));
      add('han', e.id, unigrams(key));
    }
  }
  for (const s of moe.senses) add('def', s.entryId, bigrams(mandarinText(s.definition)));
  for (const x of moe.examples) {
    add('ex', x.entryId, bigrams(searchText(x.han)));
    add('exm', x.entryId, bigrams(mandarinText(x.mandarin)));
  }
  for (const [entryId, terms] of gloss?.terms ?? []) {
    for (const term of terms) {
      const text = mandarinText(term);
      add('gloss', entryId, bigrams(text));
      add('gloss', entryId, unigrams(text));
    }
  }
  return index;
}
