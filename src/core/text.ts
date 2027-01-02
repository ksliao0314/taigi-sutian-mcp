/** 文字正規化與二字組：查詢與建置共用，兩邊必須用同一套規則。只用於比對，回傳一律用原文。 */

/** 官方檔漢字欄的註記，如「一【替】」表示替代字 */
const HAN_MARK = /【[^】]*】/g;

export function hasHan(text: string): boolean {
  return /\p{Script=Han}/u.test(text);
}

/** 詞目去掉註記，其餘原樣 */
export function stripHanMarks(han: string): string {
  return han.replace(HAN_MARK, '');
}

/** 詞目的正規形：去註記、去標點與空白、轉小寫 */
export function hanKey(han: string): string {
  return stripHanMarks(han)
    .normalize('NFC')
    .replace(/[\p{P}\p{S}\p{Z}\p{Cf}\s]+/gu, '')
    .toLowerCase();
}

/** 句子頭尾的標點，和把整句括起來的引號：「吃飯！」查「吃飯」。只有標點時原樣傳回 */
export function trimPunctuation(text: string): string {
  const bare = text
    .replace(/^[「『“"](.*)[」』”"]$/su, '$1')
    .replace(/^[\s，。！？、；：…,.!?;:~～]+|[\s，。！？、；：…,.!?;:~～]+$/gu, '');
  return bare === '' ? text : bare;
}

/** 全形的英文字母、數字與連字號轉成半形。其他標點不動：諺語詞目裡有全形逗號 */
export function halfWidth(text: string): string {
  return text
    .replace(/[Ａ-Ｚａ-ｚ０-９－]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(/[\u2010\u2011\u2212]/g, '-'); // 看起來和 - 一樣的連字號，排版軟體和部分 AI 工具會用
}

/**
 * 官方詞目與釋義寫「臺灣」，對應華語寫「台中市」；官方釋義寫全形的「Ｔ字形」，一般人打半形。
 * 查詢時都視為同一個字。
 */
function foldVariants(text: string): string {
  return halfWidth(text).replaceAll('台', '臺');
}

/** 只有一般的漢字。辭典裡 98% 的詞都是，除了「台」以外沒有要處理的，載入詞表時快四倍 */
const PLAIN = /^[\u3400-\u4dbf\u4e00-\u9fff]+$/;

/** 詞目、異用字的查詢鍵 */
export function searchKey(han: string): string {
  return PLAIN.test(han) ? han.replaceAll('台', '臺') : hanKey(foldVariants(han));
}

/** 內文（對應華語、釋義、例句）的比對形式：標點保留 */
export function searchText(text: string): string {
  return PLAIN.test(text) ? text.replaceAll('台', '臺') : foldVariants(text.normalize('NFC')).toLowerCase();
}

/** 連續的文字（不跨標點與空白）；\p{Co} 是官方檔用到的造字區 */
const RUN = /[\p{L}\p{M}\p{N}\p{Co}]+/gu;

/** 一段文字裡不重複的二字組。text 必須先經過 searchKey 或 searchText。 */
export function bigrams(text: string): Set<string> {
  const out = new Set<string>();
  for (const [run] of text.matchAll(RUN)) {
    const chars = [...run];
    for (let i = 0; i + 1 < chars.length; i++) out.add(`${chars[i]}${chars[i + 1]}`);
  }
  return out;
}

/** 一段文字裡不重複的單字 */
export function unigrams(text: string): Set<string> {
  return new Set([...text.matchAll(RUN)].flatMap(([run]) => [...run]));
}

/** 查詢字串能不能搜尋內文：至少要有連續兩個字 */
export function hasBigram(query: string): boolean {
  return bigrams(searchText(query)).size > 0;
}

/** 命中處前後各 radius 個字的原文，截斷的一側加「…」。pattern 必須先經過 searchText。 */
export function excerpt(text: string, pattern: string, radius = 15): string {
  const folded = searchText(text);
  let start = folded.indexOf(pattern);
  let end = start + pattern.length;
  if (folded.length !== text.length) {
    // 正規化改變了長度：逐字找出原文裡對應的起訖
    start = 0;
    while (start < text.length && !searchText(text.slice(start)).startsWith(pattern)) start++;
    end = start + 1;
    while (end < text.length && searchText(text.slice(start, end)).length < pattern.length) end++;
  }
  const before = [...text.slice(0, Math.max(0, start))];
  const after = [...text.slice(end)];
  return [
    before.length > radius ? '…' : '',
    before.slice(-radius).join(''),
    text.slice(Math.max(0, start), end),
    after.slice(0, radius).join(''),
    after.length > radius ? '…' : '',
  ].join('');
}
