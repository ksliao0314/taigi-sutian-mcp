/**
 * 擴充詞庫（iTaigi、台華線頂）的記憶體詞表，只供以音找字使用。都不是教育部用字，
 * 所以和教育部詞表分開存放、分開比對。內容由 scripts/lib/lexicon.ts 產生。
 */
import { Matcher, type Word } from './match.ts';
import type { Reading } from './reading.ts';
import { searchKey, searchText } from './text.ts';
import { parseSyllable, type Syllable } from './tl.ts';

export type RawExtended = [
  /** sources 的位置 */
  source: number,
  han: string,
  readings: [tl: string, syllables: number[]][],
  mandarin: string[],
];

export interface ExtendedFile {
  /** 音節總表，完整數字調 */
  syllables: string[];
  /** 來源代號 */
  sources: string[];
  entries: RawExtended[];
}

/** 擴充詞庫的一個詞。沒有教育部的詞目編號，也沒有文白註記 */
export interface ExtEntry {
  id: null;
  han: string;
  readings: Reading[];
  mandarin: string[];
  sourceId: string;
}

export function extendedReadings(tls: readonly string[]): Reading[] {
  return tls.map((tl, i) => ({ tl, kind: i === 0 ? 'main' : 'alt', register: '', note: null }));
}

export class ExtendedLexicon {
  readonly matcher: Matcher;
  readonly #file: ExtendedFile;
  /** 詞目的查詢鍵 → 詞的位置。十幾萬個詞，用到才建，不拖慢啟動 */
  #byHan: Map<string, number[]> | null = null;

  constructor(file: ExtendedFile) {
    this.#file = file;
    const syllables = file.syllables.map((text): Syllable => {
      const syllable = parseSyllable(text, { acceptPoj: false });
      if (!syllable) throw new Error(`extended lexicon: invalid syllable ${text}`);
      return syllable;
    });
    const words = file.entries.flatMap(([, , readings], owner) =>
      readings.map(([, ids], reading): Word => ({ owner, reading, syllables: ids })),
    );
    this.matcher = new Matcher(syllables, words, new Float64Array(file.entries.length));
  }

  byHan(text: string): readonly number[] {
    if (!this.#byHan) {
      this.#byHan = new Map();
      for (const [owner, [, han]] of this.#file.entries.entries()) {
        const key = searchKey(han);
        const owners = this.#byHan.get(key);
        if (owners) owners.push(owner);
        else this.#byHan.set(key, [owner]);
      }
    }
    return this.#byHan.get(searchKey(text)) ?? [];
  }

  get size(): number {
    return this.#file.entries.length;
  }

  entry(owner: number): ExtEntry {
    const raw = this.#file.entries[owner];
    if (!raw) throw new Error('extended lexicon: no such entry');
    const [source, han, readings, mandarin] = raw;
    return {
      id: null,
      han,
      readings: extendedReadings(readings.map(([tl]) => tl)),
      mandarin,
      sourceId: this.#file.sources[source] ?? '',
    };
  }

  /** 對應華語是否包含這串字。hint 必須先經過 searchText。 */
  means(owner: number, hint: string): boolean {
    return (this.#file.entries[owner]?.[3] ?? []).some((term) => searchText(term).includes(hint));
  }
}
