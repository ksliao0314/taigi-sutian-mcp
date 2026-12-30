/** 最長優先的詞典比對：從某個位置起，由長到短找出收錄的詞。 */
export class LongestMatch {
  /** 第一個字 → 以它開頭的詞有哪些長度，由長到短 */
  readonly #lengths = new Map<string, number[]>();
  readonly #words: { has(word: string): boolean };

  constructor(words: { keys(): Iterable<string>; has(word: string): boolean }) {
    this.#words = words;
    for (const word of words.keys()) {
      const [first, ...rest] = word;
      if (first === undefined) continue;
      const lengths = this.#lengths.get(first);
      const length = rest.length + 1;
      if (!lengths) this.#lengths.set(first, [length]);
      else if (!lengths.includes(length)) lengths.push(length);
    }
    for (const lengths of this.#lengths.values()) lengths.sort((a, b) => b - a);
  }

  /** 從 at 開始最長的詞有幾個字，沒有時是 0。accept 可以再加條件。 */
  at(chars: readonly string[], at: number, accept?: (end: number) => boolean): number {
    for (const length of this.#lengths.get(chars[at] ?? '') ?? []) {
      if (at + length > chars.length || !this.#words.has(chars.slice(at, at + length).join(''))) continue;
      // 條件（例如斷詞）比查表貴得多，有收錄的才判斷
      if (accept?.(at + length) !== false) return length;
    }
    return 0;
  }
}
