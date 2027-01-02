/** 產生記憶體詞表 lexicon.json 的內容。只重新排列，不改動文字。 */

import { splitLine, splitWords } from '../../src/core/annotate.ts';
import { context, neighbour } from '../../src/core/borrowed.ts';
import { checkText, MAX_SUGGESTIONS } from '../../src/core/check.ts';
import type { ExtendedFile, RawExtended } from '../../src/core/extended.ts';
import { HanziReader, type PinyinFile } from '../../src/core/hanzi.ts';
import {
  EDGE,
  Lexicon,
  type LexiconFile,
  PART_BASE,
  READING_KINDS,
  type VariantType,
} from '../../src/core/lexicon.ts';
import { queryRime, type SoundsFile, wordRime } from '../../src/core/likeness.ts';
import { LongestMatch } from '../../src/core/longest.ts';
import { occursIn } from '../../src/core/phrase.ts';
import { MAX_CHARS, MIN_CHARS, packAround, SingleRuns } from '../../src/core/singles.ts';
import type { Part } from '../../src/core/stops.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { hasHan, mandarinKey, mandarinText, searchKey, searchText } from '../../src/core/text.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';
import type { GlossData } from '../adapters/chhoetaigi-moe.ts';
import {
  EXTENDED_SOURCES,
  type ExtendedData,
  type ExtendedRow,
  type ExtendedSource,
} from '../adapters/extended.ts';
import type { ExampleRow, MoeData } from '../adapters/types.ts';
import { TYPE_RANK } from '../adapters/types.ts';
import type { SingleRow, VariantRow } from '../adapters/variants.ts';
import { spokenWords, wholeReadings } from './official.ts';
import type { MandarinTerm } from './terms.ts';
import { mandarinWords, USAGE } from './usage.ts';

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
  terms: readonly MandarinTerm[],
  variants: readonly VariantRow[],
  singles: readonly SingleRow[],
  pinyin: PinyinFile,
  /** 教育部的學科術語 */
  translated: readonly { han: string; tl: string }[] = [],
  /** 地名詞庫；不收擴充詞庫時是空的 */
  places: readonly { han: string; tl: string }[] = [],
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
  const listed = listedTerms(moe, terms);
  const shared = sharedWords(moe, gloss, listed);
  const file: LexiconFile = {
    shared: shared.words,
    clear: shared.clear,
    usual: [],
    nearby: [],
    apart: [],
    survey: terms
      .filter((t) => t.kind === 'gloss' && t.dialects > 0)
      .map((t) => [t.key, t.entryId, t.dialects]),
    usage: listed,
    spoken: [],
    syllables: [...syllables.keys()],
    types: Object.keys(TYPE_RANK),
    entries,
    parts: partsOfSpeech(moe),
    names: properNouns(moe, translated),
    whole: '',
    variants: variants.map((v) => [
      v.variant,
      v.type,
      v.scanSafe,
      v.alsoMandarin,
      v.note,
      v.targets.map((t) => [t.entryId, t.han, t.tl]),
    ]),
    sounds: soundCounts(variants, pinyin),
    spelled: spelledOtherwise(moe, gloss, variants, singles),
    elsewhere: [],
    proper: [],
    singles: {
      chars: moe.examples.reduce((sum, { han }) => sum + [...han].length, 0),
      alone: [],
      seen: [],
      mandarin: [],
      around: '',
    },
    borrowed: {
      rows: singles.map(({ char, type, target }) => [char, target.han, type, target.entryId, target.tl]),
      chars: [],
      around: [],
      seen: { chars: [], words: [] },
    },
  };
  file.apart = apartWords(file, pinyin, moe.examples);
  const apart = new Set(file.apart);
  file.usual = usualReadings(moe, moe.examples, apart);
  file.nearby = nearbyReadings(moe, moe.examples, apart);
  file.borrowed = borrowedChars(file, pinyin, moe.examples);
  // 要用到上一行算好的「每個字在例句裡出現幾次」
  file.singles = singleWords(file, pinyin, moe.examples);
  file.singles.mandarin = [
    ...mandarinFragments(file, pinyin, [
      ...moe.examples.map(({ mandarin }) => mandarin),
      ...moe.senses.map(({ definition }) => definition),
    ]),
    ...nameChars(moe),
  ].sort();
  const built = new Lexicon(file, pinyin);
  file.spoken = spokenPhrases(built, terms, moe.examples);
  file.whole = wholeReadings(built, moe, translated, places);
  return file;
}

/** 辭典的詞性 → stops.ts 的分類。熟語、疑問詞、擬態詞這些照它在句子裡最像的那一類 */
const PARTS: Readonly<Record<string, Part>> = {
  名詞: 'n',
  代詞: 'n',
  時間詞: 't',
  方位詞: 'l',
  動詞: 'v',
  形容詞: 'a',
  擬聲詞: 'a',
  擬態詞: 'a',
  熟語: 'a',
  副詞: 'd',
  助動詞: 'd',
  疑問詞: 'd',
  介詞: 'p',
  連詞: 'c',
  數詞: 'q',
  量詞: 'm',
  助詞: 'x',
  嘆詞: 'x',
};

function partsOfSpeech(moe: MoeData): LexiconFile['parts'] {
  const found = new Map<number, Set<Part>>();
  for (const { entryId, pos } of moe.senses) {
    const part = PARTS[pos];
    if (part) found.set(entryId, (found.get(entryId) ?? new Set()).add(part));
  }
  const sets: string[] = [];
  const of = [...moe.entries.keys()]
    .sort((a, b) => a - b)
    .map((id) => {
      const set = [...(found.get(id) ?? [])].join('');
      if (!sets.includes(set)) sets.push(set);
      return String.fromCharCode(PART_BASE + sets.indexOf(set));
    });
  return { sets, of: of.join('') };
}

/** 例句與術語裡大寫開頭、寫成一個詞，辭典沒有當詞目的：臺灣、日本、荷蘭人。句子開頭的大寫不算 */
function properNouns(moe: MoeData, terms: readonly { han: string; tl: string }[]): string[] {
  const entries = new Set([...moe.entries.values()].map(({ hanKey }) => hanKey));
  const names = new Set<string>();
  const collect = ({ han, tl }: { han: string; tl: string }, from: number) => {
    for (const [word, spoken] of spokenWords(han, tl).slice(from)) {
      const key = searchKey(word);
      if (/^\p{Lu}/u.test(spoken) && [...key].length > 1 && !entries.has(key)) names.add(key);
    }
  };
  for (const example of moe.examples) collect(example, 1);
  for (const term of terms) collect(term, 0);
  return [...names].sort();
}

/**
 * 辭典有對應詞條的華語詞，換掉借義的字也拼得出一個寫法（每天 → 每工），哪一個才是平常講的：
 * 看例句的華語寫這個詞時，台語那一句用哪一個。「每天」的例句有 35 句用「逐工」，1 句用「每工」。
 * 拼出來的寫法比列出來的每個詞條都常用，才排在前面；例句沒有這樣講的不收，檢查時就不列。
 */
export function spokenPhrases(
  lexicon: Lexicon,
  terms: readonly Pick<MandarinTerm, 'key'>[],
  examples: readonly Pick<ExampleRow, 'han' | 'mandarin'>[],
): LexiconFile['spoken'] {
  const spoken: LexiconFile['spoken'] = [];
  for (const key of new Set(terms.map((t) => t.key))) {
    const chars = [...key];
    const entries = lexicon.byMandarin(key).slice(0, MAX_SUGGESTIONS);
    // 本身也是台語詞目的（要點），檢查時不當成華語詞
    if (chars.length < 2 || entries.length === 0 || lexicon.byHan(key).length > 0) continue;
    // 換字之後本身就是詞目的（老闆 → 老板），例句沒有也列，所以只記「比較少用」
    const word = lexicon.borrowed.word(chars, 0, (end) => end === chars.length);
    const phrase = word ?? lexicon.borrowed.phrase(chars, 0, chars.length);
    if (!phrase || entries.some((owner) => lexicon.entry(owner).han === phrase.han)) continue;
    const sentences = examples.filter(({ mandarin }) => mandarinText(mandarin).includes(key));
    const times = (han: string) =>
      sentences.filter((e) => e.han.includes(han) && occursIn(lexicon, e.han, han)).length;
    const written = times(phrase.han);
    const own = Math.max(...entries.map((owner) => times(lexicon.entry(owner).han)));
    if (word ? own > written : written > 0) spoken.push([key, written > own ? 1 : 0]);
  }
  return spoken.sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * 記憶體詞表自己排不出來的華語詞：列哪些詞條、先列哪一個，和用華語找台語（mandarin_term）相同。
 * - 順序照例句調整過的；
 * - 有通行的說法不在對應華語裡的：「打架」的對應華語只有「相舂」，十個腔調都說「相拍」；
 * - 只有釋義這樣寫的，例句要過半也這樣說：「他們」→ 𪜶。其餘的不收：「才有」只出現在「佈田花」的釋義裡。
 */
export function listedTerms(moe: MoeData, terms: readonly MandarinTerm[]): LexiconFile['usage'] {
  const listed: LexiconFile['usage'] = [];
  const stated = new Map<string, number[]>();
  for (const [key, rows] of Map.groupBy(terms, (t) => t.key)) {
    const direct = rows.filter(({ kind }) => kind !== 'def' && kind !== 'local');
    if (direct.some((t) => t.moved || t.kind === 'common')) listed.push([key, direct.map((t) => t.entryId)]);
    const defined = rows.filter(({ kind }) => kind === 'def').map((t) => t.entryId);
    if (direct.length === 0 && [...key].length > 1 && defined.length > 0) stated.set(key, defined);
  }
  const known = new LongestMatch(new Set(terms.map(({ key }) => key)));
  const sentences = new Map<string, number>();
  const said = new Map<string, Map<number, number>>();
  for (const [example, used] of usedEntries(moe)) {
    for (const key of mandarinWords(example.mandarin, known)) {
      const entries = stated.get(key);
      if (!entries) continue;
      sentences.set(key, (sentences.get(key) ?? 0) + 1);
      const counts = said.get(key) ?? new Map<number, number>();
      said.set(key, counts);
      for (const id of entries) if (used.has(id)) counts.set(id, (counts.get(id) ?? 0) + 1);
    }
  }
  for (const [key, counts] of said) {
    const least = Math.max(USAGE.least.other, (sentences.get(key) ?? 0) * USAGE.share);
    const entries = [...counts].filter(([, times]) => times >= least).sort((a, b) => b[1] - a[1]);
    if (entries.length > 0) listed.push([key, entries.map(([id]) => id)]);
  }
  return listed.sort(([a], [b]) => (a < b ? -1 : 1));
}

/**
 * 正字檢查判斷「幾個單字合起來是不是別的詞」用的統計：例句裡單獨成詞的字各有幾次、詞的前後各接過哪些字，
 * 以及例句就這樣寫、聲音卻剛好像別的詞的片段。examples 可以只給一部分，供驗證時留下沒看過的句子。
 */
export function singleWords(
  file: LexiconFile,
  pinyin: PinyinFile,
  examples: readonly { han: string }[],
): LexiconFile['singles'] {
  const { headword } = new Lexicon(file, pinyin).scan;
  const count = (counts: Map<string, number>, key: string) => counts.set(key, (counts.get(key) ?? 0) + 1);
  const alone = new Map<string, number>();
  const around = new Map<string, { before: Map<string, number>; after: Map<string, number> }>();
  const texts = examples.map(({ han }) => [...searchText(han)]);
  for (const chars of texts) {
    for (const { from, to, key } of splitWords(chars, headword, () => true)) {
      if (key === null || to - from > MAX_CHARS) continue;
      if (to - from === 1) count(alone, key);
      const sides = around.get(key) ?? { before: new Map(), after: new Map() };
      count(sides.before, neighbour(chars, from - 1));
      count(sides.after, neighbour(chars, to));
      around.set(key, sides);
    }
  }
  const sorted = <T>(counts: ReadonlyMap<string, T>) => [...counts].sort(([a], [b]) => (a < b ? -1 : 1));
  const singles = {
    chars: file.singles.chars,
    alone: sorted(alone),
    seen: [],
    mandarin: file.singles.mandarin,
    around: sorted(around)
      .map(([key, { before, after }]) => packAround(key, before, after))
      .join('\n'),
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
        const known = fragment.every((char) => lexicon.byHan(char).length > 0);
        const sides = [neighbour(chars, from - 1), neighbour(chars, to)] as const;
        if (lexicon.byHan(key).length === 0 && runs.match(fragment, fragment, known, sides)) seen.add(key);
      }
    }
  }
  return { ...singles, seen: [...seen].sort() };
}

const ONLY_HAN = /^[\p{Script=Han}\p{Co}]{2,}$/u;

/**
 * 整段檢查直接認得的詞：教育部沒有收、其他辭典有的。公視照教育部的用字原則寫，全部算；
 * 其餘的要每個字教育部都有，而且沒有和教育部的詞目同音：「拍喙古」分不出是別的詞還是「拍喙鼓」的別的寫法
 */
export function wordsElsewhere(moe: MoeData, extended: readonly [ExtendedSource, ExtendedData][]): string[] {
  const sounds = new Set([...moe.entries.values()].flatMap((e) => e.readings.map((r) => r.keyTonal)));
  return extended.flatMap(([id, { entries }]) => {
    if (EXTENDED_SOURCES[id].isMoe) return [];
    return entries.flatMap(({ han, moeEntryId, readings, spelling }) => {
      const isSure =
        id === 'pts-taigi' ||
        (!spelling?.chars.length && (id === 'places' || !readings.some((r) => sounds.has(r.keyTonal))));
      return moeEntryId === null && isSure ? [spelling?.han ?? han] : [];
    });
  });
}

/**
 * 其他辭典的寫法 → 教育部收的同一個詞（莊腳 → 庄跤）。教育部的詞目、異用字、例句裡也這樣寫的不算別的寫法；
 * 華語文字裡也這樣寫的（連續、推倒）照華語詞處理，只出現一次的不算（「外場」的釋義說「稱莊腳為外場」）
 */
export function otherSpellings(moe: MoeData, rows: readonly ExtendedRow[]): LexiconFile['proper'] {
  const words = new Map<string, number | null>();
  for (const { han, moeEntryId } of rows) {
    if (moeEntryId === null || !ONLY_HAN.test(han)) continue;
    const key = searchKey(han);
    // 同一個寫法對到兩個詞的，不知道是哪一個
    words.set(key, words.has(key) && words.get(key) !== moeEntryId ? null : moeEntryId);
  }
  for (const { hanKey, hanVariants } of moe.entries.values()) {
    for (const key of [hanKey, ...hanVariants.map(searchKey)]) words.delete(key);
  }
  const official = moe.examples.map(({ han }) => searchKey(han)).join('\n');
  const mandarin = [
    ...moe.examples.map((x) => searchText(x.mandarin ?? '')),
    ...moe.senses.map((s) => searchText(s.definition)),
  ].join('\n');
  return [...words].flatMap(([key, id]): LexiconFile['proper'] =>
    id === null || official.includes(key) || mandarin.indexOf(key) !== mandarin.lastIndexOf(key)
      ? []
      : [[key, id]],
  );
}

/**
 * 其他辭典收的詞（用字和教育部相同），整段檢查卻會提醒的：監視器被猜成電眼、吉林被猜成責任。
 * 只收會被提醒的，其餘本來就認得，不必佔記憶體
 */
export function flaggedElsewhere(
  file: LexiconFile,
  pinyin: PinyinFile,
  words: Iterable<string>,
  sure: ReadonlySet<string>,
): string[] {
  const lexicon = new Lexicon(file, pinyin);
  const all = [...new Set([...words].filter((word) => ONLY_HAN.test(word)))];
  const found = new Set<string>();
  for (let at = 0; at < all.length; at += MANDARIN_BATCH) {
    const batch = all.slice(at, at + MANDARIN_BATCH);
    const { findings, soundSkipped } = checkText(lexicon, parseText(batch.join('\n'), 'plain'), {
      mode: 'taigi',
      minConfidence: 'low',
      customTerms: [],
    });
    if (soundSkipped) throw new Error('lexicon: MANDARIN_BATCH is too large');
    for (const { found: part, category, occurrences } of findings) {
      for (const { line } of occurrences) {
        const word = batch[line - 1] ?? '';
        // 整個詞就是華語詞、異用字的，或聲音像別的詞的，本來就該提醒；只有公視與地名的不算聲音
        if (part !== word || (category === 'sound_guess' && sure.has(word))) found.add(searchKey(word));
      }
    }
  }
  return [...found].sort();
}

/** 擋掉一批之後，同一句的其他片段可能又像別的詞，所以再看一次 */
const MANDARIN_PASSES = 2;
/** 一次檢查幾段文字。太多段會超過一次檢查的聲音比對上限，後面的就沒看 */
const MANDARIN_BATCH = 10;

/**
 * 辭典的華語文字（例句的翻譯、釋義）裡就這樣寫、聲音卻剛好像某個台語詞的片段。台語裡常夾著華語詞，
 * 這些不當成借音字：「鞋子」不是「細膩」。只收兩個字以上的：單字（嗎、它）本來就常拿來記台語的音。
 */
export function mandarinFragments(file: LexiconFile, pinyin: PinyinFile, texts: readonly string[]): string[] {
  const found = new Set<string>();
  let rest = [...new Set(texts)];
  for (let pass = 0; pass < MANDARIN_PASSES; pass++) {
    const lexicon = new Lexicon({ ...file, singles: { ...file.singles, mandarin: [...found] } }, pinyin);
    const misread: string[] = [];
    for (let at = 0; at < rest.length; at += MANDARIN_BATCH) {
      const batch = rest.slice(at, at + MANDARIN_BATCH);
      const { findings, soundSkipped } = checkText(lexicon, parseText(batch.join('\n'), 'plain'), {
        mode: 'taigi',
        minConfidence: 'low',
        customTerms: [],
      });
      if (soundSkipped) throw new Error('lexicon: MANDARIN_BATCH is too large');
      const guesses = findings.filter((f) => f.category === 'sound_guess' && [...f.found].length > 1);
      for (const guess of guesses) found.add(searchText(guess.found));
      if (guesses.length > 0) misread.push(...batch);
    }
    rest = misread;
  }
  return [...found].sort();
}

/** 沒有詞目用到、台語例句和它的華語翻譯卻寫同一個字的，多半是名字（阿瑄、朱元璋），不猜聲音 */
function nameChars({ entries, examples }: MoeData): string[] {
  const used = new Set([...entries.values()].flatMap(({ han }) => [...searchText(han)]));
  const names = examples.flatMap(({ han, mandarin }) =>
    [...searchText(han)].filter((char) => hasHan(char) && !used.has(char) && mandarin.includes(char)),
  );
  return [...new Set(names)];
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

interface Choice {
  tl: string;
  entryId: number;
  /** 詞條的第幾個讀法 */
  index: number;
  key: string;
}

/** 例句裡的一個詞，和它在這一句裡實際唸的讀音 */
interface Heard {
  example: ExampleRow;
  key: string;
  /** 前後的字 */
  before: string;
  after: string;
  /** 這個寫法的所有讀法，和這一句用的是第幾個 */
  choices: readonly Choice[];
  chosen: number;
}

/** 例句的漢字與拼音逐音節對齊，對不齊的句子不用；讀音不在詞條裡的詞略過。apart 是要拆開來看的詞目 */
function* heardWords(
  moe: MoeData,
  examples: readonly ExampleRow[],
  apart: ReadonlySet<string> = new Set(),
): Generator<Heard> {
  const readings = new Map<string, Choice[]>();
  for (const { id, han, readings: list } of [...moe.entries.values()].sort((a, b) => a.ord - b.ord)) {
    if (list.length === 0) continue;
    const key = searchKey(han);
    const all = readings.get(key) ?? [];
    all.push(...list.map((r, index) => ({ tl: r.tl, entryId: id, index, key: r.keyTonal })));
    readings.set(key, all);
  }
  const headwords = new LongestMatch(readings);
  for (const example of examples) {
    const { han, tl } = example;
    const spoken = syllablesOf(tl);
    const chars = [...han].map(searchText);
    const words = splitWords(chars, headwords, (key) => !apart.has(key)).map(({ from, to, key }) => ({
      from,
      to,
      key: key ?? '',
      size: (readings.get(key ?? '')?.[0]?.key ?? '').split('-').length,
    }));
    if (words.reduce((sum, w) => sum + w.size, 0) !== spoken.length) continue;
    let at = 0;
    for (const { from, to, key, size } of words) {
      const heard = spoken.slice(at, at + size).join('-');
      at += size;
      const choices = readings.get(key) ?? [];
      const chosen = choices.findIndex((r) => r.key === heard);
      if (chosen < 0) continue;
      yield {
        example,
        key,
        before: neighbour(chars, from - 1),
        after: neighbour(chars, to),
        choices,
        chosen,
      };
    }
  }
}

/** 例句的拼音，一個空格或標點隔開的一段算一個 */
const syllablesOf = (tl: string): string[] =>
  tl
    .split(/[\s\p{P}]+/u)
    .filter(Boolean)
    .map((t) => keyTonal(parseWord(t, { acceptPoj: false }) ?? []));

/**
 * 標音時要拆開來看的多字詞目：分詞選了它，例句唸的卻多半是別的音，至少 APART 次。
 * 附錄（車站、節氣）在例句裡從來不這樣唸的，一次就算：「十分」是一個車站，例句的「十分」都是十個分數。
 */
export function apartWords(file: LexiconFile, pinyin: PinyinFile, examples: readonly ExampleRow[]): string[] {
  const lexicon = new Lexicon(file, pinyin);
  const counts = new Map<string, { same: number; other: number }>();
  for (const { han, tl } of examples) {
    const chars = [...han];
    const spoken = syllablesOf(tl);
    const isHan = chars.map((char) => /[\p{Script=Han}\p{Co}]/u.test(char));
    // 一個漢字對一個音節的句子才對得準，只有十幾句不是
    if (isHan.filter(Boolean).length !== spoken.length) continue;
    const before = (at: number) => isHan.slice(0, at).filter(Boolean).length;
    for (const { from, to, key } of splitLine(lexicon, chars)) {
      if (key === null || to - from < 2) continue;
      const heard = spoken.slice(before(from), before(to)).join('-');
      const count = counts.get(key) ?? { same: 0, other: 0 };
      const isSame = lexicon.readingsOf(key).some(({ tl: own }) => syllablesOf(own).join('-') === heard);
      count[isSame ? 'same' : 'other']++;
      counts.set(key, count);
    }
  }
  return [...counts]
    .filter(([key, { same, other }]) => {
      return other > same && other >= (lexicon.isAppendix(key) ? 1 : APART);
    })
    .map(([key]) => key)
    .sort();
}

/** 每個例句用到哪些詞條：寫法與讀音都對得上的才算，對不齊的句子沒有 */
export function usedEntries(
  moe: MoeData,
  examples: readonly ExampleRow[] = moe.examples,
): Iterable<[ExampleRow, ReadonlySet<number>]> {
  if (examples !== moe.examples) return findUsed(moe, examples);
  // 整份例句要斷詞好幾秒，建置時好幾個地方都要用，只算一次
  const known = usedInAll.get(moe) ?? [...findUsed(moe, examples)];
  usedInAll.set(moe, known);
  return known;
}

const usedInAll = new WeakMap<MoeData, [ExampleRow, ReadonlySet<number>][]>();

function* findUsed(moe: MoeData, examples: readonly ExampleRow[]): Generator<[ExampleRow, Set<number>]> {
  let current: [ExampleRow, Set<number>] | null = null;
  for (const { example, choices, chosen } of heardWords(moe, examples)) {
    if (current?.[0] !== example) {
      if (current) yield current;
      current = [example, new Set()];
    }
    // 寫法與讀音都相同的詞條分不出是哪一個（「閣」koh 有樓閣與「又、再」兩條），都算
    const heard = choices[chosen]?.key;
    for (const choice of choices) if (choice.key === heard) current[1].add(choice.entryId);
  }
  if (current) yield current;
}

/**
 * 每個詞目在例句裡最常用的讀音；最常用的就是第一個讀音時不列。
 * examples 可以只給一部分，供驗證時留下沒看過的句子。
 */
export function usualReadings(
  moe: MoeData,
  examples = moe.examples,
  apart?: ReadonlySet<string>,
): LexiconFile['usual'] {
  const counts = new Map<string, { choices: readonly Choice[]; count: number[] }>();
  for (const { key, choices, chosen } of heardWords(moe, examples, apart)) {
    const known = counts.get(key) ?? { choices, count: choices.map(() => 0) };
    known.count[chosen] = (known.count[chosen] ?? 0) + 1;
    counts.set(key, known);
  }
  return [...counts].flatMap(([key, { choices, count }]): LexiconFile['usual'] => {
    const best = count.indexOf(Math.max(...count));
    const reading = choices[best];
    return best > 0 && reading ? [[key, reading.entryId, reading.index]] : [];
  });
}

/** 例句至少幾次唸成別的音，才算不是這個詞 */
const APART = 2;

/** 同一組前後字在例句裡至少要出現幾次、其中多少比例唸同一個音，才拿來決定讀音 */
export const NEARBY = { times: 2, share: 0.9 };

/**
 * 單字詞目有好幾個讀音時，隔壁是某個字就幾乎都唸同一個音的：「遐」在「大」前面唸 hiah，在「佇」後面唸 hia。
 * 只從辭典例句統計。examples 可以只給一部分，供驗證時留下沒看過的句子。
 */
export function nearbyReadings(
  moe: MoeData,
  examples = moe.examples,
  apart?: ReadonlySet<string>,
  { times, share } = NEARBY,
): LexiconFile['nearby'] {
  type Side = Map<string, number[]>;
  const chars = new Map<string, { choices: readonly Choice[]; after: Side; before: Side }>();
  for (const { key, before, after, choices, chosen } of heardWords(moe, examples, apart)) {
    if ([...key].length !== 1 || new Set(choices.map((c) => c.key)).size < 2) continue;
    const known = chars.get(key) ?? { choices, after: new Map(), before: new Map() };
    chars.set(key, known);
    for (const [side, char] of [
      [known.after, after],
      [known.before, before],
    ] as const) {
      const count = side.get(char) ?? choices.map(() => 0);
      count[chosen] = (count[chosen] ?? 0) + 1;
      side.set(char, count);
    }
  }
  return [...chars]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .flatMap(([key, { choices, after, before }]) => {
      const deciding = (side: Side, chosen: number) =>
        [...side]
          .filter(([, count]) => {
            const n = count[chosen] ?? 0;
            const total = count.reduce((sum, c) => sum + c, 0);
            return total >= times && n / total >= share;
          })
          .map(([char]) => char || EDGE)
          .sort()
          .join('');
      return choices.flatMap(({ tl }, chosen): LexiconFile['nearby'] => {
        const [next, previous] = [deciding(after, chosen), deciding(before, chosen)];
        return next || previous ? [[key, tl, next, previous]] : [];
      });
    });
}

/**
 * 學科術語與擴充詞庫的記憶體詞表，寫成 extended.tsv（格式見 src/core/extended.ts）。與教育部詞條相同的不放；
 * 同一來源裡漢字與讀音都相同的併成一筆，兩個來源都有的只留前一個來源的（學科術語排第一）。
 */
export function buildExtended(extended: readonly [ExtendedSource, ExtendedData][]): ExtendedFile {
  const { syllables, indexOf } = syllableTable();
  const entries = new Map<string, RawExtended>();
  /** 學科術語已經有的寫法與讀音：擴充詞庫同一個寫法、同一個讀音的不再放一次 */
  const translated = new Set<string>();
  const spoken = (han: string, readings: readonly { keyTonal: string }[]) =>
    readings.map((r) => `${searchKey(han)}|${r.keyTonal}`);
  extended.forEach(([id, data], source) => {
    for (const row of data.entries) {
      const { han: original, readings, mandarin, moeEntryId, spelling = null } = row;
      if (moeEntryId !== null) continue;
      const han = spelling?.han ?? original;
      if (EXTENDED_SOURCES[id].isMoe) for (const word of spoken(han, readings)) translated.add(word);
      else if (spoken(han, readings).some((word) => translated.has(word))) continue;
      const key = `${searchKey(han)}|${readings.map((r) => r.keyTonal).join('/')}`;
      let entry = entries.get(key);
      if (!entry) {
        const list = readings.map((r): [string, number[]] => [r.tl, r.keyTonal.split('-').map(indexOf)]);
        entry = [source, original, list, [], spelling];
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
/**
 * 華語翻譯有這個詞的例句夠多，台語卻很少照寫的，是偶然：「事情」428 句只有 1 句照寫，其他是「代誌」。
 * 常見但多半不照寫、確實也說得通的（「無法」68 句有 9 句）留著
 */
const RARELY_KEPT = { sentences: 30, share: 0.1 } as const;
/** 華語翻譯有這個詞的例句有這麼多句，台語一次都沒有這串字的，就算後面接得成別的詞也是華語：「那個人」的「那個」 */
const CLEAR_SENTENCES = 20;

/**
 * 對應華語裡，教育部的台語例句也這樣寫的詞（兩個字以上、本身不是詞目）。
 * 碰巧由前後兩個詞湊成的不算：「知道」只出現在「著知道理」，「生意」只出現在「發生意外」。
 */
function sharedWords(
  moe: MoeData,
  gloss: GlossData | null,
  listed: LexiconFile['usage'],
): { words: string[]; clear: string[] } {
  const headwords = new Set([...moe.entries.values()].map((e) => searchKey(e.han)));
  const terms = new Set([...(gloss?.terms.values() ?? [])].flat().map(mandarinKey));
  for (const [key] of listed) terms.add(key);
  const headword = new LongestMatch(headwords);
  const shared = new Set<string>();
  // 「坎坎坷坷」疊字之前就是「坎坷」，不必換
  for (const [id, words] of gloss?.terms ?? []) {
    const han = searchKey(moe.entries.get(id)?.han ?? '');
    for (const term of words.map(mandarinKey)) {
      if ([...term].map((char) => char + char).join('') === han) shared.add(term);
    }
  }
  const doubled = new Set(shared);
  for (const { han } of moe.examples) {
    const chars = [...searchText(han)];
    for (const { from } of splitWords(chars, headword, () => true)) {
      for (let to = from + 2; to <= Math.min(from + MAX_SHARED, chars.length); to++) {
        const term = chars.slice(from, to).join('');
        const key = mandarinKey(term);
        if (!terms.has(key) || headwords.has(term) || shared.has(key)) continue;
        const inside = Array.from({ length: to - from - 1 }, (_, k) => from + 1 + k);
        if (inside.every((i) => headword.at(chars, i, (end) => end > to) === 0)) shared.add(key);
      }
    }
  }
  const texts = moe.examples.map((e) => [mandarinText(e.mandarin), mandarinText(e.han)] as const);
  const written = texts.map(([, han]) => han).join('\n');
  const sentences = (term: string) => texts.filter(([mandarin]) => mandarin.includes(term));
  const isKept = (term: string) => {
    const said = sentences(term);
    const kept = said.filter(([, han]) => han.includes(term)).length;
    return said.length < RARELY_KEPT.sentences || kept >= said.length * RARELY_KEPT.share;
  };
  const isClear = (term: string) =>
    [...term].length > 1 && !written.includes(term) && sentences(term).length >= CLEAR_SENTENCES;
  // 「們」「很」「嗎」：台語的詞目和例句都沒有這個字
  const used = new Set([...headwords, ...moe.examples.map((e) => e.han)].map(mandarinText).join(''));
  const counts = new Map<string, number>();
  for (const { mandarin } of moe.examples) {
    for (const char of new Set(mandarinText(mandarin))) counts.set(char, (counts.get(char) ?? 0) + 1);
  }
  const chars = [...counts].flatMap(([char, n]) =>
    n >= CLEAR_SENTENCES && !used.has(char) && /\p{Script=Han}/u.test(char) ? [char] : [],
  );
  return {
    words: [...shared].filter((term) => doubled.has(term) || isKept(term)).sort(),
    clear: [...[...terms].filter((term) => !headwords.has(term) && isClear(term)), ...chars].sort(),
  };
}

/** 對照表裡，華語的聲母、韻母各對到台語的哪些聲母、韻母幾次。每個字只看第一個華語讀音 */
function soundCounts(variants: readonly VariantRow[], pinyin: PinyinFile): SoundsFile {
  const reader = new HanziReader(pinyin, () => []);
  const initials: Record<string, Record<string, number>> = {};
  const rimes: Record<string, Record<string, number>> = {};
  const add = (table: Record<string, Record<string, number>>, from: string, to: string) => {
    table[from] ??= {};
    const row = table[from];
    row[to] = (row[to] ?? 0) + 1;
  };
  for (const { variant, type, targets } of variants) {
    const chars = [...variant];
    const spoken = targets.flatMap(({ tl }) => parseWord(tl, { acceptPoj: false }) ?? []);
    // 借義的不是借音；字數和音節數不同的對不起來
    if (type === 'semantic' || spoken.length !== chars.length) continue;
    chars.forEach((char, i) => {
      const [read] = reader.read(char);
      const syllable = spoken[i];
      if (!read || !syllable) return;
      add(initials, read.initial, syllable.initial);
      add(rimes, queryRime(read), wordRime(syllable));
    });
  }
  return { initials, rimes };
}

/** 換回一般用字的寫法，詞目最長、最短幾個字。兩個字的太容易剛好湊成華語（「總說」「要護」） */
const DERIVED_CHARS = { min: 3, max: 4 };

/**
 * 華語句子裡夾的台語詞，還可能寫成什麼樣子：教育部收錄的異用字（「嘴齒」「庄腳」），
 * 以及把正字換回單字對照表的一般用字（「鬥跤手」→「逗腳手」）。
 * 辭典自己就這樣寫的不收：例句（「相共」）、例句的華語翻譯與釋義出現過的；對應華語、斷詞當成一個華語詞的也不收。
 */
function spelledOtherwise(
  moe: MoeData,
  gloss: GlossData | null,
  variants: readonly VariantRow[],
  singles: readonly SingleRow[],
): LexiconFile['spelled'] {
  const found = new Map<string, { type: VariantType | null; entryIds: number[] }>();
  const add = (written: string, type: VariantType | null, entryId: number) => {
    const known = found.get(written);
    if (!known) found.set(written, { type, entryIds: [entryId] });
    else if (known.type === type && !known.entryIds.includes(entryId)) known.entryIds.push(entryId);
  };
  const entries = [...moe.entries.values()].sort((a, b) => a.ord - b.ord);
  for (const { id, hanVariants } of entries) {
    for (const written of hanVariants.map(searchKey)) if ([...written].length > 1) add(written, null, id);
  }
  const usual = Map.groupBy(singles, ({ target }) => target.han);
  for (const { id, han, type } of entries) {
    const chars = [...searchKey(han)];
    if (chars.length < DERIVED_CHARS.min || chars.length > DERIVED_CHARS.max) continue;
    // 臺華共同詞不換：「滿面春風」換成「滿臉春風」還是華語
    if (type !== '主詞目') continue;
    let forms: { text: string; type: VariantType | null }[] = [{ text: '', type: null }];
    for (const char of chars) {
      forms = forms.flatMap((form) => [
        { ...form, text: form.text + char },
        ...(usual.get(char) ?? []).map((row) => ({
          text: form.text + row.char,
          type: form.type ?? row.type,
        })),
      ]);
    }
    for (const form of forms) if (form.type) add(form.text, form.type, id);
  }

  const headwords = new Set(entries.map((e) => searchKey(e.han)));
  const known = new Set([
    ...headwords,
    ...variants.map((v) => searchText(v.variant)),
    ...[...(gloss?.terms.values() ?? [])].flat().map(searchText),
  ]);
  const official = [
    ...moe.examples.flatMap((e) => [e.han, e.mandarin ?? '']),
    ...moe.senses.map((s) => s.definition),
  ]
    .map(searchText)
    .join('\n');
  const segmenter = new Intl.Segmenter('zh-Hant', { granularity: 'word' });
  const out: LexiconFile['spelled'] = [];
  for (const [written, { type, entryIds }] of found) {
    if (known.has(written) || official.includes(written)) continue;
    const words = [...segmenter.segment(written)].map(({ segment }) => segment);
    if (words.length === 1) continue;
    // 寫法和正字不同的那幾個字本身就是華語詞的一部分：「心裡｜話」多半真的是在說心裡話
    const targets = entryIds.map((id) => new Set(searchKey(moe.entries.get(id)?.han ?? '')));
    const isMandarin = targets.every((chars) =>
      words.some(
        (word) => [...word].length > 1 && !headwords.has(word) && [...word].some((c) => !chars.has(c)),
      ),
    );
    out.push([written, type, [...written].length > 2 && !isMandarin ? 1 : 0, entryIds]);
  }
  return out;
}
