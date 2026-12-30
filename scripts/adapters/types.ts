/** 轉接器輸出的正規化資料。文字欄位一律是來源原文。 */

import type { Reading } from '../../src/store/types.ts';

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

export interface MoeData {
  entries: Map<number, EntryRow>;
  senses: SenseRow[];
  examples: ExampleRow[];
  relations: RelationRow[];
  /** 讀音欄裡實際寫出的文白註記數；一個註記涵蓋同一格的全部讀法 */
  registerMarks: Record<string, number>;
  /** 各工作表的列數，不含標題列 */
  sheetCounts: Record<string, number>;
  /** 無法匯入的列；正常情況是空的 */
  problems: string[];
}
