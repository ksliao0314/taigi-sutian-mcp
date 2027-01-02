/**
 * 教育部辭典以外的詞的記憶體詞表，只供以音找字使用：教育部學科術語的對譯，和擴充詞庫（公視新詞、台灣地名、iTaigi、台華線頂）。
 * 都不是辭典詞目，所以和教育部詞表分開存放、分開比對。內容由 scripts/lib/lexicon.ts 產生。
 */
import { Matcher, type Word } from './match.ts';
import type { Reading } from './reading.ts';
import { mandarinText, searchKey } from './text.ts';
import { parseSyllable, type Syllable } from './tl.ts';

export type RawExtended = [
  /** sources 的位置 */
  source: number,
  han: string,
  readings: [tl: string, syllables: number[]][],
  mandarin: string[],
  spelling: Spelling | null,
];

/** 其他辭典的詞，用字和教育部不同的地方。每個字、每個音教育部都這樣寫的沒有這一項 */
export interface Spelling {
  /** 用教育部的正字怎麼寫（原書寫「金嘴」，正字是「金喙」）；原書寫的就是正字時是 null */
  han: string | null;
  /** 換成正字之後，教育部的文字裡還是沒有的：字、讀音。連這個字都沒有的，讀音是空字串 */
  chars: [char: string, tl: string][];
}

export interface ExtendedFile {
  /** 音節總表，完整數字調 */
  syllables: string[];
  /** 來源代號 */
  sources: string[];
  entries: RawExtended[];
}

/**
 * 辭典沒收、擴充詞庫有收的詞，教育部自己的文字裡怎麼唸：拼音、幾處這樣寫、其中一處的漢字原文、
 * 那一處是詞目、學科術語還是例句、屬於哪個詞條（術語沒有編號）
 */
export type OfficialReading = [
  tl: string,
  times: number,
  where: string,
  kind: 'entry' | 'term' | 'example',
  entryId: number | null,
];

/** 學科術語或擴充詞庫的一個詞。沒有教育部的詞目編號，也沒有文白註記 */
export interface ExtEntry {
  id: null;
  /** 用字照教育部的正字 */
  han: string;
  /** 原書用別的字寫的，原書怎麼寫；相同的是 null */
  original: string | null;
  /** 教育部的文字裡沒有的字與讀音，見 Spelling 的 chars */
  unlisted: Spelling['chars'];
  readings: Reading[];
  mandarin: string[];
  /** 來源附的華語解釋，原文；只有從資料庫讀的學科術語有 */
  gloss?: string | null;
  /** 教育部的文字裡怎麼唸，次數多的在前；只有從資料庫讀的擴充詞庫有 */
  official?: OfficialReading[];
  sourceId: string;
}

/** 原書的寫法與 Spelling → 顯示的漢字 */
export const spelled = (
  han: string,
  spelling: Spelling | null,
): Pick<ExtEntry, 'han' | 'original' | 'unlisted'> => ({
  han: spelling?.han ?? han,
  original: spelling?.han ? han : null,
  unlisted: spelling?.chars ?? [],
});

export function extendedReadings(tls: readonly string[]): Reading[] {
  return tls.map((tl, i) => ({ tl, kind: i === 0 ? 'main' : 'alt', register: '', note: null }));
}

/**
 * build/extended.tsv 的格式。第一行是音節總表與來源代號（JSON），之後一行一個詞，欄位以 Tab 分開：
 * 各讀法的音節序號（音節以空白、讀法以 / 分開）、來源、原書的漢字、正字的查詢鍵（和原書的漢字相同時留空）、
 * 拼音（以 / 分開）、Spelling（JSON，用字相同時留空）、對應華語（一欄一個）。
 * 五萬多個詞解析成物件要 24 MB，所以載入時只記每一行的位置，要用到哪個詞才讀那一行。
 */
export function packExtended({ syllables, sources, entries }: ExtendedFile): string {
  const lines = entries.map(([source, han, readings, mandarin, spelling]) => {
    const key = searchKey(spelling?.han ?? han);
    const tls = readings.map(([tl]) => tl);
    const broken = [han, ...tls, ...mandarin].find((text) => /[\t\n]/.test(text));
    if (broken !== undefined || tls.some((tl) => tl.includes('/'))) {
      throw new Error(`extended lexicon: text contains a separator: ${han}`);
    }
    return [
      readings.map(([, ids]) => ids.join(' ')).join('/'),
      source,
      han,
      key === han ? '' : key,
      tls.join('/'),
      spelling ? JSON.stringify(spelling) : '',
      ...mandarin,
    ].join('\t');
  });
  return `${[JSON.stringify({ syllables, sources }), ...lines].join('\n')}\n`;
}

const SPACE = 32;
const SLASH = 47;
const ZERO = 48;

/** 每一行開頭的音節序號。逐字讀，不切成字串；lines 最後多一個，是全文的結尾 */
function* wordsOf(text: string, lines: readonly number[]): Generator<Word> {
  for (let owner = 0; owner < lines.length - 1; owner++) {
    let reading = 0;
    let syllables: number[] = [];
    let number = 0;
    for (let i = lines[owner] ?? 0; ; i++) {
      const code = text.charCodeAt(i);
      if (code >= ZERO) {
        number = number * 10 + code - ZERO;
        continue;
      }
      syllables.push(number);
      number = 0;
      if (code === SPACE) continue;
      yield { owner, reading, syllables };
      if (code !== SLASH) break;
      reading++;
      syllables = [];
    }
  }
}

export class ExtendedLexicon {
  readonly matcher: Matcher;
  readonly #text: string;
  readonly #sources: readonly string[];
  /** 每個詞那一行的開頭；最後多一個，是全文的結尾 */
  readonly #lines: Uint32Array;

  /** text：packExtended 的輸出 */
  constructor(text: string) {
    this.#text = text;
    const start = text.indexOf('\n') + 1;
    const { syllables, sources } = JSON.parse(text.slice(0, start)) as Omit<ExtendedFile, 'entries'>;
    this.#sources = sources;
    const lines: number[] = [];
    for (let at = start; at < text.length; at = text.indexOf('\n', at) + 1) lines.push(at);
    lines.push(text.length);
    this.#lines = Uint32Array.from(lines);

    const table = syllables.map((written): Syllable => {
      const syllable = parseSyllable(written, { acceptPoj: false });
      if (!syllable) throw new Error(`extended lexicon: invalid syllable ${written}`);
      return syllable;
    });
    this.matcher = new Matcher(table, wordsOf(text, lines), new Float64Array(this.size));
  }

  /** 詞目（正字或原書的寫法）的查詢鍵相同的詞。偶爾才查一次，直接在全文裡找，不另外建表 */
  byHan(han: string): number[] {
    const key = searchKey(han);
    const owners = new Set<number>();
    if (key === '') return [];
    // 存的是正字的查詢鍵與原書的原文，所以兩種都找
    for (const pattern of new Set([`${key}\t`, `${han}\t`])) {
      for (let at = this.#text.indexOf(pattern); at >= 0; at = this.#text.indexOf(pattern, at + 1)) {
        const owner = this.#ownerAt(at);
        // 命中的也可能是對應華語，或較長的詞的後半
        if (owner < 0 || owners.has(owner)) continue;
        const { han: proper, original } = this.entry(owner);
        if (searchKey(proper) === key || (original !== null && searchKey(original) === key))
          owners.add(owner);
      }
    }
    return [...owners].sort((a, b) => a - b);
  }

  /** 全文的這個位置在第幾個詞那一行；第一行是 -1 */
  #ownerAt(at: number): number {
    let low = 0;
    let high = this.size;
    while (low < high) {
      const middle = (low + high) >> 1;
      if ((this.#lines[middle] ?? 0) <= at) low = middle + 1;
      else high = middle;
    }
    return low - 1;
  }

  get size(): number {
    return this.#lines.length - 1;
  }

  #fields(owner: number): string[] {
    const start = this.#lines[owner];
    const end = this.#lines[owner + 1];
    if (start === undefined || end === undefined) throw new Error('extended lexicon: no such entry');
    return this.#text.slice(start, end - 1).split('\t');
  }

  entry(owner: number): ExtEntry {
    const [, source, han = '', , tls = '', spelling, ...mandarin] = this.#fields(owner);
    return {
      id: null,
      ...spelled(han, spelling ? (JSON.parse(spelling) as Spelling) : null),
      readings: extendedReadings(tls.split('/')),
      mandarin,
      sourceId: this.#sources[Number(source)] ?? '',
    };
  }

  /** 對應華語是否包含這串字。hint 必須先經過 mandarinText。 */
  means(owner: number, hint: string): boolean {
    return this.#fields(owner)
      .slice(6)
      .some((term) => mandarinText(term).includes(hint));
  }
}
