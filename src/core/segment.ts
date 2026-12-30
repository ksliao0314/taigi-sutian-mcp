/**
 * 華語斷詞，只用來判斷幾個字是不是剛好跨在兩個華語詞中間。
 * 用執行環境內建的 Intl.Segmenter（ICU 的詞典），不另外帶詞庫；沒有這項功能時一律當作沒有跨詞。
 * 選它的理由與比較結果：docs/09-decisions.md P23。
 */
export class WordBoundaries {
  readonly #segmenter =
    typeof Intl.Segmenter === 'function' ? new Intl.Segmenter('zh-Hant', { granularity: 'word' }) : null;
  #line: readonly string[] | null = null;
  #starts: ReadonlySet<number> = new Set();

  /** chars 裡從 from 到 end 的字，頭或尾是不是落在某個詞的中間 */
  crosses(chars: readonly string[], from: number, end: number): boolean {
    if (!this.#segmenter) return false;
    if (this.#line !== chars) {
      this.#starts = startsOf(this.#segmenter, chars);
      this.#line = chars;
    }
    return !this.#starts.has(from) || !this.#starts.has(end);
  }
}

/** 每個詞從第幾個字開始，加上結尾 */
function startsOf(segmenter: Intl.Segmenter, chars: readonly string[]): ReadonlySet<number> {
  // 斷詞的位置以 UTF-16 單位計算，辭典有不少字佔兩個單位
  const at = new Map<number, number>();
  let units = 0;
  chars.forEach((char, i) => {
    at.set(units, i);
    units += char.length;
  });
  const starts = new Set([chars.length]);
  for (const { index } of segmenter.segment(chars.join(''))) {
    const start = at.get(index);
    if (start !== undefined) starts.add(start);
  }
  return starts;
}
