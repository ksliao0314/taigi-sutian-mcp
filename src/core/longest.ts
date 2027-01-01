/** 最長優先的詞典比對：從某個位置起，由長到短找出收錄的詞。 */
export class LongestMatch {
  /**
   * 第一個字 → 以它開頭的詞有哪些長度（由長到短），以及兩個字以上的詞第二個字有哪些（接成一個字串）。
   * 第二個字對不上的，不必把字接起來查。
   */
  readonly #byFirst = new Map<string, { lengths: number[]; seconds: string }>();
  readonly #words: { keys(): Iterable<string>; has(word: string): boolean };
  /** 兩個字以上的詞，頭兩個字是什麼；用到才建 */
  #beginnings: Set<string> | null = null;

  constructor(words: { keys(): Iterable<string>; has(word: string): boolean }) {
    this.#words = words;
    for (const word of words.keys()) {
      const first = firstChar(word);
      if (first === undefined) continue;
      let known = this.#byFirst.get(first);
      if (!known) {
        known = { lengths: [], seconds: '' };
        this.#byFirst.set(first, known);
      }
      const length = charCount(word);
      if (!known.lengths.includes(length)) known.lengths.push(length);
      const second = firstChar(word, first.length);
      if (second !== undefined && !known.seconds.includes(second)) known.seconds += second;
    }
    for (const { lengths } of this.#byFirst.values()) lengths.sort((a, b) => b - a);
  }

  /** 從 at 開始最長的詞有幾個字，沒有時是 0。accept 可以再加條件。 */
  at(chars: readonly string[], at: number, accept?: (end: number) => boolean): number {
    const known = this.#byFirst.get(chars[at] ?? '');
    if (!known) return 0;
    const longer = this.#longer(chars, at, known.seconds);
    for (const length of known.lengths) {
      // 條件（例如斷詞）比查表貴得多，有收錄的才判斷
      if (this.#has(chars, at, length, longer) && accept?.(at + length) !== false) return length;
    }
    return 0;
  }

  /** 從 at 開始收錄的每一個詞各有幾個字，由長到短 */
  *lengths(chars: readonly string[], at: number): Generator<number> {
    const known = this.#byFirst.get(chars[at] ?? '');
    if (!known) return;
    const longer = this.#longer(chars, at, known.seconds);
    for (const length of known.lengths) if (this.#has(chars, at, length, longer)) yield length;
  }

  /** 後面那個字是不是某個詞的第二個字；不是的話，兩個字以上的都不必查 */
  #longer(chars: readonly string[], at: number, seconds: string): boolean {
    // 只有前半個的罕用字（字幕的標記把一個字切成兩格）會和下一格接成另一個字，下一格的開頭就不是第二個字：不篩
    if (isFirstHalf(chars[at] ?? '')) return true;
    const second = firstChar(chars[at + 1] ?? '');
    return second === undefined || seconds.includes(second);
  }

  #has(chars: readonly string[], at: number, length: number, longer: boolean): boolean {
    if (at + length > chars.length) return false;
    if (length === 1) return this.#words.has(chars[at] ?? '');
    return longer && this.#words.has(chars.slice(at, at + length).join(''));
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
