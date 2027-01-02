/** 同一個字開頭的詞 */
interface Opening {
  /** 有哪些長度，由長到短 */
  lengths: readonly number[];
  /** 兩個字以上的詞第二個字有哪些，接成一個字串 */
  seconds: string;
  /** 對應 seconds 的每一格：以這兩個字開頭的詞有哪些長度，一個長度一個位元（見 bitOf） */
  masks: string;
}

const ANY_LENGTH = 0xffff;
/** 一格只有 16 個位元，15 個字以上的共用最後一個 */
const bitOf = (length: number): number => 1 << Math.min(length, 15);

/** 最長優先的詞典比對：從某個位置起，由長到短找出收錄的詞。 */
export class LongestMatch {
  /** 第一個字 → 以它開頭的詞 */
  readonly #byFirst = new Map<string, Opening>();
  readonly #words: { keys(): Iterable<string>; has(word: string): boolean };
  /** 兩個字以上的詞，頭兩個字是什麼；用到才建 */
  #beginnings: Set<string> | null = null;

  constructor(words: { keys(): Iterable<string>; has(word: string): boolean }) {
    this.#words = words;
    const masks = new Map<Opening, number[]>();
    /** 長度的組合只有幾十種，相同的共用一份 */
    const combinations = new Map<string, readonly number[]>();
    for (const word of words.keys()) {
      const first = firstChar(word);
      if (first === undefined) continue;
      let known = this.#byFirst.get(first);
      if (!known) {
        known = { lengths: [], seconds: '', masks: '' };
        this.#byFirst.set(first, known);
        masks.set(known, []);
      }
      const length = charCount(word);
      if (!known.lengths.includes(length)) {
        const lengths = known.lengths.concat(length).sort((a, b) => b - a);
        const key = lengths.join();
        known.lengths = combinations.get(key) ?? lengths;
        combinations.set(key, known.lengths);
      }
      const second = firstChar(word, first.length);
      if (second === undefined) continue;
      let at = known.seconds.indexOf(second);
      if (at < 0) {
        at = known.seconds.length;
        known.seconds += second;
      }
      const mask = masks.get(known) ?? [];
      mask[at] = (mask[at] ?? 0) | bitOf(length);
      // 罕用字佔兩格，補滿才對得齊
      if (second.length > 1) mask[at + 1] = 0;
    }
    for (const [known, mask] of masks) {
      known.masks = String.fromCharCode(...mask);
    }
  }

  /** 從 at 開始最長的詞有幾個字，沒有時是 0。accept 可以再加條件。 */
  at(chars: readonly string[], at: number, accept?: (end: number) => boolean): number {
    const known = this.#byFirst.get(chars[at] ?? '');
    if (!known) return 0;
    const mask = this.#mask(chars, at, known);
    // 最常見的情形：後面那個字接不上，只可能是單字。長度由長到短，所以最後一個才會是 1
    if (mask === 0) {
      const single = known.lengths.at(-1) === 1 && this.#has(chars, at, 1, mask);
      return single && accept?.(at + 1) !== false ? 1 : 0;
    }
    for (const length of known.lengths) {
      // 條件（例如斷詞）比查表貴得多，有收錄的才判斷
      if (this.#has(chars, at, length, mask) && accept?.(at + length) !== false) return length;
    }
    return 0;
  }

  /** 從 at 開始收錄的每一個詞各有幾個字，由長到短 */
  *lengths(chars: readonly string[], at: number): Generator<number> {
    const known = this.#byFirst.get(chars[at] ?? '');
    if (!known) return;
    const mask = this.#mask(chars, at, known);
    for (const length of known.lengths) if (this.#has(chars, at, length, mask)) yield length;
  }

  /** 以這兩個字開頭的詞有哪些長度；沒有的長度不必把字接起來查 */
  #mask(chars: readonly string[], at: number, { seconds, masks }: Opening): number {
    // 只有前半個的罕用字（字幕的標記把一個字切成兩格）會和下一格接成另一個字，下一格的開頭就不是第二個字：不篩
    if (isFirstHalf(chars[at] ?? '')) return ANY_LENGTH;
    const second = firstChar(chars[at + 1] ?? '');
    if (second === undefined) return ANY_LENGTH;
    const index = seconds.indexOf(second);
    return index < 0 ? 0 : masks.charCodeAt(index);
  }

  #has(chars: readonly string[], at: number, length: number, mask: number): boolean {
    if (at + length > chars.length) return false;
    if (length === 1) return this.#words.has(chars[at] ?? '');
    if (mask === 0 || ((mask & bitOf(length)) === 0 && !isUneven(chars, at, length))) return false;
    return this.#words.has(chars.slice(at, at + length).join(''));
  }

  /** 有沒有兩個字以上的詞以這兩個字開頭 */
  begins(first: string | undefined, second: string | undefined): boolean {
    if (!this.#beginnings) {
      this.#beginnings = new Set();
      for (const word of this.#words.keys()) {
        const [a, b] = word;
        if (b !== undefined) this.#beginnings.add(`${a}${b}`);
      }
    }
    return this.#beginnings.has(`${first}${second}`);
  }
}

/** 從 from 起的一個字，罕用字佔兩個編碼單位；沒有字時是 undefined */
function firstChar(word: string, from = 0): string | undefined {
  const code = word.codePointAt(from);
  if (code === undefined) return undefined;
  return code > 0xffff ? String.fromCodePoint(code) : word.charAt(from);
}

/** 這幾格接起來的字數可能和格數不同：空的格子（查詢時不看的符號）、一格兩個字，或一個罕用字切成兩格 */
function isUneven(chars: readonly string[], at: number, length: number): boolean {
  for (let i = at; i < at + length; i++) {
    const char = chars[i] ?? '';
    if (char.length === 1 ? isFirstHalf(char) : (char.codePointAt(0) ?? 0) <= 0xffff || char.length > 2) {
      return true;
    }
  }
  return false;
}

/** 是不是罕用字的前半個編碼單位，後面沒有接上另一半 */
function isFirstHalf(char: string): boolean {
  return char.length === 1 && (char.charCodeAt(0) & 0xfc00) === 0xd800;
}

/** 有幾個字：編碼單位的數目，扣掉成對的（罕用字佔兩個） */
function charCount(word: string): number {
  let count = word.length;
  for (let i = 0; i + 1 < word.length; i++) {
    if ((word.codePointAt(i) ?? 0) > 0xffff) {
      count--;
      i++;
    }
  }
  return count;
}
