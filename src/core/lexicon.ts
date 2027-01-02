/**
 * 記憶體詞表：以音找字、正字檢查、漢字標音用。內容由 scripts/lib/lexicon.ts 產生，文字一律是來源原文。
 * 每種工具只用到其中幾種索引，所以每一種都等第一次用到才建：剛啟動的執行個體少等，也少佔記憶體。
 * 規格：docs/06-architecture.md 第 4 節。
 */

import type { WordReading } from './annotate.ts';
import { Borrowed, type BorrowedFile } from './borrowed.ts';
import type { QuerySyllable } from './distance.ts';
import { ALTERNATIVE, HanziReader, type PinyinFile } from './hanzi.ts';
import { lazy } from './lazy.ts';
import { Likeness, type SoundsFile } from './likeness.ts';
import { LongestMatch } from './longest.ts';
import { COMMON_DIALECTS, closeness, phrases } from './mandarin.ts';
import { Matcher, prior, type Word } from './match.ts';
import type { Reading, ReadingKind, Register } from './reading.ts';
import { Singles, type SinglesFile } from './singles.ts';
import type { Part } from './stops.ts';
import { mandarinKey, mandarinText, searchKey, searchText, stripHanMarks } from './text.ts';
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

/** LexiconFile.parts.of 的字碼從這裡開始：避開控制字元與引號 */
export const PART_BASE = 0x30;

/** LexiconFile.nearby 裡代表「沒有字」：句子的開頭、結尾，或隔壁是標點 */
export const EDGE = ' ';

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
  /** 很常見、台語例句一次都沒有這樣寫的華語詞與字：後面的字接得成別的詞也不影響（那個人、們） */
  clear: string[];
  /**
   * 漢字標音用：辭典例句裡最常用的讀音不是第一個讀音的詞目，如「人」最常唸 lâng 而不是 jîn。
   * 詞目的查詢鍵、詞目編號、第幾個讀法
   */
  usual: [key: string, entryId: number, reading: number][];
  /**
   * 漢字標音用：單字詞目有好幾個讀音時，哪些字接在後面、前面就唸這一個（字直接連著寫，EDGE 是沒有字）。
   * 由辭典例句統計，只列幾乎都唸同一個音的
   */
  nearby: [char: string, tl: string, after: string, before: string][];
  /**
   * 漢字標音用：例句裡這幾個字多半不是這個詞的多字詞目。「有通」ū-thong 是一個詞（行得通），
   * 但例句的「有通食」都唸 ū thang，所以句子裡拆開來看
   */
  apart: string[];
  /**
   * 連讀變調判斷停頓用：每個詞條各義項的詞性（sets 是用到的組合，如 vn；of 的第幾個字就是第幾個詞條，
   * 字碼減 PART_BASE 是組合的位置），和辭典沒有當詞目、例句與術語裡寫成一個詞的專有名詞（臺灣、荷蘭人）
   */
  parts: { sets: string[]; of: string };
  names: string[];
  /** 漢字標音用：辭典沒有收、整個詞的唸法和逐段標的不同的詞（斷層 tuān-tsân），packWhole 的格式 */
  whole: string;
  /** 對應華語 → 詞條，官方「詞彙比較」的十個腔調裡有幾個這樣說 */
  survey: [mandarin: string, entryId: number, dialects: number][];
  /** 這裡排不出順序、或對應華語裡沒有的華語詞 → 詞條編號，依序（和用華語找台語相同） */
  usage: [mandarin: string, entryIds: number[]][];
  /**
   * 辭典有對應詞條的華語詞，換掉借義的字拼出來的寫法（是不是 → 是毋是）例句也這樣講的。
   * first 是 1：例句裡比那些詞條還常用。不在這裡的是例句沒講過的
   */
  spoken: [mandarin: string, first: 0 | 1][];
  /**
   * 華語裡夾台語時找得出來的其他寫法：教育部的異用字（type 是 null），和把單字對照表的字換回去的寫法。
   * 一般華語文字會出現的已經去掉；sure 是 0 的只給低信心
   */
  spelled: [written: string, type: VariantType | null, sure: 0 | 1, entryIds: number[]][];
  /**
   * 正字檢查用：其他辭典收的詞，用字和教育部相同，但這裡的比對會把它當成錯字的（監視器、吉林）。
   * 教育部沒有這個詞不代表寫錯，所以認得就好，不提建議
   */
  elsewhere: string[];
  /**
   * 整段檢查用：其他辭典的寫法（查詢鍵）→ 教育部收的同一個詞的編號（莊腳 → 庄跤）。
   * 教育部的文字裡也這樣寫的、華語也這樣寫的不收
   */
  proper: [han: string, entryId: number][];
  /** 以音找字用：對照表裡華語的音實際對到台語的哪些音 */
  sounds: SoundsFile;
  /** 正字檢查用：例句裡單字詞的統計 */
  singles: SinglesFile;
  /** 正字檢查用：單字對照表與前後字的統計 */
  borrowed: BorrowedFile;
}

/** 整個詞怎麼唸，和出自哪裡：教育部的詞條、學科術語、例句，或地名詞庫 */
export interface WholeReading {
  tl: string;
  kind: 'entry' | 'term' | 'example' | 'place';
  /** 教育部的哪一個詞條或術語這樣寫；整段就是這個詞、是例句或地名時是空的 */
  where: string;
  /** 那一段文字屬於哪個詞條；術語和地名沒有 */
  entryId: number | null;
}

/** 一行一個詞，用 Tab 分開。兩千多個詞各做一個物件要多佔一倍記憶體，用到標音才讀 */
export const packWhole = (words: ReadonlyMap<string, WholeReading>): string =>
  [...words]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, { tl, kind, where, entryId }]) => [key, tl, kind, where, entryId ?? ''].join('\t'))
    .join('\n');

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

/** 每個讀法一個 */
function* wordsOf(entries: readonly RawEntry[]): Generator<Word> {
  for (let owner = 0; owner < entries.length; owner++) {
    const readings = entries[owner]?.[5] ?? [];
    for (let reading = 0; reading < readings.length; reading++) {
      yield { owner, reading, syllables: readings[reading]?.[4] ?? [] };
    }
  }
}

/** 幾份索引合起來、再去掉 excluded 的詞。直接查原本的索引，不複製：華語詞有兩萬多個，複製一份要多佔 1 MB 以上 */
function wordsIn(indexes: readonly ReadonlyMap<string, unknown>[], excluded: ReadonlySet<string>) {
  return {
    *keys(): Generator<string> {
      for (const index of indexes) for (const word of index.keys()) if (!excluded.has(word)) yield word;
    },
    has: (word: string): boolean => !excluded.has(word) && indexes.some((index) => index.has(word)),
  };
}

type ScanTarget = 'headword' | 'hanVariant' | 'mandarin' | 'variant' | 'spelled' | 'elsewhere' | 'proper';

export class Lexicon {
  readonly #file: LexiconFile;
  readonly #pinyin: PinyinFile;
  /** 掃描文字用。詞目、異用字、對應華語的比對對象要先經過 searchText，對照表用原文 */
  readonly scan: Readonly<Record<ScanTarget, LongestMatch>>;
  /** #glosses 裡已經排過順序的鍵 */
  readonly #ranked = new Set<string>();
  /** 可以拿來比對意思提示的文字：對應華語與釋義 */
  readonly #meanings = new Map<number, string>();

  readonly #proper = lazy(() => new Map(this.#file.proper));

  readonly #syllables = lazy(() =>
    this.#file.syllables.map((text): Syllable => {
      const syllable = parseSyllable(text, { acceptPoj: false });
      if (!syllable) throw new Error(`lexicon: invalid syllable ${text}`);
      return syllable;
    }),
  );
  readonly #matcher = lazy(() => {
    const { entries, sounds } = this.#file;
    const priors = Float64Array.from(entries, ([, , type, freq]) => prior(freq, type));
    return new Matcher(this.syllables, wordsOf(entries), priors, {
      likeness: new Likeness(sounds, this.syllables),
      han: (owner) => stripHanMarks(entries[owner]?.[1] ?? ''),
    });
  });
  readonly #hanzi = lazy(() => new HanziReader(this.#pinyin, (char) => this.#syllablesOf(char)));
  readonly #singles = lazy(() => {
    const maxFrequency = this.#file.entries.reduce(
      (max, [, han, , freq]) => (han.length > 1 ? Math.max(max, freq) : max),
      0,
    );
    return new Singles(this.#file.singles, maxFrequency);
  });
  readonly #names = lazy(() => new Set(this.#file.names));
  readonly #whole = lazy(() => {
    const lines = this.#file.whole.split('\n').filter((line) => line !== '');
    return new Map(lines.map((line) => [line.slice(0, line.indexOf('\t')), line]));
  });
  readonly #borrowed = lazy(() => new Borrowed(this.#file.borrowed, this.scan.headword));
  readonly #variants = lazy(
    (): ReadonlyMap<string, Variant> =>
      new Map(
        this.#file.variants.map(([variant, type, scanSafe, alsoMandarin, note, targets]) => [
          searchText(variant),
          {
            variant,
            type,
            scanSafe: scanSafe === 1,
            alsoMandarin: alsoMandarin === 1,
            note,
            targets: targets.map(([entryId, han, tl]) => ({ entryId, han, tl })),
          },
        ]),
      ),
  );
  readonly #spelled = lazy(
    (): ReadonlyMap<string, Spelled> =>
      new Map(
        this.#file.spelled.map(([written, type, sure, entryIds]) => [
          written,
          { type, sure: sure === 1, entryIds },
        ]),
      ),
  );
  /** 詞目的查詢鍵 → 詞條位置，類型與常用度優先的在前 */
  readonly #headwords = lazy(() => this.#ordered(this.#index(([, han]) => [han], searchKey)));
  readonly #hanVariants = lazy(() => this.#ordered(this.#index((e) => e[8], searchKey)));
  /** 順序等 byMandarin 用到那個詞才排 */
  readonly #glosses = lazy(() => this.#index((e) => e[6], mandarinKey));
  readonly #spoken = lazy(
    (): ReadonlyMap<string, boolean> => new Map(this.#file.spoken.map(([key, first]) => [key, first === 1])),
  );
  readonly #usual = lazy(
    (): ReadonlyMap<string, readonly [entryId: number, reading: number]> =>
      new Map(this.#file.usual.map(([key, entryId, reading]) => [key, [entryId, reading]])),
  );
  /** 單字和後面或前面的字（「遐>大」「遐<佇」）→ 讀音 */
  readonly #nearby = lazy(() => {
    const nearby = new Map<string, string>();
    for (const [char, tl, after, before] of this.#file.nearby) {
      for (const next of after) nearby.set(`${char}>${next}`, tl);
      for (const previous of before) nearby.set(`${char}<${previous}`, tl);
    }
    return nearby;
  });
  readonly #clear = lazy((): ReadonlySet<string> => new Set(this.#file.clear));
  readonly #apart = lazy((): ReadonlySet<string> => new Set(this.#file.apart));
  /** 順序照例句調整過的華語詞 → 詞條位置 */
  readonly #usage = lazy(() => {
    return new Map(
      this.#file.usage.map(([term, ids]) => [term, ids.flatMap((id) => this.indexOf(id) ?? [])]),
    );
  });
  /** 對應華語 → 詞條編號 → 幾個腔調這樣說 */
  readonly #survey = lazy(() => {
    const survey = new Map<string, Map<number, number>>();
    for (const [term, id, dialects] of this.#file.survey) {
      survey.set(term, (survey.get(term) ?? new Map<number, number>()).set(id, dialects));
    }
    return survey;
  });

  constructor(file: LexiconFile, pinyin: PinyinFile) {
    this.#file = file;
    this.#pinyin = pinyin;
    const headword = lazy(() => new LongestMatch(this.#headwords()));
    const hanVariant = lazy(() => new LongestMatch(this.#hanVariants()));
    const mandarin = lazy(
      () => new LongestMatch(wordsIn([this.#glosses(), this.#usage()], new Set(file.shared))),
    );
    const variant = lazy(() => new LongestMatch(this.variants));
    const spelled = lazy(() => new LongestMatch(this.spelled));
    const elsewhere = lazy(() => new LongestMatch(new Set(file.elsewhere)));
    const proper = lazy(() => new LongestMatch(this.#proper()));
    this.scan = {
      get headword() {
        return headword();
      },
      get hanVariant() {
        return hanVariant();
      },
      get mandarin() {
        return mandarin();
      },
      get variant() {
        return variant();
      },
      get spelled() {
        return spelled();
      },
      get elsewhere() {
        return elsewhere();
      },
      get proper() {
        return proper();
      },
    };
  }

  /** 音節總表 */
  get syllables(): readonly Syllable[] {
    return this.#syllables();
  }
  /** 整詞比對；命中結果的 owner 就是詞條位置 */
  get matcher(): Matcher {
    return this.#matcher();
  }
  get hanzi(): HanziReader {
    return this.#hanzi();
  }
  get singles(): Singles {
    return this.#singles();
  }
  get borrowed(): Borrowed {
    return this.#borrowed();
  }
  /**
   * 俗寫的查詢鍵 → 對照表的一列。英文字母大小寫、全形半形，「台」「臺」都算同一種寫法：A賽、a賽、Ａ賽。
   * 整個對照表只有這一份索引：成績單要能拿掉一列，當成不存在來量（scripts/lib/scorecard.ts）
   */
  get variants(): ReadonlyMap<string, Variant> {
    return this.#variants();
  }

  /** 對照表裡的這種寫法 */
  variantOf(written: string): Variant | undefined {
    return this.variants.get(searchText(written));
  }
  /** 對照表以外、華語裡夾台語時找得出來的寫法 → 詞條編號 */
  get spelled(): ReadonlyMap<string, Spelled> {
    return this.#spelled();
  }

  #index(textsOf: (entry: RawEntry) => readonly string[], keyOf: (text: string) => string) {
    const index = new Map<string, number[]>();
    this.#file.entries.forEach((entry, owner) => {
      for (const text of textsOf(entry)) {
        const key = keyOf(text);
        const list = index.get(key);
        if (!list) index.set(key, [owner]);
        // 不用 push：第一次 push 會先配十幾格，多半只用得到兩三格
        else if (!list.includes(owner)) index.set(key, list.concat(owner));
      }
    });
    return index;
  }

  #ordered(index: Map<string, number[]>): ReadonlyMap<string, readonly number[]> {
    const order = (owner: number) => {
      const [, , type = 0, freq = 0] = this.#file.entries[owner] ?? [];
      return type * 1e6 - freq;
    };
    for (const list of index.values()) if (list.length > 1) list.sort((a, b) => order(a) - order(b) || a - b);
    return index;
  }

  /** 網路上常拿來代替正字的單字，照對照表當成那個正字來讀：呷 → 食、麥 → 莫、黑 → 烏 */
  usualReadings(char: string): QuerySyllable[] {
    const variant = this.variantOf(char);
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

  /** 這幾個字（經過 searchKey）在各個詞裡的全部讀音，漢羅用。掃一遍詞表，幾毫秒 */
  soundsOf(chars: ReadonlySet<string>): Map<string, Syllable[]> {
    const ids = new Map<string, Set<number>>();
    const some = [...chars].flatMap((char) => (char === '臺' ? ['臺', '台'] : [char]));
    for (const [, han, , , , readings] of this.#file.entries) {
      if (!some.some((char) => han.includes(char))) continue;
      const written = [...searchKey(stripHanMarks(han))];
      written.forEach((char, at) => {
        if (!chars.has(char)) return;
        for (const [, , , , sounds] of readings) {
          const id = sounds.length === written.length ? sounds[at] : undefined;
          if (id !== undefined) ids.set(char, (ids.get(char) ?? new Set()).add(id));
        }
      });
    }
    return new Map(
      [...ids].map(([char, found]) => [char, [...found].flatMap((id) => this.syllables[id] ?? [])]),
    );
  }

  get size(): number {
    return this.#file.entries.length;
  }

  /** 詞條在詞表裡的位置。詞表照編號由小到大排，直接在裡面找，不另外建索引 */
  indexOf(id: number): number | undefined {
    const { entries } = this.#file;
    let low = 0;
    let high = entries.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((entries[middle]?.[0] ?? 0) < id) low = middle + 1;
      else high = middle;
    }
    return entries[low]?.[0] === id ? low : undefined;
  }

  /** 詞條在例句裡出現幾次 */
  frequency(owner: number): number {
    return this.#file.entries[owner]?.[3] ?? 0;
  }

  /** 詞條的釋義，照辭典的順序與原文 */
  definitions(owner: number): readonly string[] {
    return this.#file.entries[owner]?.[7] ?? [];
  }

  /** 詞條的寫法，經過 searchText；不含「莫【替】」的註記 */
  written(owner: number): string {
    return searchText(stripHanMarks(this.#file.entries[owner]?.[1] ?? ''));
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
    return this.#headwords().get(searchKey(han)) ?? [];
  }

  /**
   * 詞目的全部讀音，含同形的各個詞條。照前後的字判斷得出來的排第一，否則是例句裡最常用的。
   * key 必須先經過 searchKey；beside 是隔壁的字，沒有字時是空字串。
   */
  readingsOf(key: string, beside?: { before: string; after: string }): WordReading[] {
    const usual = this.#usual().get(key);
    const list: WordReading[] = [];
    for (const owner of this.#headwords().get(key) ?? []) {
      const [entryId = 0, , type, , , readings = [], , definitions = []] = this.#file.entries[owner] ?? [];
      readings.forEach(([tl, , register], index) => {
        const first = usual?.[0] === entryId && usual[1] === index;
        const definition = definitions[0] ?? null;
        list[first ? 'unshift' : 'push']({ entryId, tl, register, main: type === 0, definition });
      });
    }
    // 前後都沒有字就是單獨一個字，沒有東西可以判斷
    if (!beside || list.length < 2 || !(beside.before || beside.after)) return list;
    const nearby = this.#nearby();
    // 後面的字比前面的準，先看後面
    const tl =
      nearby.get(`${key}>${beside.after || EDGE}`) ?? nearby.get(`${key}<${beside.before || EDGE}`) ?? '';
    // 同音的詞條有好幾個時，照原來的順序取第一個；本來就唸這個音的不動
    const chosen = list.findIndex((r) => r.tl.toLowerCase() === tl.toLowerCase());
    if (chosen > 0) list.unshift(...list.splice(chosen, 1));
    return list;
  }

  /** 只出現在附錄的寫法：姓氏、地名、車站、節氣 */
  isAppendix(key: string): boolean {
    const appendix = this.#file.types.indexOf('附錄');
    return this.byHan(key).every((owner) => this.#file.entries[owner]?.[2] === appendix);
  }

  /** 詞條各義項的詞性，照辭典的順序，不重複；沒有標的是空的 */
  partsOf(entryId: number): readonly Part[] {
    const { entries, parts } = this.#file;
    let from = 0;
    let to = entries.length;
    while (from < to) {
      const at = (from + to) >> 1;
      if ((entries[at]?.[0] ?? 0) < entryId) from = at + 1;
      else to = at;
    }
    if (entries[from]?.[0] !== entryId) return [];
    return [...(parts.sets[parts.of.charCodeAt(from) - PART_BASE] ?? '')] as Part[];
  }

  /** 辭典沒有當詞目、教育部的文字裡寫成一個詞的專有名詞（LexiconFile.names） */
  isName(key: string): boolean {
    return this.#names().has(key);
  }

  /** 辭典沒有收、整個詞的唸法和逐段標的不同的詞（LexiconFile.whole） */
  wholeOf(key: string): WholeReading | undefined {
    const [, tl, kind, where = '', entryId] = this.#whole().get(key)?.split('\t') ?? [];
    if (tl === undefined) return undefined;
    return { tl, kind: kind as WholeReading['kind'], where, entryId: entryId ? Number(entryId) : null };
  }

  /** 很常見、台語例句從來不這樣寫的華語詞（LexiconFile.clear）。key 必須先經過 mandarinKey */
  isOnlyMandarin(key: string): boolean {
    return this.#clear().has(key);
  }

  /** 文字裡只有華語才這樣寫的詞與字（昨天、我們、很），依出現的順序，不重複 */
  onlyMandarin(text: string): string[] {
    const clear = this.#clear();
    const longest = Math.max(...[...clear].map((term) => [...term].length));
    const chars = [...text];
    const keys = [...mandarinText(text)];
    const found = new Set<string>();
    for (let from = 0; from < keys.length; from++) {
      for (let to = Math.min(from + longest, keys.length); to > from; to--) {
        if (!clear.has(keys.slice(from, to).join(''))) continue;
        found.add(chars.slice(from, to).join(''));
        from = to - 1;
      }
    }
    return [...found];
  }

  /** 句子裡遇到這幾個字，多半不是這個詞目（LexiconFile.apart） */
  isApart(key: string): boolean {
    return this.#apart().has(key);
  }

  /** 其他辭典這樣寫的詞，教育部收在哪個詞條 */
  byOtherSpelling(han: string): readonly number[] {
    const owner = this.indexOf(this.#proper().get(searchKey(han)) ?? -1);
    return owner === undefined ? [] : [owner];
  }

  /** 教育部收錄的異用字相同的詞條位置 */
  byHanVariant(han: string): readonly number[] {
    return this.#hanVariants().get(searchKey(han)) ?? [];
  }

  /** 換掉借義的字拼出來的寫法，要不要排在辭典的詞條前面；例句沒有這樣講的是 undefined */
  spokenFirst(term: string): boolean | undefined {
    return this.#spoken().get(mandarinKey(term));
  }

  /**
   * 對應華語完全相同的詞條位置，意思最貼近的在前。
   * 建置時照辭典例句調整過順序的華語詞（「房子」先列「厝」），直接用那個順序，和用華語找台語相同。
   */
  byMandarin(term: string): readonly number[] {
    const key = mandarinKey(term);
    const fixed = this.#usage().get(key);
    if (fixed) return fixed;
    const owners = this.#glosses().get(key) ?? [];
    if (owners.length < 2 || this.#ranked.has(key)) return owners;
    const ranks = new Map(
      owners.map((owner) => {
        const [id = 0, han = '', type = 0, freq = 0, , , mandarin = [], definitions = []] =
          this.#file.entries[owner] ?? [];
        const sense = definitions.findIndex((d) => [...phrases(d)].some((p) => mandarinKey(p) === key)) + 1;
        const dialects = this.#survey().get(key)?.get(id) ?? 0;
        const score = closeness(key, { han, freq, meanings: mandarin.length, sense, dialects });
        return [owner, [dialects >= COMMON_DIALECTS ? 0 : type, score]] as const;
      }),
    );
    const rank = (owner: number) => ranks.get(owner) ?? [0, 0];
    owners.sort((a, b) => rank(a)[0] - rank(b)[0] || rank(b)[1] - rank(a)[1] || a - b);
    this.#ranked.add(key);
    return owners;
  }

  /** 對應華語是否出現在這串字裡，例如「真歹勢」的提示「真不好意思」包含「不好意思」。text 必須先經過 mandarinText。 */
  isPartOf(owner: number, text: string): boolean {
    return (this.#file.entries[owner]?.[6] ?? []).some((term) => text.includes(mandarinText(term)));
  }

  /** 對應華語或釋義是否包含這串字。hint 必須先經過 mandarinText。 */
  means(owner: number, hint: string): boolean {
    let text = this.#meanings.get(owner);
    if (text === undefined) {
      const entry = this.#file.entries[owner];
      text = mandarinText([...(entry?.[6] ?? []), ...(entry?.[7] ?? [])].join('\n'));
      this.#meanings.set(owner, text);
    }
    return text.includes(hint);
  }
}
