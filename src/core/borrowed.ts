/**
 * 單字借音：「甲、乎、卡」這種字本身也是辭典詞目，要看前後的字才知道是不是「共、予、較」的借音。
 * 規格：docs/05-tools.md 第 4 節第 6 層；做法的由來：docs/09-decisions.md P36。
 */
import type { VariantType } from './lexicon.ts';
import type { LongestMatch } from './longest.ts';

/** 由 scripts/lib/lexicon.ts 產生：單字對照表，和從教育部例句統計出來的數字 */
export interface BorrowedFile {
  /** 單字對照表 data/variants/singles.csv */
  rows: [char: string, target: string, type: VariantType, entryId: number, tl: string][];
  /** 每個字在例句裡共出現幾次；空字串是句子的開頭、結尾、標點 */
  chars: [char: string, count: number][];
  /** 對照表用到的字：單獨成詞時，前一個字與後一個字各是什麼 */
  around: [char: string, before: [char: string, count: number][], after: [char: string, count: number][]][];
  /**
   * 例句就這樣寫，照規則卻會回報的，都連同前後各一個字記下來（見 context）；
   * words 是換字之後剛好是詞目的片段，其中不算少見的另外單獨記一筆，前後是什麼字都不回報
   */
  seen: { chars: string[]; words: string[] };
}

export interface BorrowedTarget {
  han: string;
  type: VariantType;
  entryId: number;
  tl: string;
}

export interface Reading {
  /** 最合理的在前 */
  targets: BorrowedTarget[];
}

const HAN = /[\p{Script=Han}\p{Co}]/u;
/** 換字之後最長看幾個字 */
const MAX_WORD = 4;
/** 「是借音」要比「照原字」合理多少倍（對數）才回報 */
const MIN_SCORE = 3;
/** 只比「照原字」好一點的，也一起列為候選 */
const MIN_OTHER = 0;
const MAX_TARGETS = 3;
/** 預期次數很低時沒看過也不奇怪：分子分母各加這個數 */
const SMOOTHING = 0.5;

type Counts = ReadonlyMap<string, number>;

export class Borrowed {
  readonly targets: ReadonlyMap<string, readonly BorrowedTarget[]>;
  readonly #headword: LongestMatch;
  readonly #chars: Counts;
  readonly #total: number;
  readonly #around = new Map<string, { alone: number; before: Counts; after: Counts }>();
  readonly #seenChars: ReadonlySet<string>;
  readonly #seenWords: ReadonlySet<string>;

  constructor({ rows, chars, around, seen }: BorrowedFile, headword: LongestMatch) {
    const targets = new Map<string, BorrowedTarget[]>();
    for (const [char, han, type, entryId, tl] of rows) {
      const list = targets.get(char) ?? [];
      list.push({ han, type, entryId, tl });
      targets.set(char, list);
    }
    this.targets = targets;
    this.#headword = headword;
    this.#chars = new Map(chars);
    this.#total = chars.reduce((sum, [, count]) => sum + count, 1);
    for (const [char, before, after] of around) {
      const alone = before.reduce((sum, [, count]) => sum + count, 0);
      this.#around.set(char, { alone, before: new Map(before), after: new Map(after) });
    }
    this.#seenChars = new Set(seen.chars);
    this.#seenWords = new Set(seen.words);
  }

  /** 這個字佔例句的幾分之幾；空字串是句子的開頭、結尾、標點 */
  share(char: string): number {
    return (this.#chars.get(char) ?? 0) / this.#total;
  }

  /**
   * 一串連續的單字，各自照前後的字看是哪些字的借音，最合理的在前；照原字比較合理的是 null。
   * 鄰字也可能是借音，所以整串一起看：「這多」兩個字要一起換成「遮濟」才看得出來。
   */
  read(chars: readonly string[], from: number, to: number): (Reading | null)[] {
    const written = chars.slice(from, to).map((char, i): readonly (BorrowedTarget | string)[] => {
      const targets = this.targets.get(char);
      const [before, after] = [neighbour(chars, from + i - 1), neighbour(chars, from + i + 1)];
      return targets && !this.#seenChars.has(context(char, before, after)) ? [char, ...targets] : [char];
    });
    // 每個寫法配上左邊（右邊）最合理的寫法時，那一側的總分
    const side = (direction: 1 | -1) => {
      const totals: number[][] = [];
      const order = written.map((_, i) => (direction === 1 ? i : written.length - 1 - i));
      for (const i of order) {
        const previous = written[i - direction];
        const outside = neighbour(chars, from + i - direction);
        totals[i] = (written[i] ?? []).map((option) => {
          const pair = (other: string, tracked: boolean) =>
            this.#pair(hanOf(option), other, direction, (written[i]?.length ?? 0) > 1, tracked);
          if (!previous) return pair(outside, false);
          return Math.max(
            ...previous.map(
              (other, k) =>
                (totals[i - direction]?.[k] ?? 0) +
                this.#alone(other, previous) +
                pair(hanOf(other), previous.length > 1),
            ),
          );
        });
      }
      return totals;
    };
    const [left, right] = [side(1), side(-1)];
    return written.map((options, i) => {
      if (options.length === 1) return null;
      const scores = options.map(
        (option, k) => this.#alone(option, options) + (left[i]?.[k] ?? 0) + (right[i]?.[k] ?? 0),
      );
      const ranked = options
        .flatMap((target, k) =>
          typeof target === 'string' ? [] : [{ target, score: (scores[k] ?? 0) - (scores[0] ?? 0) }],
        )
        .sort((a, b) => b.score - a.score);
      const score = ranked[0]?.score ?? 0;
      // 例句裡從來沒有單獨用過的字（惦、嘸）不必再比，一律回報
      if (score <= MIN_SCORE && this.#around.has(hanOf(options[0] ?? ''))) return null;
      const likely = ranked.filter((r, k) => k === 0 || r.score > MIN_OTHER).slice(0, MAX_TARGETS);
      return { targets: likely.map(({ target }) => target) };
    });
  }

  /**
   * 從 at 開始，把一個或幾個字換成正字之後最長的詞目：「返去」→「轉去」。
   * accept 可以再加條件（first：只換第一個字）；沒有時是 null。
   */
  word(
    chars: readonly string[],
    at: number,
    accept: (end: number, first: boolean) => boolean,
  ): { length: number; han: string; type: VariantType } | null {
    const window = chars.slice(at, at + MAX_WORD);
    if (!window.some((char) => this.targets.has(char))) return null;
    let best: { length: number; han: string; type: VariantType } | null = null;
    const search = (i: number, written: readonly string[], type: VariantType | null) => {
      const possible = this.#headword.begins(written[0] ?? window[0], written[1] ?? window[1]);
      // 頭兩個字都決定了，卻沒有詞目這樣開頭：後面怎麼換都不必試
      if (i >= 2 && !possible) return;
      if (type !== null && possible) {
        const length = this.#headword.at(
          [...written, ...window.slice(i)],
          0,
          (end) => end >= Math.max(2, i, (best?.length ?? 0) + 1) && accept(at + end, i === 1),
        );
        const found = window.slice(0, length).join('');
        const around = context(found, neighbour(chars, at - 1), neighbour(chars, at + length));
        if (length > 0 && !this.#seenWords.has(found) && !this.#seenWords.has(around)) {
          best = { length, han: [...written, ...window.slice(i)].slice(0, length).join(''), type };
        }
      }
      for (let next = i; next < window.length; next++) {
        for (const target of this.targets.get(window[next] ?? '') ?? []) {
          search(next + 1, [...written, ...window.slice(i, next), target.han], type ?? target.type);
        }
      }
    };
    search(0, [], null);
    return best;
  }

  /**
   * 華語詞裡借義的字逐一換成正字：「是不是」→「是毋是」。chars 是整句，前後的字也要看。
   * 只換例句裡真的跟旁邊那個字接過的，「高興」不會變成「懸興」；沒有可以換的時是 null。
   */
  phrase(
    chars: readonly string[],
    from: number,
    to: number,
  ): { han: string; targets: BorrowedTarget[] } | null {
    // 只留這幾個字，不複製整行：一行可以有三十萬字
    const written = chars.slice(from, to);
    const targets: BorrowedTarget[] = [];
    for (let i = from; i < to; i++) {
      const before = i === from ? neighbour(chars, i - 1) : neighbour(written, i - 1 - from);
      const after = neighbour(chars, i + 1);
      const inside = (counts: Counts | undefined, next: string, at: number) =>
        at >= from && at < to && (counts?.has(next) ?? false);
      const [best] = (this.targets.get(chars[i] ?? '') ?? [])
        .filter(({ type, han }) => {
          const known = this.#around.get(han);
          return (
            type !== 'homophone' &&
            (inside(known?.before, before, i - 1) || inside(known?.after, after, i + 1))
          );
        })
        .map((target) => ({ target, score: this.#score(target.han, before, after) }))
        .sort((a, b) => b.score - a.score);
      if (!best || best.score <= this.#score(chars[i] ?? '', before, after)) continue;
      written[i - from] = best.target.han;
      targets.push(best.target);
    }
    return targets.length > 0 ? { han: written.join(''), targets } : null;
  }

  /** 這個字單獨成詞、前後是這兩個字，有多合理（對數） */
  #score(char: string, before: string, after: string): number {
    return this.#alone(char, [char, char]) + this.#beside(char, before, 1) + this.#beside(char, after, -1);
  }

  /** 這個字單獨成詞有多常見（對數）；沒有別的寫法可選時不必算 */
  #alone(option: BorrowedTarget | string, options: readonly unknown[]): number {
    return options.length > 1 ? Math.log((this.#around.get(hanOf(option))?.alone ?? 0) + 0.5) : 0;
  }

  /** 這個字單獨成詞時，跟旁邊那個字接在一起比照巧合多幾倍（對數）。direction 是 1 時 next 在左邊。 */
  #beside(char: string, next: string, direction: 1 | -1): number {
    const known = this.#around.get(char);
    const expected = ((known?.alone ?? 0) * (this.#chars.get(next) ?? 0)) / this.#total;
    const count = (direction === 1 ? known?.before : known?.after)?.get(next) ?? 0;
    return Math.log((count + SMOOTHING) / (expected + SMOOTHING));
  }

  /** 相鄰兩個字接在一起有多合理；兩個字都可能換字時，取兩邊各自看到的平均 */
  #pair(char: string, other: string, direction: 1 | -1, open: boolean, otherOpen: boolean): number {
    const own = open ? this.#beside(char, other, direction) : 0;
    const opposite = otherOpen ? this.#beside(other, char, direction === 1 ? -1 : 1) : 0;
    return open && otherOpen ? (own + opposite) / 2 : own + opposite;
  }
}

function hanOf(option: BorrowedTarget | string): string {
  return typeof option === 'string' ? option : option.han;
}

/** 前後的字；句子的開頭、結尾、標點與其他文字都當成空的 */
export function neighbour(chars: readonly string[], at: number): string {
  const char = chars[at] ?? '';
  return HAN.test(char) ? char : '';
}

export function context(char: string, before: string, after: string): string {
  return `${before}|${char}|${after}`;
}
