/**
 * 查詢裡不是要查的那幾個字：問句的外殼（台語怎麼說）、自己附上的拼音（毋通（m̄-thang））、提示（母湯（不可以））。
 * 規格：docs/05-tools.md「查詢的寫法」
 */
import { hasHan } from './text.ts';
import { keyToneless, parseWord, type Syllable } from './tl.ts';

const TAIGI = '(?:[台臺]語|閩南語|[台臺]灣話|[台臺]文)';
const HOW = '(?:怎麼|怎樣|如何|按怎|安怎)';
const SAY = '(?:說|講|唸|念|讀|寫|發音|表達|翻譯)';
const QUOTED = '[「『"](.+)[」』"]';
/** 「毋通」這個詞怎麼唸 */
const THIS = '(?:這一?[個个句]?(?:詞|字|話|說法))?';
const whole = (...frames: string[]) => frames.map((frame) => new RegExp(`^${frame}$`, 'u'));
/** 說了是在問台語的：整句是問句，括號裡才是要查的 */
const ASKED = whole(
  `${TAIGI}的?\\s*${QUOTED}${THIS}(?:要|該)?(?:${HOW}${SAY}|是什麼(?:意思)?|[說講寫唸]法)?`,
  `(?:${TAIGI}${HOW}${SAY}|${HOW}用${TAIGI}${SAY}|${TAIGI}\\s*[:：]|${TAIGI}(?=\\s))\\s*[,，:：]?\\s*(.+)`,
  `(.+?)${THIS}[\\s,，]*(?:的|用)?${TAIGI}(?:的)?(?:要|該)?(?:${HOW}${SAY}|是什麼|[說講寫]法)`,
  `(.+?)${THIS}(?:要|該)?${HOW}用${TAIGI}${SAY}`,
  `(.+?)(?:的|\\s+)${TAIGI}(?:正字)?`,
);
/** 問一個詞的讀音、寫法、意思的。華語句子也會這樣結尾（這個字怎麼寫），所以只在查不到時才拿掉。「這是什麼意思」問的不是「這」 */
const ASKED_WORD = whole(
  `(?:${TAIGI}的?)?(.+?)${THIS}[\\s,，]*(?:要|該)?${HOW}${SAY}`,
  `(?:${TAIGI}的?)?(..+?)${THIS}是什麼意思`,
  `(?:${TAIGI}的?)?(.+?)${THIS}的(?:讀音|發音|唸法|寫法|正字)`,
  `(?:${TAIGI}的?)?(..+?)${THIS}的意思`,
);

/** 去掉句尾的問號和外面的引號；是問句的，只留要查的那幾個字 */
function strip(query: string, frames: readonly RegExp[]): string {
  const asked = query.replace(/[?？\s]+$/u, '');
  const polite = asked.replace(/^請問(?:一下)?[\s,，]*/u, '');
  const inner = frames.map((frame) => frame.exec(polite)?.[1]).find((word) => word !== undefined);
  const rest = (inner ?? asked).replace(/^[「『"'\s]+|[」』"'\s]+$/gu, '');
  return rest === '' ? query : rest;
}

/** 「不可以台語怎麼說」→ 不可以。沒有外殼、或拿掉就沒有字時，照原樣 */
export const unwrapQuestion = (query: string): string => strip(query, ASKED);

const OPEN = '[(（\\[〔【「]?';
const CLOSE = '[)）\\]〕】」]?';
const HAN = '[\\p{Script=Han}\\p{Co}]+';
const LATIN = "[\\p{Script=Latin}\\p{M}\\p{Nd}\\s\\-'’/]+";
/** 中間一定有空白或括號：「A賽」「卡拉OK」是一個詞 */
const GAP = `(?:\\s+${OPEN}|${OPEN.slice(0, -1)})\\s*`;
const HAN_FIRST = new RegExp(`^(${HAN})${GAP}(${LATIN})${CLOSE}$`, 'u');
const LATIN_FIRST = new RegExp(`^(${LATIN})${GAP}(${HAN})\\s*${CLOSE}$`, 'u');

/** 要查的詞，和附在旁邊的拼音 */
export interface Plain {
  han: string;
  syllables: readonly Syllable[] | null;
  written: string;
  /** 一定是附上的拼音：在括號裡，或音節數和漢字相同、中間有連字號。不然也可能是漢羅（beh 去），要拿讀音來對 */
  sure: boolean;
}

/** 整串查不到時，只查裡面的那個詞：毋通（m̄-thang）、毋通怎麼唸。看不出來是 null */
export function plainWord(query: string): Plain | null {
  const [, first, second] = HAN_FIRST.exec(query) ?? LATIN_FIRST.exec(query) ?? [];
  if (first !== undefined && second !== undefined) {
    const [han, written] = hasHan(first) ? [first, second.trim()] : [second, first.trim()];
    const syllables = parseWord(written, { acceptPoj: true });
    if (!syllables) return null;
    const isBracketed = new RegExp(CLOSE.slice(0, -1), 'u').test(query);
    const isSameLength = [...han].length === syllables.length;
    if (!isBracketed && !isSameLength) return null;
    return { han, syllables, written, sure: isBracketed || (isSameLength && written.includes('-')) };
  }
  const han = strip(unwrapQuestion(query), ASKED_WORD);
  return han === strip(query, []) ? null : { han, syllables: null, written: '', sure: true };
}

/** 有標調時連聲調一起比；沒標調的只比音節 */
export function sameReading(written: readonly Syllable[], tl: string, toned: boolean): boolean {
  const known = parseWord(tl, { acceptPoj: true });
  if (known?.length !== written.length || keyToneless(known) !== keyToneless(written)) return false;
  return !toned || known.every(({ tone }, i) => tone === written[i]?.tone);
}

export interface Separate {
  words: string[];
  /** 括號裡的華語意思 */
  hint: string;
}

/**
 * 以音找字一次查一個詞。一次送好幾個（母湯、拍謝）時分開比；括號裡是意思的（母湯（不可以））當成提示。
 * 漢字用空白隔開的，每一段至少兩個字才算：「母 湯」是一個詞。拼音用空白隔開音節，所以只看標點
 */
export function separateWords(query: string): Separate {
  const [, outside, inside] = /^([^()（）]+)[(（]([^()（）]+)[)）]$/u.exec(query) ?? [];
  const isNoted = outside !== undefined && inside !== undefined && hasHan(outside);
  const hint = isNoted && hasHan(inside) ? inside.trim() : '';
  const plain = isNoted ? null : plainWord(query);
  const rest = strip(
    unwrapQuestion((isNoted ? outside : plain?.sure ? plain.han : query).trim()),
    ASKED_WORD,
  );
  const split = (separator: RegExp) => rest.split(separator).flatMap((word) => word.trim() || []);
  const marked = split(/[,，、;；/／。]+/u);
  if (marked.length > 1) return { words: marked, hint };
  // 漢羅的空白是詞或音節的界線（食飽 beh khì），不分開
  const spaced = hasHan(rest) && !/\p{Script=Latin}/u.test(rest) ? split(/\s+/u) : [];
  const apart = spaced.length > 1 && spaced.every((word) => [...word].length > 1);
  return { words: apart ? spaced : [rest], hint };
}
