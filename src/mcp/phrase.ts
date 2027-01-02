/** 好幾個詞連在一起的寫法：查例句找依據，組成給呼叫端的說明。規格：docs/05-tools.md 第 1 節。 */
import { occursIn, otherNegation, splitPhrase } from '../core/phrase.ts';
import { stripHanMarks } from '../core/text.ts';
import type { ExampleHit, ExamplePhrase } from '../store/types.ts';
import type { ToolContext } from './tool.ts';

/** 最多核對幾句例句 */
const EXAMPLES = 8;

export interface Attested {
  /**
   * quoted：例句就這樣寫。plain：例句沒有，但拆開來每個詞都有收。
   * negation：拆得開，但辭典收的是另一個否定的字（毋要緊 → 無要緊）。
   * apart：拆得開，但有不常單獨使用的單字，可能是借音字（甲意）
   */
  kind: 'quoted' | 'plain' | 'negation' | 'apart';
  /** 該看的詞條：拆開來的各個詞，依原文順序；negation 是辭典收的那幾個。不重複 */
  parts: number[];
  /** 依據是什麼 */
  evidence: string;
  /** 拆開來是哪幾個詞；negation 是空的 */
  split: string;
}

/** 沒有單一詞條可以對應的華語說法（「放在」「我們家」），辭典例句多半怎麼寫 */
export function exampleWording(query: string, phrase: ExamplePhrase | null): string {
  if (!phrase) return '';
  const { han, times, sentences } = phrase;
  return `辭典例句的華語翻譯有「${query.trim()}」的 ${sentences} 句，台語有 ${times} 句寫「${han}」。`;
}

/** 沒有單一詞條可以對應時（整句話、「好喝」），辭典裡最像的例句。意思不一定相同，要請呼叫端看過再參考 */
export function similarSentences(
  query: string,
  sentences: readonly ExampleHit[],
  urlTemplate: string,
): string {
  if (sentences.length === 0) return '';
  const listed = sentences.map(({ han, tl, mandarin, entryId, headword }, i) => {
    const url = urlTemplate.replace('{id}', String(entryId));
    return `${i + 1}. ${han}　${tl}（${mandarin}）　出自詞條「${stripHanMarks(headword)}」${url} 。`;
  });
  return `辭典例句的華語翻譯裡，和「${query.trim()}」用字最像的有這幾句，意思不一定相同，可以參考台語怎麼寫：${listed.join('')}`;
}

/** 教育部的例句就這樣寫，拆開來每個詞辭典都有收，或只差在否定的字；都不是時是 null */
export async function attest(
  { store, lexicon, entryUrlTemplate }: ToolContext,
  query: string,
): Promise<Attested | null> {
  const phrase = splitPhrase(lexicon, query);
  if (!phrase) return null;
  const { text, plain, apart } = phrase;
  const quote = async (part: string) =>
    (await store.findExamples(part, EXAMPLES)).find(({ han }) => occursIn(lexicon, han, part));
  const example = await quote(text);
  if (!example && !plain && !apart) return null;

  const other = example || apart ? null : otherNegation(lexicon, phrase.words);
  // 「袂去」「無去」都有人說，意思不同：例句用過的就不算
  if (other && (other.written === text || !(await quote(other.written)))) {
    const entries = other.owners.map((owner) => lexicon.entry(owner));
    const listed = [...new Set(entries.map(({ han }) => `「${stripHanMarks(han)}」`))].join('');
    return {
      kind: 'negation',
      parts: [...new Set(entries.map(({ id }) => id))],
      evidence: `教育部辭典收的是${listed}，沒有「${other.written}」。表示否定的字不能隨意互換，意思相同的話用辭典的寫法。`,
      split: '',
    };
  }

  const split = `拆開來是：${phrase.words.map(({ han, reading }) => `${han} ${reading.tl}`).join('＋')}。`;
  const parts = [...new Set(phrase.words.map(({ reading }) => reading.entryId))];
  if (!example && apart) {
    const evidence = `「${text}」不是單一詞目。拆開來每一段辭典都有收，但有很少單獨使用的字，也可能是照聲音寫的借音字：拆開來的意思和句子對得上，才可以這樣寫。`;
    return { kind: 'apart', parts, evidence, split };
  }
  if (!example) {
    const evidence = `「${text}」不是單一詞目，但拆開來每個詞教育部辭典都有收，意思相符就可以這樣寫。`;
    return { kind: 'plain', parts, evidence, split };
  }
  const { han, tl, mandarin, entryId, headword } = example;
  const url = entryUrlTemplate.replace('{id}', String(entryId));
  return {
    kind: 'quoted',
    parts,
    split,
    evidence:
      `「${text}」不是單一詞目，但教育部辭典的例句就這樣寫，意思相同的話寫法沒有問題。` +
      `例句：${han}　${tl}${mandarin ? `（${mandarin}）` : ''}　出自詞條「${stripHanMarks(headword)}」${url} 。`,
  };
}
