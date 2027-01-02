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

/**
 * 華語裡同一個字的不同寫法。官方釋義照教育部標準字寫「溼」「祕」「晒」，對應華語與一般人多半寫「濕」「秘」「曬」。
 * 每組第一個字當代表。只用來比對華語，不用在台語：「麵」「麪」在台語裡也是同一個字，但用字對不對正是要檢查的。
 */
const SAME_CHAR =
  '濕溼 污汙 秘祕 曬晒 痺痹 裡裏 啟啓 痴癡 姪侄 鏽銹 豔艷 黏粘 跡蹟 群羣 峰峯 床牀 線綫 麵麪 吃喫 為爲 著着 蔥葱 衛衞 夠够 ' +
  '嘆歎 罵駡 閒閑 攜携 暱昵 你妳 腳脚 灶竈 粽糉 抬擡 檯枱 槓杠 鏟剷 瞇眯 強彊 廁厠 廚厨 櫥橱 鹼碱 醃腌 咒呪 塗涂 牆墻 幫幇 ' +
  '庵菴 淒悽 撐撑 拐枴 敘叙 棲栖 槍鎗 洩泄 涼凉 滷鹵 燻熏 呆獃 杯盃 妝粧 糧粮 繡綉 缽鉢 脈脉 席蓆 薯藷 虱蝨 豬猪 貓猫 剩賸 ' +
  '碰踫 遍徧 鄰隣 雞鷄 韁繮 飢饑 麼麽 暖煖 恆恒 唇脣 喧諠 嘗嚐 彷仿';
/** 在一個詞裡常混用，單獨一個字時意思不同：「計畫」「計劃」相同，「畫」「劃」不同。一個字的查詢不互通 */
const SAME_IN_WORD =
  '煙菸 占佔 念唸 鋪舖 週周 布佈 注註 托託 升昇 炮砲 回迴 遊游 畫劃 分份 欲慾 酸痠 致緻 愈癒 夥伙 沉沈 沙砂 拼拚 並併 讚贊 ' +
  '團糰 搧扇 餵喂 姊姐 什甚 果菓 帳賬 凶兇 溜蹓 哄閧 鍊鏈';
const table = (groups: string) =>
  new Map(
    groups.split(' ').flatMap((group) => [...group].slice(1).map((char) => [char, group[0] ?? ''] as const)),
  );
const SAME = table(SAME_CHAR);
const SAME_MORE = new Map([...SAME, ...table(SAME_IN_WORD)]);
const ANY_SAME = new RegExp(`[${[...SAME_MORE.keys()].join('')}]`, 'gu');

/** 華語文字的比對形式：searchText 再加上華語異體字互通 */
export function mandarinText(text: string): string {
  return searchText(text).replace(ANY_SAME, (char) => SAME_MORE.get(char) ?? char);
}

/** 同上，給已經是 searchText 的單一個字 */
export const mandarinChar = (char: string): string => SAME_MORE.get(char) ?? char;

/** 一個華語詞的查詢鍵：和 mandarinText 相同，但只有一個字的，意思不同的字不互通 */
export function mandarinKey(word: string): string {
  const key = searchText(word);
  return [...key].length === 1 ? (SAME.get(key) ?? key) : mandarinText(word);
}

/** 比對時用的華語詞換回查詢裡的寫法，顯示用：查「贊成」不要說成「讚成」 */
export function asTyped(query: string, key: string): string {
  const folded = mandarinText(query);
  const at = folded.indexOf(key);
  return at >= 0 && folded.length === query.length ? query.slice(at, at + key.length) : key;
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

/** 命中處前後各 radius 個字的原文，截斷的一側加「…」。pattern 必須先經過 fold。 */
export function excerpt(text: string, pattern: string, radius = 15, fold = searchText): string {
  const folded = fold(text);
  let start = folded.indexOf(pattern);
  let end = start + pattern.length;
  if (folded.length !== text.length) {
    // 正規化改變了長度：逐字找出原文裡對應的起訖
    start = 0;
    while (start < text.length && !fold(text.slice(start)).startsWith(pattern)) start++;
    end = start + 1;
    while (end < text.length && fold(text.slice(start, end)).length < pattern.length) end++;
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
