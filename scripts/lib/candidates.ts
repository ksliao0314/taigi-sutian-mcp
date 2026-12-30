/**
 * 俗寫候選：擴充詞庫裡與教育部詞目讀音相同、漢字不同的寫法。同音不代表同一個詞，
 * 所以只輸出成檔案供人工審閱，不會自動併入俗寫對照表（docs/02-data.md 第 5 節）。
 */
import { searchKey, searchText, stripHanMarks } from '../../src/core/text.ts';
import type { GlossData } from '../adapters/chhoetaigi-moe.ts';
import type { ExtendedData, ExtendedSource } from '../adapters/extended.ts';
import type { EntryRow, MoeData } from '../adapters/types.ts';
import type { VariantRow } from '../adapters/variants.ts';

/** gloss：對應華語完全相同；definition：候選的華語出現在教育部釋義裡；none：沒有相同的意思，多半只是同音 */
export type SharedMeaning = 'gloss' | 'definition' | 'none';

export interface VariantCandidate {
  /** 前三欄與 data/variants/seed.csv 相同，審閱通過後可以直接搬過去 */
  variant: string;
  target: string;
  target_tl: string;
  shared_meaning: SharedMeaning;
  variant_mandarin: string;
  target_mandarin: string;
  /** 這個寫法在辭典的華語文字（例句翻譯與釋義）裡出現幾次，用來判斷 scan_safe */
  mandarin_hits: number;
  /** 這個寫法本身也是別的教育部詞目 */
  variant_is_headword: 0 | 1;
  entry_id: number;
  sources: string;
}

const MEANING_ORDER: SharedMeaning[] = ['gloss', 'definition', 'none'];

export function findCandidates(
  extended: readonly [ExtendedSource, ExtendedData][],
  moe: MoeData,
  gloss: GlossData | null,
  variants: readonly VariantRow[],
): VariantCandidate[] {
  const byReading = new Map<string, EntryRow[]>();
  for (const entry of moe.entries.values()) {
    for (const key of new Set(entry.readings.map((r) => r.keyTonal))) {
      const list = byReading.get(key);
      if (list) list.push(entry);
      else byReading.set(key, [entry]);
    }
  }
  const headwords = new Set([...moe.entries.values()].map((e) => searchKey(e.han)));
  const reviewed = new Set(
    variants.flatMap((v) => v.targets.map((t) => `${searchKey(v.variant)}|${t.entryId}`)),
  );
  const definitions = new Map<number, string>();
  for (const { entryId, definition } of moe.senses) {
    definitions.set(entryId, `${definitions.get(entryId) ?? ''}\n${searchText(definition)}`);
  }

  interface Found {
    entry: EntryRow;
    variant: string;
    tl: string;
    mandarin: Set<string>;
    sources: Set<string>;
  }
  const found = new Map<string, Found>();
  for (const [sourceId, { entries }] of extended) {
    for (const { han, readings, mandarin, moeEntryId } of entries) {
      if (moeEntryId !== null) continue;
      const variant = searchKey(han);
      for (const { keyTonal } of readings) {
        for (const entry of byReading.get(keyTonal) ?? []) {
          const same = [entry.han, ...entry.hanVariants].some((h) => searchKey(h) === variant);
          const key = `${variant}|${entry.id}`;
          if (same || reviewed.has(key)) continue;
          const tl = entry.readings.find((r) => r.keyTonal === keyTonal)?.tl ?? '';
          const item = found.get(key) ?? { entry, variant: han, tl, mandarin: new Set(), sources: new Set() };
          if (mandarin !== null) item.mandarin.add(mandarin);
          item.sources.add(sourceId);
          found.set(key, item);
        }
      }
    }
  }

  const hits = countInMandarin(moe, new Set([...found.values()].map((f) => searchText(f.variant))));
  return [...found.values()]
    .map(({ entry, variant, tl, mandarin, sources }) => {
      const terms = gloss?.terms.get(entry.id) ?? [];
      return {
        ord: entry.ord,
        row: {
          variant,
          target: stripHanMarks(entry.han),
          target_tl: tl,
          shared_meaning: sharedMeaning([...mandarin], terms, definitions.get(entry.id) ?? ''),
          variant_mandarin: [...mandarin].join('、'),
          target_mandarin: terms.join('、'),
          mandarin_hits: hits.get(searchText(variant)) ?? 0,
          variant_is_headword: headwords.has(searchKey(variant)) ? 1 : 0,
          entry_id: entry.id,
          sources: [...sources].join('、'),
        } satisfies VariantCandidate,
      };
    })
    .sort(
      (a, b) =>
        MEANING_ORDER.indexOf(a.row.shared_meaning) - MEANING_ORDER.indexOf(b.row.shared_meaning) ||
        a.ord - b.ord ||
        (a.row.variant < b.row.variant ? -1 : 1),
    )
    .map(({ row }) => row);
}

function sharedMeaning(
  mandarin: readonly string[],
  terms: readonly string[],
  definition: string,
): SharedMeaning {
  const known = new Set(terms.map(searchText));
  const meanings = mandarin.map(searchText);
  if (meanings.some((m) => known.has(m))) return 'gloss';
  // 單一個字太容易碰巧出現在釋義裡
  return meanings.some((m) => [...m].length > 1 && definition.includes(m)) ? 'definition' : 'none';
}

/** 每個詞在例句的華語翻譯與釋義裡出現幾次 */
function countInMandarin(moe: MoeData, words: ReadonlySet<string>): Map<string, number> {
  const longest = Math.max(0, ...[...words].map((w) => [...w].length));
  const counts = new Map<string, number>();
  const texts = [...moe.examples.map((e) => e.mandarin), ...moe.senses.map((s) => s.definition)];
  for (const text of texts) {
    const chars = [...searchText(text)];
    for (let from = 0; from < chars.length; from++) {
      let word = '';
      for (let to = from; to < Math.min(chars.length, from + longest); to++) {
        word += chars[to];
        if (words.has(word)) counts.set(word, (counts.get(word) ?? 0) + 1);
      }
    }
  }
  return counts;
}
