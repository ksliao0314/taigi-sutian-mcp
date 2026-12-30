/** 產生記憶體詞表 lexicon.json 的內容。只重新排列，不改動文字。 */

import { splitWords } from '../../src/core/annotate.ts';
import { context, neighbour } from '../../src/core/borrowed.ts';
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
import type { SingleRow, VariantRow } from '../adapters/variants.ts';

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
  singles: readonly SingleRow[],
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
    borrowed: {
      rows: singles.map(({ char, type, target }) => [char, target.han, type, target.entryId, target.tl]),
      chars: [],
      around: [],
      seen: { chars: [], words: [] },
    },
  };
  file.singles = singleWords(file, pinyin, moe.examples);
  file.borrowed = borrowedChars(file, pinyin, moe.examples);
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

/** 照原樣寫的次數不到正字的幾分之一時，換了前後的字就仍然當成借音：例句裡名詞「不是」1 次，「毋是」93 次 */
const RARE = 30;

/**
 * 正字檢查判斷「這個字是不是借音」用的統計：對照表用到的字單獨成詞時，前後各是什麼字；
 * 以及例句就這樣寫、照規則卻會回報的地方。examples 可以只給一部分，供驗證時留下沒看過的句子。
 */
export function borrowedChars(
  file: LexiconFile,
  pinyin: PinyinFile,
  examples: readonly { han: string }[],
): LexiconFile['borrowed'] {
  const { headword } = new Lexicon(file, pinyin).scan;
  const { rows } = file.borrowed;
  const used = new Set(rows.flatMap((row) => row.slice(0, 2) as string[]));
  const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const chars = new Map<string, number>();
  const around = new Map([...used].sort().map((c) => [c, [new Map(), new Map()]] as const));
  const texts = examples.map(({ han }) => {
    const text = [...searchText(han)];
    return { text, words: splitWords(text, headword, () => true).filter(({ key }) => key !== null) };
  });
  for (const { text, words } of texts) {
    // 開頭與結尾各算一次
    for (let i = -1; i <= text.length; i++) count(chars, neighbour(text, i));
    for (const { from, to, key } of words) {
      const sides = to - from === 1 ? around.get(key ?? '') : undefined;
      if (!sides) continue;
      count(sides[0], neighbour(text, from - 1));
      count(sides[1], neighbour(text, to));
    }
  }
  const sorted = (counts: ReadonlyMap<string, number>) => [...counts].sort(([a], [b]) => (a < b ? -1 : 1));
  const borrowed: LexiconFile['borrowed'] = {
    rows,
    chars: sorted(chars),
    around: [...around]
      .filter(([, [before]]) => before.size > 0)
      .map(([char, [before, after]]) => [char, sorted(before), sorted(after)]),
    seen: { chars: [], words: [] },
  };
  const rule = new Lexicon({ ...file, borrowed }, pinyin).borrowed;
  const seen = { chars: new Set<string>(), words: new Set<string>() };
  const spelled = new Map<string, number>();
  for (const { words } of texts) for (const { key } of words) count(spelled, key ?? '');
  /** 例句裡照原樣寫、換字後卻是另一個詞目的片段：那個詞目，和照原樣寫了幾次 */
  const asWritten = new Map<string, { han: string; times: number }>();
  for (const { text, words } of texts) {
    for (const { from, to } of words) {
      const word = rule.word(text, from, (end) => end > to);
      if (!word) continue;
      const written = text.slice(from, from + word.length).join('');
      asWritten.set(written, { han: word.han, times: (asWritten.get(written)?.times ?? 0) + 1 });
      seen.words.add(context(written, neighbour(text, from - 1), neighbour(text, from + word.length)));
    }
    // 連續的單字詞目一起看，跟檢查時一樣
    for (let k = 0; k < words.length; k++) {
      const first = words[k];
      if (!first || first.to - first.from > 1) continue;
      let { to } = first;
      while (words[k + 1]?.from === to && words[k + 1]?.to === to + 1) {
        k++;
        to++;
      }
      rule.read(text, first.from, to).forEach((reading, i) => {
        const at = first.from + i;
        if (reading)
          seen.chars.add(context(text[at] ?? '', neighbour(text, at - 1), neighbour(text, at + 1)));
      });
    }
  }
  for (const [written, { han, times }] of asWritten) {
    if (times * RARE >= (spelled.get(han) ?? 0)) seen.words.add(written);
  }
  return { ...borrowed, seen: { chars: [...seen.chars].sort(), words: [...seen.words].sort() } };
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
