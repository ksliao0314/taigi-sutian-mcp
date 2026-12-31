/**
 * 連續單字的聲音檢查：「蕭想」的「蕭」「想」各自都是詞目，合起來卻是「數想」的借音。
 * 規格：docs/05-tools.md 第 4 節。
 */
import type { BorrowedTarget } from './borrowed.ts';
import type { QuerySyllable } from './distance.ts';
import type { HanziReader } from './hanzi.ts';
import type { Matcher, Near } from './match.ts';

/** 從教育部例句統計出來的數字，由 scripts/lib/lexicon.ts 產生 */
export interface SinglesFile {
  /** 例句的總字數 */
  chars: number;
  /** 每個單字詞目在例句裡單獨成詞幾次 */
  alone: [char: string, count: number][];
  /** 例句裡就這樣寫、聲音卻剛好像別的詞的片段：「這軀」不是「做出」 */
  seen: string[];
}

export interface SinglesContext {
  readonly matcher: Matcher;
  readonly hanzi: HanziReader;
  readonly singles: Singles;
  /** 單字對照表：嘸 → 毋、無 */
  readonly borrowed: { readonly targets: ReadonlyMap<string, readonly BorrowedTarget[]> };
  /** 對照表裡這個字代替的正字怎麼唸 */
  usualReadings(char: string): QuerySyllable[];
  /** 詞條在例句裡出現幾次 */
  frequency(owner: number): number;
}

/** 例句裡單獨成詞幾次以上算常用 */
const COMMON_ALONE = 100;

/** 詞表載入後的統計 */
export class Singles {
  readonly seen: ReadonlySet<string>;
  readonly #alone: ReadonlyMap<string, number>;
  readonly #total: number;
  readonly #chars: number;
  /** 最常用的詞有多常用；分數不可能比它高 */
  readonly topWord: number;

  constructor({ chars, alone, seen }: SinglesFile, maxFrequency: number) {
    this.seen = new Set(seen);
    this.#alone = new Map(alone);
    this.#total = alone.reduce((sum, [, count]) => sum + count, 1);
    this.#chars = chars + 1;
    this.topWord = this.word(maxFrequency);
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
}

export interface SoundAlike {
  from: number;
  to: number;
  /** 「是這個詞」比「剛好是幾個單字」合理多少倍（對數） */
  score: number;
  /** 最像的在前 */
  hits: Near[];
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
/** 「剛好是幾個單字」裡，照單字對照表換成正字的字扣幾分：寫成借音比直接寫正字少見 */
const BORROWED_COST = 2;
const MAX_HITS = 3;
/** 一次最多比對幾個不同的片段 */
const MAX_FRAGMENTS = 20000;
/** 一個字的距離表約 16 KB，超過這個數量就清掉重算 */
const MAX_TABLES = 500;

/** 一次檢查用一個；快取不留到下一次 */
export class SingleRuns {
  readonly #context: SinglesContext;
  readonly #limits: { fragments: number; tables: number };
  /** 字 → 與音節總表每個音節的距離；沒有讀音時是 null */
  readonly #tables = new Map<string, Float64Array | null>();
  readonly #fragments = new Map<string, { score: number; hits: Near[] } | null>();
  /** 片段太多，後面的沒有比對 */
  skipped = false;

  constructor(context: SinglesContext, limits = { fragments: MAX_FRAGMENTS, tables: MAX_TABLES }) {
    this.#context = context;
    this.#limits = limits;
  }

  /** 一串單字裡聲音像同一個詞的片段，彼此不重疊。至少要有一個字是詞目（known）；全部查不到的由呼叫端另外處理。 */
  find(chars: readonly string[], folded: readonly string[], known: readonly boolean[]): SoundAlike[] {
    const found: SoundAlike[] = [];
    for (let from = 0; from < chars.length; from++) {
      for (let to = from + MIN_CHARS; to <= Math.min(chars.length, from + MAX_CHARS); to++) {
        const inside = known.slice(from, to);
        if (!inside.includes(true)) continue;
        const best = this.match(chars.slice(from, to), folded.slice(from, to), !inside.includes(false));
        if (best) found.push({ from, to, ...best });
      }
    }
    found.sort((a, b) => b.score - a.score || a.from - b.from);
    const kept: SoundAlike[] = [];
    for (const alike of found) {
      if (kept.every((k) => alike.to <= k.from || alike.from >= k.to)) kept.push(alike);
    }
    return kept;
  }

  /** 這幾個字合起來像哪個詞；folded 是經過 searchText 的字，known 是每個字都是詞目 */
  match(
    chars: readonly string[],
    folded: readonly string[],
    known: boolean,
  ): { score: number; hits: Near[] } | null {
    const { singles } = this.#context;
    const key = folded.join('');
    if (singles.seen.has(key)) return null;
    const least = known ? MIN_SCORE : MIN_SCORE_UNKNOWN;
    const apart = folded.reduce((sum, char) => sum + this.#alone(char), 0);
    // 最常用的詞還能扣幾分：扣到 0 的不必比對聲音
    const spare = singles.topWord - apart - least;
    if (spare <= 0) return null;
    let result = this.#fragments.get(key);
    if (result !== undefined) return result;
    if (this.#fragments.size >= this.#limits.fragments) {
      this.skipped = true;
      return null;
    }
    result = this.#compare(
      chars,
      apart,
      Math.min(MAX_DISTANCE * chars.length, spare / DISTANCE_WEIGHT),
      least,
    );
    this.#fragments.set(key, result);
    return result;
  }

  /** 這個字單獨成詞的機率；也可能是單字借音，「我ㄟ」是「我＋的」，不是「母的」 */
  #alone(char: string): number {
    const { singles, borrowed } = this.#context;
    return (borrowed.targets.get(char) ?? []).reduce(
      (best, { han }) => Math.max(best, singles.alone(han) - BORROWED_COST),
      singles.alone(char),
    );
  }

  #compare(
    chars: readonly string[],
    apart: number,
    limit: number,
    least: number,
  ): { score: number; hits: Near[] } | null {
    const { singles, matcher } = this.#context;
    const tables = chars.map((char) => this.#table(char)).filter((table) => table !== null);
    if (tables.length < chars.length) return null;
    // 疊字要對到疊字：「熊熊」是「雄雄」，「曲曲」不是「出去」
    const first = chars.map((char) => chars.indexOf(char));
    const best = new Map<number, { score: number; hit: Near }>();
    for (const hit of matcher.near(tables, limit + 1e-9)) {
      if (first.some((at, i) => hit.syllables[at] !== hit.syllables[i])) continue;
      const score = singles.word(this.#context.frequency(hit.owner)) - DISTANCE_WEIGHT * hit.distance - apart;
      if (score > (best.get(hit.owner)?.score ?? least)) best.set(hit.owner, { score, hit });
    }
    const ranked = [...best.values()].sort((a, b) => b.score - a.score || a.hit.owner - b.hit.owner);
    const [top] = ranked;
    return top ? { score: top.score, hits: ranked.slice(0, MAX_HITS).map(({ hit }) => hit) } : null;
  }

  #table(char: string): Float64Array | null {
    let table = this.#tables.get(char);
    if (table === undefined) {
      const { hanzi, matcher } = this.#context;
      // 這裡的字多半本來就是正字，不把 ㄣ、ㄥ 讀成 ng：「紅毛城」的「毛城」會變成「眠床」
      const readings = [...hanzi.read(char, false), ...this.#context.usualReadings(char)];
      const [first, ...others] = readings.map((reading) => matcher.table(reading));
      table = first ? first.map((d, i) => others.reduce((min, o) => Math.min(min, o[i] ?? min), d)) : null;
      if (this.#tables.size >= this.#limits.tables) this.#tables.clear();
      this.#tables.set(char, table);
    }
    return table;
  }
}
