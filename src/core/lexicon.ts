/**
 * 記憶體詞表：以音找字、正字檢查、漢字標音用。內容由 scripts/lib/lexicon.ts 產生，文字一律是來源原文。
 * 規格：docs/06-architecture.md 第 4 節。
 */
import type { WordReading } from './annotate.ts';
import { Borrowed, type BorrowedFile } from './borrowed.ts';
import type { QuerySyllable } from './distance.ts';
import { ALTERNATIVE, HanziReader, type PinyinFile } from './hanzi.ts';
import { Likeness, type SoundsFile } from './likeness.ts';
import { LongestMatch } from './longest.ts';
import { COMMON_DIALECTS, closeness, phrases } from './mandarin.ts';
import { Matcher, prior, type Word } from './match.ts';
import type { Reading, ReadingKind, Register } from './reading.ts';
import { Singles, type SinglesFile } from './singles.ts';
import { searchKey, searchText, stripHanMarks } from './text.ts';
import { keyTonal, parseSyllable, parseWord, type Syllable } from './tl.ts';

export const READING_KINDS = ['main', 'alt', 'colloquial', 'contracted'] as const satisfies ReadingKind[];

/** 讀音：拼音、種類（READING_KINDS 的位置）、文白註記、漢字說明、各音節在總表的序號 */
export type RawReading = [
  tl: string,
  kind: number,
  register: Register,
  note: string | null,
  syllables: number[],
];
export type RawEntry = [
  id: number,
  han: string,
  type: number,
  freq: number,
  categories: string,
  readings: RawReading[],
  mandarin: string[],
  definitions: string[],
  hanVariants: string[],
];

export type VariantType = 'homophone' | 'semantic' | 'variant';
export type RawVariant = [
  variant: string,
  type: VariantType,
  scanSafe: 0 | 1,
  alsoMandarin: 0 | 1,
  note: string | null,
  targets: [entryId: number, han: string, tl: string][],
];

export interface Spelled {
  /** null 是教育部收錄的異用字 */
  type: VariantType | null;
  sure: boolean;
  entryIds: readonly number[];
}

export interface LexiconFile {
  /** 音節總表，完整數字調 */
  syllables: string[];
  /** 詞目類型，位置就是排序值 */
  types: string[];
  /** 依詞目編號排列 */
  entries: RawEntry[];
  /** 俗寫對照表 */
  variants: RawVariant[];
  /** 對應華語裡，台語例句也這樣寫的詞（「我的」「日本」）：正字檢查不當成華語詞 */
  shared: string[];
  /**
   * 漢字標音用：辭典例句裡最常用的讀音不是第一個讀音的詞目，如「人」最常唸 lâng 而不是 jîn。
   * 詞目的查詢鍵、詞目編號、第幾個讀法
   */
  usual: [key: string, entryId: number, reading: number][];
  /** 對應華語 → 詞條，官方「詞彙比較」的十個腔調裡有幾個這樣說 */
  survey: [mandarin: string, entryId: number, dialects: number][];
  /**
   * 華語裡夾台語時找得出來的其他寫法：教育部的異用字（type 是 null），和把單字對照表的字換回去的寫法。
   * 一般華語文字會出現的已經去掉；sure 是 0 的只給低信心
   */
  spelled: [written: string, type: VariantType | null, sure: 0 | 1, entryIds: number[]][];
  /** 以音找字用：對照表裡華語的音實際對到台語的哪些音 */
  sounds: SoundsFile;
  /** 正字檢查用：例句裡單字詞的統計 */
  singles: SinglesFile;
  /** 正字檢查用：單字對照表與前後字的統計 */
  borrowed: BorrowedFile;
}

/** 詞條摘要；欄位與 store 的 Entry 相同的部分意思也相同 */
export interface LexEntry {
  id: number;
  han: string;
  isSubstitute: boolean;
  type: string;
  categories: string;
  readings: Reading[];
  senses: { definition: string }[];
  mandarin: string[];
  sourceId: 'moe';
}

/** 俗寫對照表的一列 */
export interface Variant {
  variant: string;
  type: VariantType;
  scanSafe: boolean;
  alsoMandarin: boolean;
  note: string | null;
  /** 正字的各個成分；多數只有一個 */
  targets: { entryId: number; han: string; tl: string }[];
}

function without(words: ReadonlyMap<string, unknown>, excluded: readonly string[]): Map<string, unknown> {
  const rest = new Map(words);
  for (const word of excluded) rest.delete(word);
  return rest;
}

export class Lexicon {
  /** 俗寫 → 對照表的一列 */
  readonly variants: ReadonlyMap<string, Variant>;
  /** 對照表以外、華語裡夾台語時找得出來的寫法 → 詞條編號 */
  readonly spelled: ReadonlyMap<string, Spelled>;
  readonly syllables: readonly Syllable[];
  /** 整詞比對；命中結果的 owner 就是詞條位置 */
  readonly matcher: Matcher;
  /** 掃描文字用。詞目、異用字、對應華語的比對對象要先經過 searchText，對照表用原文 */
  readonly scan: Readonly<
    Record<'headword' | 'hanVariant' | 'mandarin' | 'variant' | 'spelled', LongestMatch>
  >;
  readonly hanzi: HanziReader;
  readonly singles: Singles;
  readonly borrowed: Borrowed;
  readonly #file: LexiconFile;
  readonly #indexOfId = new Map<number, number>();
  /** 詞目的查詢鍵 → 詞條位置，類型與常用度優先的在前 */
  readonly #headwords: ReadonlyMap<string, number[]>;
  readonly #hanVariants: ReadonlyMap<string, number[]>;
  readonly #glosses: ReadonlyMap<string, number[]>;
  /** #glosses 裡已經排過順序的鍵 */
  readonly #ranked = new Set<string>();
  readonly #usual: ReadonlyMap<string, readonly [entryId: number, reading: number]>;
  /** 對應華語 → 詞條編號 → 幾個腔調這樣說 */
  readonly #survey: ReadonlyMap<string, ReadonlyMap<number, number>>;
  /** 可以拿來比對意思提示的文字：對應華語與釋義 */
  readonly #meanings = new Map<number, string>();

  constructor(file: LexiconFile, pinyin: PinyinFile) {
    this.#file = file;
    this.syllables = file.syllables.map((text): Syllable => {
      const syllable = parseSyllable(text, { acceptPoj: false });
      if (!syllable) throw new Error(`lexicon: invalid syllable ${text}`);
      return syllable;
    });

    const words: Word[] = [];
    file.entries.forEach(([id, , , , , readings], owner) => {
      this.#indexOfId.set(id, owner);
      readings.forEach(([, , , , syllables], reading) => {
        words.push({ owner, reading, syllables });
      });
    });
    const priors = Float64Array.from(file.entries, ([, , type, freq]) => prior(freq, type));
    this.matcher = new Matcher(this.syllables, words, priors, {
      likeness: new Likeness(file.sounds, this.syllables),
      han: (owner) => stripHanMarks(file.entries[owner]?.[1] ?? ''),
    });
    const maxFrequency = file.entries.reduce(
      (max, [, han, , freq]) => (han.length > 1 ? Math.max(max, freq) : max),
      0,
    );
    this.singles = new Singles(file.singles, maxFrequency);

    this.#headwords = this.#index(([, han]) => [han], searchKey);
    this.#hanVariants = this.#index((e) => e[8], searchKey);
    this.#glosses = this.#index((e) => e[6], searchText);
    this.#usual = new Map(file.usual.map(([key, entryId, reading]) => [key, [entryId, reading]]));
    const survey = new Map<string, Map<number, number>>();
    for (const [term, id, dialects] of file.survey) {
      survey.set(term, (survey.get(term) ?? new Map<number, number>()).set(id, dialects));
    }
    this.#survey = survey;
    this.variants = new Map(
      file.variants.map(([variant, type, scanSafe, alsoMandarin, note, targets]) => [
        variant,
        {
          variant,
          type,
          scanSafe: scanSafe === 1,
          alsoMandarin: alsoMandarin === 1,
          note,
          targets: targets.map(([entryId, han, tl]) => ({ entryId, han, tl })),
        },
      ]),
    );

    this.spelled = new Map(
      file.spelled.map(([written, type, sure, entryIds]) => [written, { type, sure: sure === 1, entryIds }]),
    );

    this.scan = {
      headword: new LongestMatch(this.#headwords),
      hanVariant: new LongestMatch(this.#hanVariants),
      mandarin: new LongestMatch(without(this.#glosses, file.shared)),
      variant: new LongestMatch(this.variants),
      spelled: new LongestMatch(this.spelled),
    };
    this.borrowed = new Borrowed(file.borrowed, this.scan.headword);
    this.hanzi = new HanziReader(pinyin, (char) => this.#syllablesOf(char));
  }

  #index(textsOf: (entry: RawEntry) => readonly string[], key: (text: string) => string) {
    const index = new Map<string, number[]>();
    this.#file.entries.forEach((entry, owner) => {
      for (const text of textsOf(entry)) {
        const list = index.get(key(text));
        if (!list) index.set(key(text), [owner]);
        else if (!list.includes(owner)) list.push(owner);
      }
    });
    const order = (owner: number) => {
      const [, , type = 0, freq = 0] = this.#file.entries[owner] ?? [];
      return type * 1e6 - freq;
    };
    for (const list of index.values()) if (list.length > 1) list.sort((a, b) => order(a) - order(b) || a - b);
    return index;
  }

  /** 網路上常拿來代替正字的單字，照對照表當成那個正字來讀：呷 → 食、麥 → 莫、黑 → 烏 */
  usualReadings(char: string): QuerySyllable[] {
    const variant = this.variants.get(char);
    const targets = [
      ...(variant?.targets.map(({ tl }) => ({ tl, type: variant.type })) ?? []),
      ...(this.borrowed.targets.get(char) ?? []),
    ];
    return targets.flatMap(({ tl, type }) => {
      const syllable = parseSyllable(tl, { acceptPoj: false });
      if (!syllable) return [];
      const { initial, vowel, nasal, coda } = syllable;
      return [{ initial, vowel, nasal, coda, tone: null, penalty: type === 'semantic' ? ALTERNATIVE : 0 }];
    });
  }

  /** 一個字作為單字詞目的全部讀音，文讀與白讀都收 */
  #syllablesOf(char: string): Syllable[] {
    return this.byHan(char).flatMap((owner) =>
      (this.#file.entries[owner]?.[5] ?? []).flatMap(([, , , , ids]) => {
        const only = ids.length === 1 ? this.syllables[ids[0] ?? -1] : undefined;
        return only ? [only] : [];
      }),
    );
  }

  get size(): number {
    return this.#file.entries.length;
  }

  /** 詞條在詞表裡的位置 */
  indexOf(id: number): number | undefined {
    return this.#indexOfId.get(id);
  }

  /** 詞條在例句裡出現幾次 */
  frequency(owner: number): number {
    return this.#file.entries[owner]?.[3] ?? 0;
  }

  /** 帶調音節相同的讀法是第幾個；沒有時回第一個 */
  readingOf(owner: number, tl: string): number {
    const key = keyTonal(parseWord(tl, { acceptPoj: false }) ?? []);
    const index = (this.#file.entries[owner]?.[5] ?? []).findIndex(
      ([, , , , ids]) => ids.map((i) => this.#file.syllables[i]).join('-') === key,
    );
    return Math.max(0, index);
  }

  /** 某個讀法有幾個音節 */
  syllableCount(owner: number, reading: number): number {
    return this.#file.entries[owner]?.[5][reading]?.[4].length ?? 0;
  }

  /** 詞條的第幾個讀法 */
  reading(owner: number, index: number): Reading {
    const reading = this.entry(owner).readings[index];
    if (!reading) throw new Error('lexicon: no such reading');
    return reading;
  }

  entry(owner: number): LexEntry {
    const raw = this.#file.entries[owner];
    if (!raw) throw new Error('lexicon: no such entry');
    const [id, han, type, , categories, readings, mandarin, definitions] = raw;
    return {
      id,
      han,
      isSubstitute: han.includes('【替】'),
      type: this.#file.types[type] ?? '',
      categories,
      readings: readings.map(([tl, kind, register, note]) => ({
        tl,
        kind: READING_KINDS[kind] ?? 'main',
        register,
        note,
      })),
      senses: definitions.map((definition) => ({ definition })),
      mandarin,
      sourceId: 'moe',
    };
  }

  /** 詞目相同（「台」「臺」視為同一字）的詞條位置 */
  byHan(han: string): readonly number[] {
    return this.#headwords.get(searchKey(han)) ?? [];
  }

  /** 詞目的全部讀音，含同形的各個詞條；例句裡最常用的排第一。key 必須先經過 searchKey。 */
  readingsOf(key: string): WordReading[] {
    const usual = this.#usual.get(key);
    const list: WordReading[] = [];
    for (const owner of this.#headwords.get(key) ?? []) {
      const [entryId = 0, , type, , , readings = [], , definitions = []] = this.#file.entries[owner] ?? [];
      readings.forEach(([tl, , register], index) => {
        const first = usual?.[0] === entryId && usual[1] === index;
        const definition = definitions[0] ?? null;
        list[first ? 'unshift' : 'push']({ entryId, tl, register, main: type === 0, definition });
      });
    }
    return list;
  }

  /** 教育部收錄的異用字相同的詞條位置 */
  byHanVariant(han: string): readonly number[] {
    return this.#hanVariants.get(searchKey(han)) ?? [];
  }

  /** 對應華語完全相同的詞條位置，意思最貼近的在前（順序和用華語找台語相同） */
  byMandarin(term: string): readonly number[] {
    const key = searchText(term);
    const owners = this.#glosses.get(key) ?? [];
    if (owners.length < 2 || this.#ranked.has(key)) return owners;
    const ranks = new Map(
      owners.map((owner) => {
        const [id = 0, han = '', type = 0, freq = 0, , , mandarin = [], definitions = []] =
          this.#file.entries[owner] ?? [];
        const sense = definitions.findIndex((d) => [...phrases(d)].some((p) => searchText(p) === key)) + 1;
        const dialects = this.#survey.get(key)?.get(id) ?? 0;
        const score = closeness(key, { han, freq, meanings: mandarin.length, sense, dialects });
        return [owner, [dialects >= COMMON_DIALECTS ? 0 : type, score]] as const;
      }),
    );
    const rank = (owner: number) => ranks.get(owner) ?? [0, 0];
    owners.sort((a, b) => rank(a)[0] - rank(b)[0] || rank(b)[1] - rank(a)[1] || a - b);
    this.#ranked.add(key);
    return owners;
  }

  /** 對應華語是否出現在這串字裡，例如「真歹勢」的提示「真不好意思」包含「不好意思」。text 必須先經過 searchText。 */
  isPartOf(owner: number, text: string): boolean {
    return (this.#file.entries[owner]?.[6] ?? []).some((term) => text.includes(searchText(term)));
  }

  /** 對應華語或釋義是否包含這串字。hint 必須先經過 searchText。 */
  means(owner: number, hint: string): boolean {
    let text = this.#meanings.get(owner);
    if (text === undefined) {
      const entry = this.#file.entries[owner];
      text = searchText([...(entry?.[6] ?? []), ...(entry?.[7] ?? [])].join('\n'));
      this.#meanings.set(owner, text);
    }
    return text.includes(hint);
  }
}
