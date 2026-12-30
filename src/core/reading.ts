/** 讀音的型別。拼音與說明一律是來源原文。 */

export type ReadingKind = 'main' | 'alt' | 'colloquial' | 'contracted';
/** 文讀、白讀、俗讀；空字串表示官方沒有標 */
export type Register = '' | '文' | '白' | '俗';

export interface Reading {
  tl: string;
  kind: ReadingKind;
  register: Register;
  /** 讀法後面的漢字說明 */
  note: string | null;
}
