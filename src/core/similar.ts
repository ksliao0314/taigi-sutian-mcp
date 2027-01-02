/** 整句話沒有單一詞條可以對應時，從辭典例句挑出華語翻譯最像的幾句（docs/05-tools.md 第 2 節）。 */
import { bigrams, mandarinText } from './text.ts';

/** 例句一共分屬幾個詞條的概數，算字組有多少見用 */
const ENTRIES = 9_000;
/** 少見的字組沒有記錄在幾個詞條出現，一律當成這個數字 */
const RARE = 20;
/** 前面挑過的句子已經有的字組，再出現時剩幾成分數：讓每一句補上不同的部分 */
const REPEATED = 0.3;

/** 查詢裡的每個二字組有多少見：越少見越能代表這句話在說什麼。common 是常見的字組在幾個詞條的例句翻譯裡出現 */
export function gramWeights(query: string, common: ReadonlyMap<string, number>): Map<string, number> {
  const weight = (gram: string) => Math.log(ENTRIES / (common.get(`exm ${gram}`) ?? RARE));
  // 只看有漢字的：拿拼音或英文的字母去比，挑出來的句子沒有關係
  const grams = [...bigrams(mandarinText(query))].filter((gram) => /\p{Script=Han}/u.test(gram));
  return new Map(grams.map((gram) => [gram, weight(gram)]));
}

/** 依序挑出最像的幾句：同樣的字組越多、越少見的越前面，一樣時挑短的。台語完全相同的只列一次 */
export function pickSimilar<T extends { han: string; mandarin: string | null }>(
  sentences: readonly T[],
  weights: ReadonlyMap<string, number>,
  limit: number,
): T[] {
  const left = new Map(weights);
  const pool = sentences.flatMap((sentence) => {
    const text = mandarinText(sentence.mandarin ?? '');
    const grams = [...weights.keys()].filter((gram) => text.includes(gram));
    return grams.length > 0 ? [{ sentence, grams, length: text.length }] : [];
  });
  const picked: T[] = [];
  while (picked.length < limit) {
    const scored = pool
      .filter(({ sentence }) => !picked.some(({ han }) => han === sentence.han))
      .map((item) => ({ ...item, score: item.grams.reduce((sum, gram) => sum + (left.get(gram) ?? 0), 0) }));
    const [best] = scored.sort((a, b) => b.score - a.score || a.length - b.length);
    if (!best) break;
    picked.push(best.sentence);
    for (const gram of best.grams) left.set(gram, (left.get(gram) ?? 0) * REPEATED);
  }
  return picked;
}
