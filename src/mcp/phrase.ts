/** 好幾個詞連在一起的寫法：查例句找依據，組成給呼叫端的說明。規格：docs/05-tools.md 第 1 節。 */
import { occursIn, splitPhrase } from '../core/phrase.ts';
import { stripHanMarks } from '../core/text.ts';
import type { ToolContext } from './tool.ts';

/** 最多核對幾句例句 */
const EXAMPLES = 8;

export interface Attested {
  /** 拆開來的詞條，依原文順序，不重複 */
  parts: number[];
  /** 例句就這樣寫；false 是只知道拆開來每個詞都有收 */
  quoted: boolean;
  /** 依據是什麼 */
  evidence: string;
  /** 拆開來是哪幾個詞 */
  split: string;
}

/** 教育部的例句就這樣寫，或拆開來每個詞辭典都有收；都不是時是 null */
export async function attest(
  { store, lexicon, entryUrlTemplate }: ToolContext,
  query: string,
): Promise<Attested | null> {
  const phrase = splitPhrase(lexicon, query);
  if (!phrase) return null;
  const { text, plain } = phrase;
  const found = await store.findExamples(text, EXAMPLES);
  const example = found.find(({ han }) => occursIn(lexicon, han, text));
  if (!example && !plain) return null;

  const split = `拆開來是：${phrase.words.map(({ han, reading }) => `${han} ${reading.tl}`).join('＋')}。`;
  const parts = [...new Set(phrase.words.map(({ reading }) => reading.entryId))];
  if (!example) {
    const evidence = `「${text}」不是單一詞目，但拆開來每個詞教育部辭典都有收，意思相符就可以這樣寫。`;
    return { parts, quoted: false, evidence, split };
  }
  const { han, tl, mandarin, entryId, headword } = example;
  const url = entryUrlTemplate.replace('{id}', String(entryId));
  return {
    parts,
    quoted: true,
    split,
    evidence:
      `「${text}」不是單一詞目，但教育部辭典的例句就這樣寫，意思相同的話寫法沒有問題。` +
      `例句：${han}　${tl}${mandarin ? `（${mandarin}）` : ''}　出自詞條「${stripHanMarks(headword)}」${url} 。`,
  };
}
