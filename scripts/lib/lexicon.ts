/** 產生記憶體詞表 lexicon.json 的內容。只重新排列，不改動文字。 */

import { splitWords } from '../../src/core/annotate.ts';
import type { ExtendedFile, RawExtended } from '../../src/core/extended.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import { Lexicon, type LexiconFile, READING_KINDS } from '../../src/core/lexicon.ts';
import { LongestMatch } from '../../src/core/longest.ts';
import { MAX_CHARS, MIN_CHARS, SingleRuns } from '../../src/core/singles.ts';
import { searchKey, searchText } from '../../src/core/text.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';
import type { GlossData } from '../adapters/chhoetaigi-moe.ts';
import type { ExtendedData, ExtendedSource } from '../adapters/extended.ts';
import { TYPE_RANK } from '../adapters/moe.ts';
import type { MoeData } from '../adapters/types.ts';
import type { VariantRow } from '../adapters/variants.ts';

/** 音節 → 序號，依第一次出現的順序編號 */
function syllableTable() {
  const syllables = new Map<string, number>();
  const indexOf = (syllable: string) => {
    const index = syllables.get(syllable) ?? syllables.size;
    syllables.set(syllable, index);
    return index;
  };
  return { syllables, indexOf };
}

export function buildLexicon(
  moe: MoeData,
  gloss: GlossData | null,
  variants: readonly VariantRow[],
  pinyin: PinyinFile,
): LexiconFile {
  const { syllables, indexOf } = syllableTable();
  const definitions = new Map<number, string[]>();
  for (const s of moe.senses)
    definitions.set(s.entryId, [...(definitions.get(s.entryId) ?? []), s.definition]);

  const entries: LexiconFile['entries'] = [...moe.entries.values()]
    .sort((a, b) => a.id - b.id)
    .map((e) => [
      e.id,
      e.han,
      TYPE_RANK[e.type] ?? 5,
      e.freq,
      e.categories,
      e.readings.map((r) => [
        r.tl,
        READING_KINDS.indexOf(r.kind),
        r.register,
        r.note,
        r.keyTonal.split('-').map(indexOf),
      ]),
      gloss?.terms.get(e.id) ?? [],
      definitions.get(e.id) ?? [],
      e.hanVariants,
    ]);
  const file: LexiconFile = {
    shared: sharedWords(moe, gloss),
    usual: usualReadings(moe),
    syllables: [...syllables.keys()],
    types: Object.keys(TYPE_RANK),
    entries,
    variants: variants.map((v) => [
      v.variant,
      v.type,
      v.scanSafe,
      v.alsoMandarin,
      v.note,
      v.targets.map((t) => [t.entryId, t.han, t.tl]),
    ]),
    singles: { chars: moe.examples.reduce((sum, { han }) => sum + [...han].length, 0), alone: [], seen: [] },
  };
  file.singles = singleWords(file, pinyin, moe.examples);
  return file;
}

/**
 * 正字檢查判斷「幾個單字合起來是不是別的詞」用的統計：例句裡單獨成詞的字各有幾次，
 * 以及例句就這樣寫、聲音卻剛好像別的詞的片段。examples 可以只給一部分，供驗證時留下沒看過的句子。
 */
export function singleWords(
  file: LexiconFile,
  pinyin: PinyinFile,
  examples: readonly { han: string }[],
): LexiconFile['singles'] {
  const { headword } = new Lexicon(file, pinyin).scan;
  const alone = new Map<string, number>();
  const texts = examples.map(({ han }) => [...searchText(han)]);
  for (const chars of texts) {
    for (const { from, to, key } of splitWords(chars, headword, () => true)) {
      if (key !== null && to - from === 1) alone.set(key, (alone.get(key) ?? 0) + 1);
    }
  }
  const singles = {
    chars: file.singles.chars,
    alone: [...alone].sort(([a], [b]) => (a < b ? -1 : 1)),
    seen: [],
  };
  const lexicon = new Lexicon({ ...file, singles }, pinyin);
  const unlimited = { fragments: Number.POSITIVE_INFINITY, tables: Number.POSITIVE_INFINITY };
  const runs = new SingleRuns(lexicon, unlimited);
  const seen = new Set<string>();
  for (const chars of texts) {
    for (let from = 0; from < chars.length; from++) {
      for (let to = from + MIN_CHARS; to <= Math.min(chars.length, from + MAX_CHARS); to++) {
        const fragment = chars.slice(from, to);
        const key = fragment.join('');
        if (lexicon.byHan(key).length === 0 && runs.match(fragment, fragment)) seen.add(key);
      }
    }
  }
  return { ...singles, seen: [...seen].sort() };
}

/**
 * 每個詞目在例句裡最常用的讀音；最常用的就是第一個讀音時不列。例句的漢字與拼音逐音節對齊，對不齊的句子不用。
 * examples 可以只給一部分，供驗證時留下沒看過的句子。
 */
export function usualReadings(moe: MoeData, examples = moe.examples): LexiconFile['usual'] {
  const readings = new Map<string, { entryId: number; index: number; key: string }[]>();
  for (const { id, han, readings: list } of [...moe.entries.values()].sort((a, b) => a.ord - b.ord)) {
    if (list.length === 0) continue;
    const key = searchKey(han);
    const all = readings.get(key) ?? [];
    all.push(...list.map((r, index) => ({ entryId: id, index, key: r.keyTonal })));
    readings.set(key, all);
  }
  const headwords = new LongestMatch(readings);
  const counts = new Map<string, number[]>();
  for (const { han, tl } of examples) {
    const spoken = tl
      .split(/[\s\p{P}]+/u)
      .filter(Boolean)
      .map((t) => keyTonal(parseWord(t, { acceptPoj: false }) ?? []));
    const words = splitWords([...han], headwords, () => true).map(({ key }) => ({
      key: key ?? '',
      size: (readings.get(key ?? '')?.[0]?.key ?? '').split('-').length,
    }));
    if (words.reduce((sum, w) => sum + w.size, 0) !== spoken.length) continue;
    let at = 0;
    for (const { key, size } of words) {
      const heard = spoken.slice(at, at + size).join('-');
      at += size;
      const list = readings.get(key) ?? [];
      const index = list.findIndex((r) => r.key === heard);
      if (index < 0) continue;
      const count = counts.get(key) ?? list.map(() => 0);
      count[index] = (count[index] ?? 0) + 1;
      counts.set(key, count);
    }
  }
  return [...counts].flatMap(([key, count]): LexiconFile['usual'] => {
    const best = count.indexOf(Math.max(...count));
    const reading = readings.get(key)?.[best];
    return best > 0 && reading ? [[key, reading.entryId, reading.index]] : [];
  });
}

/**
 * 擴充詞庫的記憶體詞表 extended.json。與教育部詞條相同的不放；同一來源裡漢字與讀音都相同的併成一筆，
 * 兩個來源都有的只留前一個來源的。
 */
export function buildExtended(extended: readonly [ExtendedSource, ExtendedData][]): ExtendedFile {
  const { syllables, indexOf } = syllableTable();
  const entries = new Map<string, RawExtended>();
  extended.forEach(([, data], source) => {
    for (const { han, readings, mandarin, moeEntryId } of data.entries) {
      if (moeEntryId !== null) continue;
      const key = `${searchKey(han)}|${readings.map((r) => r.keyTonal).join('/')}`;
      let entry = entries.get(key);
      if (!entry) {
        const list = readings.map((r): [string, number[]] => [r.tl, r.keyTonal.split('-').map(indexOf)]);
        entry = [source, han, list, []];
        entries.set(key, entry);
      }
      if (entry[0] === source && mandarin !== null && !entry[3].includes(mandarin)) entry[3].push(mandarin);
    }
  });
  return {
    syllables: [...syllables.keys()],
    sources: extended.map(([id]) => id),
    entries: [...entries.values()],
  };
}

const MAX_SHARED = 6;

/** 對應華語裡，教育部的台語例句也出現過的詞（兩個字以上、本身不是詞目） */
function sharedWords(moe: MoeData, gloss: GlossData | null): string[] {
  const written = new Set<string>();
  for (const { han } of moe.examples) {
    const chars = [...searchText(han)];
    for (let i = 0; i < chars.length; i++) {
      for (let n = 2; n <= MAX_SHARED; n++) written.add(chars.slice(i, i + n).join(''));
    }
  }
  const headwords = new Set([...moe.entries.values()].map((e) => searchKey(e.han)));
  const terms = new Set([...(gloss?.terms.values() ?? [])].flat().map(searchText));
  return [...terms].filter((term) => written.has(term) && !headwords.has(term)).sort();
}
