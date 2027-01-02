/**
 * 連續單字的聲音檢查：「蕭想」的「蕭」「想」各自都是詞目，合起來卻是「數想」的借音。
 * 規格：docs/05-tools.md 第 4 節。
 */
import { type BorrowedTarget, neighbour } from './borrowed.ts';
import type { QuerySyllable } from './distance.ts';
import type { HanziReader } from './hanzi.ts';
import type { Matcher } from './match.ts';

/** 從教育部例句統計出來的數字，由 scripts/lib/lexicon.ts 產生 */
export interface SinglesFile {
  /** 例句的總字數 */
  chars: number;
  /** 每個單字詞目在例句裡單獨成詞幾次 */
  alone: [char: string, count: number][];
  /** 例句裡就這樣寫、聲音卻剛好像別的詞的片段：「這軀」不是「做出」 */
  seen: string[];
  /** 辭典的華語翻譯裡就這樣寫、聲音卻剛好像某個台語詞的片段：「鞋子」不是「細膩」 */
  mandarin: string[];
  /** 1 到 3 個字的詞在例句裡前後各接過哪些字，一個詞一行（見 packAround）。句子的頭尾不算 */
  around: string;
}

/** 一個詞在例句裡出現幾次，前一個字、後一個字各接過什麼。字後面的數字是次數，1 不寫：「我12你」 */
export interface Around {
  times: number;
  before: string;
  after: string;
}

/** 一行：詞、出現幾次、前面的字、後面的字，用 tab 隔開。句子的開頭、結尾、標點（空字串）不寫 */
export function packAround(
  word: string,
  before: ReadonlyMap<string, number>,
  after: ReadonlyMap<string, number>,
): string {
  const times = [...before.values()].reduce((sum, count) => sum + count, 0);
  const pack = (counts: ReadonlyMap<string, number>) =>
    [...counts]
      .filter(([char]) => char !== '')
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([char, count]) => char + (count > 1 ? count : ''))
      .join('');
  return [word, times, pack(before), pack(after)].join('\t');
}

/** 這個字在「我12你」這種寫法裡的次數。直接在字串裡找，不展開：展開的話，一份字幕要多佔十幾 MB */
export function timesIn(packed: string, char: string): number {
  const at = packed.indexOf(char);
  return at < 0 ? 0 : Number.parseInt(packed.slice(at + char.length, at + char.length + 6), 10) || 1;
}

export interface SinglesContext {
  readonly matcher: Matcher;
  readonly hanzi: HanziReader;
  readonly singles: Singles;
  /** 單字對照表：嘸 → 毋、無 */
  readonly borrowed: {
    readonly targets: ReadonlyMap<string, readonly BorrowedTarget[]>;
    /** 這個字佔例句的幾分之幾；空字串是句子的開頭、結尾、標點 */
    share(char: string): number;
  };
  /** 對照表裡這個字代替的正字怎麼唸 */
  usualReadings(char: string): QuerySyllable[];
  /** 詞條在例句裡出現幾次 */
  frequency(owner: number): number;
  /** 詞條的寫法（searchText 之後） */
  written(owner: number): string;
}

/** 例句裡單獨成詞幾次以上算常用 */
const COMMON_ALONE = 100;
/** 預期次數很低時沒看過也不奇怪：分子分母各加這個數 */
const SMOOTHING = 0.5;

/** 詞表載入後的統計 */
export class Singles {
  readonly seen: ReadonlySet<string>;
  readonly mandarin: ReadonlySet<string>;
  readonly #alone: ReadonlyMap<string, number>;
  readonly #total: number;
  readonly #chars: number;
  /** 最常用的詞有多常用；分數不可能比它高 */
  readonly topWord: number;
  readonly #around: string;

  constructor({ chars, alone, seen, mandarin, around }: SinglesFile, maxFrequency: number) {
    this.seen = new Set(seen);
    this.mandarin = new Set(mandarin);
    this.#alone = new Map(alone);
    this.#total = alone.reduce((sum, [, count]) => sum + count, 1);
    this.#chars = chars + 1;
    this.topWord = this.word(maxFrequency);
    this.#around = around;
  }

  /** 這個字在例句裡常不常單獨成詞：「袂」五百多次，「作」十次 */
  isCommon(char: string): boolean {
    return (this.#alone.get(char) ?? 0) >= COMMON_ALONE;
  }

  /** 這個字單獨成詞的機率（對數） */
  alone(char: string): number {
    return Math.log(((this.#alone.get(char) ?? 0) + 1) / this.#total);
  }

  /** 出現過 frequency 次的詞的機率（對數） */
  word(frequency: number): number {
    return Math.log((frequency + 0.5) / this.#chars);
  }

  /** 這個詞在例句裡前後各接過哪些字；沒出現過是 null。每一行照詞的順序排，直接在字串裡找，不另外建索引 */
  around(word: string): Around | null {
    const text = this.#around;
    let low = 0;
    let high = text.length;
    while (low < high) {
      const middle = (low + high) >> 1;
      const start = middle === 0 ? 0 : text.lastIndexOf('\n', middle - 1) + 1;
      const end = text.indexOf('\n', middle);
      const stop = end < 0 ? text.length : end;
      const found = text.slice(start, text.indexOf('\t', start));
      if (found === word) {
        const [, times = '', before = '', after = ''] = text.slice(start, stop).split('\t');
        return { times: Number(times), before, after };
      }
      if (found < word) low = stop + 1;
      else high = start;
    }
    return null;
  }
}

/** 兩個詞接在一起的依據最多算幾分、沒看過這樣接最多扣幾分；看過的次數各加多少 */
const MAX_JOINED = 9;
const NEVER_JOINED = -2;
const JOINED_SMOOTHING = 0.2;

/**
 * 兩個詞在例句裡接在一起，比照巧合多幾倍（對數）：左邊的詞後面接過右邊的第一個字、右邊的詞前面接過左邊的最後一個字，取平均。
 * 扣分有上限：例句不多，沒看過這樣接不表示不能這樣接
 */
export function joined(left: Edges, right: Edges): number {
  const after = beside(left.known, 'after', right.first, right.firstShare, JOINED_SMOOTHING);
  const before = beside(right.known, 'before', left.last, left.lastShare, JOINED_SMOOTHING);
  return Math.min(MAX_JOINED, Math.max(NEVER_JOINED, (after + before) / 2));
}

/** 一個詞的頭尾：第一個字、最後一個字各佔例句的幾分之幾，和它在例句裡前後接過哪些字 */
export interface Edges {
  known: Around | null;
  first: string;
  last: string;
  firstShare: number;
  lastShare: number;
}

export function edgesOf(word: string, singles: Singles, share: (char: string) => number): Edges {
  const [first = ''] = word;
  const last = [...word].at(-1) ?? '';
  return { known: singles.around(word), first, last, firstShare: share(first), lastShare: share(last) };
}

/**
 * 這個詞跟旁邊那個字接在一起，比照巧合多幾倍（對數）。share 是那個字佔例句的幾分之幾。
 * 句子的頭尾不算：辭典的例句是完整的句子，字幕常常斷在半句，使用者也會只送一個詞
 */
function beside(
  known: Around | null,
  side: 'before' | 'after',
  char: string,
  share: number,
  smoothing = SMOOTHING,
): number {
  if (char === '') return 0;
  const expected = (known?.times ?? 0) * share;
  return Math.log((timesIn(known?.[side] ?? '', char) + smoothing) / (expected + smoothing));
}

export interface SoundAlike {
  from: number;
  to: number;
  /** 「是這個詞」比「剛好是幾個單字」合理多少倍（對數） */
  score: number;
  /** 最像的在前 */
  hits: Hit[];
}

/** 聲音像的詞：詞條的位置、第幾個讀音 */
interface Hit {
  owner: number;
  reading: number;
}

/** 一次檢查最多記兩萬個片段，只記用得到的；不留 Near，它帶著一份音節的檢視，每個多佔一百多位元組 */
interface Scored extends Hit {
  score: number;
}

/** 一個片段有幾個字 */
export const MIN_CHARS = 2;
export const MAX_CHARS = 3;
/** 每音節的平均距離上限 */
const MAX_DISTANCE = 0.15;
/** 距離每多 1 扣幾分 */
const DISTANCE_WEIGHT = 20;
/** 「是這個詞」要比「剛好是幾個單字」合理多少倍（對數）才回報 */
const MIN_SCORE = 8.05;
/** 片段裡有辭典查不到的字時，本來就不是正字的寫法，門檻可以低一些 */
const MIN_SCORE_UNKNOWN = 6;
/**
 * 前後的字：這個詞平常接不接它們、這幾個單字平常接不接它們，各算幾倍，最多加 6 分。
 * 只加分、不扣分：例句不多，沒看過這樣接不表示不能這樣接。
 * 靠前後的字才過門檻的，要多過 CONTEXT_MARGIN 分才報，湊巧接得上的不算
 */
const WORD_CONTEXT = 2.5;
const APART_CONTEXT = 2;
const MAX_CONTEXT = 6;
const CONTEXT_MARGIN = 1.8;
/** 「剛好是幾個單字」裡，照單字對照表換成正字的字扣幾分：寫成借音比直接寫正字少見 */
const BORROWED_COST = 2;
const MAX_HITS = 3;
/** 一次最多比對幾個不同的片段 */
const MAX_FRAGMENTS = 20000;
/**
 * 有幾個讀音的字，距離表約 7 KB（只有一個讀音的字共用 Matcher 留著的那一份，不另外佔），超過這個數量就丟掉較久沒用到的一半。
 * 一份半小時的字幕約有 1,200 個不同的字；上限太小會一直清掉重算
 */
const MAX_TABLES = 1400;

/** 沒有前後的字時，至少要幾分才有機會 */
const lowestOf = (known: boolean): number =>
  (known ? MIN_SCORE : MIN_SCORE_UNKNOWN) + CONTEXT_MARGIN - MAX_CONTEXT;

/** 一次檢查用一個；快取不留到下一次 */
export class SingleRuns {
  readonly #context: SinglesContext;
  readonly #limits: { fragments: number; tables: number };
  /** 字 → 與音節總表每個音節的距離；沒有讀音時是 null */
  #tables = new Map<string, Float64Array | null>();
  /** 上一批的 #tables。滿了只丟這一批，常用的字會搬到新的一批，不必重算 */
  #olderTables: ReadonlyMap<string, Float64Array | null> = new Map();
  /** 片段 → 聲音像的詞與分數，還沒算前後的字 */
  readonly #fragments = new Map<string, Scored[]>();
  /** 字 → #alone 算出來的機率 */
  readonly #chances = new Map<string, number>();
  /** 片段太多，後面的沒有比對 */
  skipped = false;

  constructor(context: SinglesContext, limits = { fragments: MAX_FRAGMENTS, tables: MAX_TABLES }) {
    this.#context = context;
    this.#limits = limits;
  }

  /**
   * 一串單字裡聲音像同一個詞的片段，彼此不重疊。至少要有一個字是詞目（known）；全部查不到的由呼叫端另外處理。
   * outside 是這一串的前一個字與後一個字。
   */
  find(
    chars: readonly string[],
    folded: readonly string[],
    known: readonly boolean[],
    outside: readonly [before: string, after: string] = ['', ''],
  ): SoundAlike[] {
    const found: SoundAlike[] = [];
    for (let from = 0; from < chars.length; from++) {
      for (let to = from + MIN_CHARS; to <= Math.min(chars.length, from + MAX_CHARS); to++) {
        // 先做便宜的判斷，大部分的片段到這裡就不必切出來比了
        let apart = 0;
        let knowns = 0;
        for (let i = from; i < to; i++) {
          apart += this.#alone(folded[i] ?? '');
          if (known[i]) knowns++;
        }
        const all = knowns === to - from;
        if (knowns === 0 || this.#spare(apart, all) <= 0) continue;
        const best = this.match(chars.slice(from, to), folded.slice(from, to), all, [
          from > 0 ? neighbour(folded, from - 1) : outside[0],
          to < chars.length ? neighbour(folded, to) : outside[1],
        ]);
        if (best) found.push({ from, to, ...best });
      }
    }
    found.sort((a, b) => b.score - a.score || a.from - b.from);
    const kept: SoundAlike[] = [];
    // 記下哪些字已經有人用。逐一和留下的比，一長串的時間會和字數的平方成正比
    const taken = new Uint8Array(chars.length);
    for (const alike of found) {
      if (taken.subarray(alike.from, alike.to).includes(1)) continue;
      taken.fill(1, alike.from, alike.to);
      kept.push(alike);
    }
    return kept;
  }

  /** 這幾個字合起來像哪個詞；folded 是經過 searchText 的字，known 是每個字都是詞目，around 是前後的字 */
  match(
    chars: readonly string[],
    folded: readonly string[],
    known: boolean,
    around: readonly [before: string, after: string],
  ): { score: number; hits: Hit[] } | null {
    const { singles } = this.#context;
    const key = folded.join('');
    if (singles.seen.has(key) || singles.mandarin.has(key)) return null;
    const least = known ? MIN_SCORE : MIN_SCORE_UNKNOWN;
    const apart = folded.reduce((sum, char) => sum + this.#alone(char), 0);
    const spare = this.#spare(apart, known);
    if (spare <= 0) return null;
    let scored = this.#fragments.get(key);
    if (scored === undefined) {
      if (this.#fragments.size >= this.#limits.fragments) {
        this.skipped = true;
        return null;
      }
      const limit = Math.min(MAX_DISTANCE * chars.length, spare / DISTANCE_WEIGHT);
      scored = this.#compare(chars, apart, limit, lowestOf(known));
      this.#fragments.set(key, scored);
    }
    if (scored.length === 0) return null;
    const alone = this.#beside(folded[0] ?? '', folded.at(-1) ?? '', around) * APART_CONTEXT;
    const ranked = scored
      .map(({ owner, reading, score }) => {
        const word = this.#context.written(owner);
        const context = this.#beside(word, word, around) * WORD_CONTEXT - alone;
        const total = score + Math.max(0, Math.min(MAX_CONTEXT, context));
        return { owner, reading, score: total, enough: score > least || total > least + CONTEXT_MARGIN };
      })
      .filter(({ enough }) => enough)
      .sort((a, b) => b.score - a.score || a.owner - b.owner);
    const [top] = ranked;
    return top ? { score: top.score, hits: ranked.slice(0, MAX_HITS) } : null;
  }

  /** 前一個字接 first、後一個字接在 last 後面，比照巧合多幾倍（對數） */
  #beside(first: string, last: string, [before, after]: readonly [string, string]): number {
    const { singles, borrowed } = this.#context;
    return (
      beside(singles.around(first), 'before', before, borrowed.share(before)) +
      beside(singles.around(last), 'after', after, borrowed.share(after))
    );
  }

  /** 最常用的詞還能扣幾分：扣到 0 的不必比對聲音 */
  #spare(apart: number, known: boolean): number {
    return this.#context.singles.topWord - apart - lowestOf(known);
  }

  /** 這個字單獨成詞的機率；也可能是單字借音，「我ㄟ」是「我＋的」，不是「母的」 */
  #alone(char: string): number {
    let best = this.#chances.get(char);
    if (best === undefined) {
      const { singles, borrowed } = this.#context;
      best = singles.alone(char);
      for (const { han } of borrowed.targets.get(char) ?? []) {
        best = Math.max(best, singles.alone(han) - BORROWED_COST);
      }
      this.#chances.set(char, best);
    }
    return best;
  }

  #compare(chars: readonly string[], apart: number, limit: number, least: number): Scored[] {
    const { singles, matcher } = this.#context;
    const tables = chars.map((char) => this.#table(char)).filter((table) => table !== null);
    if (tables.length < chars.length) return [];
    // 疊字要對到疊字：「熊熊」是「雄雄」，「曲曲」不是「出去」
    const first = chars.map((char) => chars.indexOf(char));
    const best = new Map<number, Scored>();
    for (const { owner, reading, distance, syllables } of matcher.near(tables, limit + 1e-9)) {
      if (first.some((at, i) => syllables[at] !== syllables[i])) continue;
      const score = singles.word(this.#context.frequency(owner)) - DISTANCE_WEIGHT * distance - apart;
      if (score > (best.get(owner)?.score ?? least)) best.set(owner, { owner, reading, score });
    }
    return [...best.values()];
  }

  #table(char: string): Float64Array | null {
    let table = this.#tables.get(char);
    if (table === undefined) {
      table = this.#olderTables.get(char);
      if (table !== undefined) this.#keep(char, table);
    }
    if (table === undefined) {
      const { hanzi, matcher } = this.#context;
      // 這裡的字多半本來就是正字，不把 ㄣ、ㄥ 讀成 ng：「紅毛城」的「毛城」會變成「眠床」
      const readings = [...hanzi.read(char, false), ...this.#context.usualReadings(char)];
      table = matcher.table(readings);
      this.#keep(char, table);
    }
    return table;
  }

  #keep(char: string, table: Float64Array | null): void {
    if (this.#tables.size >= Math.ceil(this.#limits.tables / 2)) {
      this.#olderTables = this.#tables;
      this.#tables = new Map();
    }
    this.#tables.set(char, table);
  }
}
