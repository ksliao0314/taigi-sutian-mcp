/** 轉接器輸出的正規化資料。文字欄位一律是來源原文。 */

import type { Reading } from '../../src/store/types.ts';

/** 詞目類型 → 排序值，數字越小越優先 */
export const TYPE_RANK: Readonly<Record<string, number>> = {
  主詞目: 0,
  臺華共同詞: 1,
  單字不成詞者: 2,
  近反義詞不單列詞目者: 3,
  附錄: 4,
};

export interface ReadingRow extends Reading {
  keyTonal: string;
  keyToneless: string;
  sylCount: number;
}

export interface EntryRow {
  id: number;
  /** 漢字欄原文，含【替】註記 */
  han: string;
  hanKey: string;
  isSubstitute: boolean;
  type: string;
  categories: string;
  freq: number;
  ord: number;
  readings: ReadingRow[];
  hanVariants: string[];
}

export interface SenseRow {
  id: number;
  entryId: number;
  seq: number;
  pos: string;
  definition: string;
}

export interface ExampleRow {
  entryId: number;
  senseId: number;
  seq: number;
  han: string;
  tl: string;
  mandarin: string;
}

export interface RelationRow {
  kind: 'synonym' | 'antonym';
  entryId: number;
  senseId: number | null;
  targetEntryId: number;
  targetSenseId: number | null;
}

/** 「詞彙比較」工作表裡，一個華語詞對到一個詞條 */
export interface DialectTerm {
  entryId: number;
  /** 華語詞目原文 */
  term: string;
  /** 十個腔調裡有幾個這樣說 */
  dialects: number;
}

/** 「詞彙比較」工作表裡，一個華語詞的一種說法 */
export interface DialectWord {
  term: string;
  /** 漢字欄原文；用假名寫、對得到詞目的，是那個詞目的寫法 */
  han: string;
  /** 最多腔調用的讀音 */
  tl: string;
  /** 十個腔調裡有幾個這樣說 */
  dialects: number;
  isHeadword: boolean;
}

export interface MoeData {
  entries: Map<number, EntryRow>;
  senses: SenseRow[];
  examples: ExampleRow[];
  relations: RelationRow[];
  dialectTerms: DialectTerm[];
  /** 每一種說法，含不是詞目的 */
  dialectSpoken: DialectWord[];
  /** 「詞彙比較」的說法（華語詞、漢字各算一種）怎麼處理的 */
  dialectWords: { mapped: number; other_reading: number; not_headword: number };
  /** 讀音欄裡實際寫出的文白註記數；一個註記涵蓋同一格的全部讀法 */
  registerMarks: Record<string, number>;
  /** 各工作表的列數，不含標題列 */
  sheetCounts: Record<string, number>;
  /** 無法匯入的列；正常情況是空的 */
  problems: string[];
}
