/** 用華語找台語：先列哪一個，以及查詢本身找不到的後備做法（docs/05-tools.md 第 2 節）。 */
import { hanKey, mandarinKey } from './text.ts';

/** 釋義的短語最長幾個字 */
const MAX_PHRASE = 8;
/** 列舉裡有一段是長句時，至少幾個字才算完整的說法：「一般來說」算，「植物」「時間」只是句子的一部分 */
const WHOLE = 4;
const DEF_LEAD =
  /^(?:用來形容|形容一個人|形容人|形容|引申為|引申指|引申作|引申|比喻|亦指|也指|泛指|俗稱|又稱|稱為|也就是|意即|即|指|或)/;
const DEF_TAIL = /(?:的樣子|的意思|等等|等|的)$/;

/** 說明用的字自己也可以是意思：「比喻、形容。」 */
const ALSO_WORD = /^(?:比喻|形容)$/;

/** 括號裡是用法、讀音、出處的補充，不是意思 */
const ASIDE = /[（(][^（()）]*[）)]/g;
const QUOTED = /[「『《〈]([^「」『』《》〈〉]*)[」』》〉]/gu;
/** 引號裡的詞是反過來的意思（「與『南』相對」「是『大』的相反」），或是套用的句型（「一……就……」） */
const OPPOSITE = /^(?:[、和與]?[「『][^」』]*[」』])*(?:相[對反]|的相反|的反義)/;
const PATTERN = /[…⋯]/;
/** 標點；分句時頓號和引號另外處理 */
const MARKS = /[\p{P}\p{S}\p{Z}\s]+/u;
const CLAUSE = /(?:(?![、「])[\p{P}\p{S}\p{Z}\s])+/u;

/**
 * 釋義裡獨立成句的短語；「形容……」「……的樣子」這類說明用的字去掉與不去掉各算一個。
 * 從長句切下來的不算：引號旁邊的半句（「才有『佈田花』之名」不是在說「才有」）、括號裡的補充，
 * 以及用頓號列舉、卻有一段是長句的（「臺灣、閩南、潮州等地區的民間俗文學」不是在說「臺灣」）。引號裡的詞自己算一個。
 */
export function phrases(definition: string): Set<string> {
  const out = new Set<string>();
  const add = (part: string) => {
    const short = part.replace(DEF_LEAD, '');
    if (short === '' && !ALSO_WORD.test(part)) return;
    for (const text of [part, short, part.replace(DEF_TAIL, ''), short.replace(DEF_TAIL, '')]) {
      // 去掉說明用的字以後只剩一個字的不收：「指頭」不是在說「頭」
      const length = [...text].length;
      if (length <= MAX_PHRASE && length >= (text === part ? 1 : 2)) out.add(text);
    }
  };
  const plain = definition
    .replace(ASIDE, '')
    .replace(QUOTED, (_, inner: string, at: number, whole: string) => {
      const rest = whole.slice(at + inner.length + 2);
      if (!OPPOSITE.test(rest) && !PATTERN.test(inner)) for (const part of inner.split(MARKS)) add(part);
      return '「';
    });
  for (const clause of plain.split(CLAUSE)) {
    const parts = clause.split('、');
    const bare = (part: string) => [...part.replace(DEF_LEAD, '').replace(DEF_TAIL, '')].length;
    const least = parts.length > 1 && parts.some((part) => bare(part) > MAX_PHRASE) ? WHOLE : 1;
    for (const part of parts) {
      if (!part.includes('「') && (bare(part) >= least || ALSO_WORD.test(part))) add(part);
    }
  }
  return out;
}

/**
 * 這個釋義是不是就在說這個華語詞：第一句只有它，或它和別的說法並列（「不可以、不要。」）。
 * 在後面的句子、長句裡提到的不算：「蕈菇類。原產於中國、日本。」不是在說日本。term 要先經過 mandarinKey
 */
export function isDefinedAs(definition: string, term: string): boolean {
  const [first = ''] = definition.split('。');
  return !/[，,；;：:]/.test(first) && [...phrases(first)].some((phrase) => mandarinKey(phrase) === term);
}

export interface Candidate {
  han: string;
  /** 常用度，見 docs/02-data.md */
  freq: number;
  /** 這個詞條一共對應幾個華語詞 */
  meanings: number;
  /** 這個華語詞是第幾個釋義裡的短語，0 是釋義裡沒有 */
  sense: number;
  /** 官方「詞彙比較」的十個腔調裡，有幾個這樣說；沒有調查到是 0 */
  dialects: number;
}

/** 十個腔調裡至少幾個這樣說，才算通行的說法 */
export const COMMON_DIALECTS = 5;
/** 十個腔調都這樣說時加幾分 */
const DIALECT_WEIGHT = 8;

/**
 * 一個華語詞對到好幾個台語詞時，哪一個先列。分數高的在前：
 * 常用的、意思專一的（對應的華語少）、官方釋義就這樣寫的（「有身」的釋義是「懷孕。」）、
 * 官方調查裡較多腔調這樣說的（「聊天」有八個腔調說開講）；
 * 多字的華語詞先列多字的台語詞（「老鼠」先列鳥鼠，不是鼠）。
 */
export function closeness(term: string, { han, freq, meanings, sense, dialects }: Candidate): number {
  const shorter = [...term].length > 1 && [...hanKey(han)].length === 1;
  const defined = sense === 0 ? 0 : sense === 1 ? 4 : 2;
  const spread = (DIALECT_WEIGHT * dialects) / 10;
  return Math.log(1 + freq) - 2 * Math.log(1 + meanings) + defined + spread - (shorter ? 2 : 0);
}

/**
 * 「詞彙比較」的華語詞可以用哪些詞查到。附註不算：「去世（委婉）」用「去世」查；
 * 「么兒、么子」兩個都可以。
 */
export function surveyTerms(term: string): string[] {
  return term
    .replace(/[（(][^）)]*[）)]/g, '')
    .split('、')
    .map((text) => mandarinKey(text.trim()))
    .filter(Boolean);
}

/** 程度副詞；去掉之後只剩一個字也算（很累 → 累） */
const DEGREE = /^(?:非常|有夠|有點兒|有點|十分|很|太|超|蠻|滿|挺)/;
/**
 * 也是形容詞的字，去掉之後只剩一個字的排最後：「好餓」是「餓」，「真相」不是「相」。
 * 問句不拆：「好不好」不是「不好」，「真的假的」不是「假的」
 */
const DEGREE_LONG = /^(?!好不|真的?假)(?:真的|真|好|最|更)/;
/** 不會是別的詞開頭的程度副詞：「很快」是「很」加「快」，「超車」不是「超」加「車」 */
const DEGREE_SURE = /^(?:非常|有夠|有點兒|有點|十分|很|太)/;
const TAIL = /(?:死了|極了|得很|一點兒|一點|一下|起來|了|的|著|嗎|呢|啊|呀|吧|啦|喔|哦)$/;
/** 拆開來找時不單獨查的字。程度副詞要查：「太貴」的「太」是「傷」，不說的話會寫成別的 */
const FILLER = /^[了的]$/;
/** 華語句子才有的單字，人名和借音字很少用 */
const PLAIN_WORD = /^[我你您他她它這那哪很太最更]$/u;
/** 拆開來找時，一段最長幾個字 */
const MAX_PIECE = 6;

/** 去掉「很」「真」「了」「一點」之類的字以後的說法，去得少的在前 */
export function simpler(query: string): string[] {
  const text = mandarinKey(query).replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '');
  const tail = text.replace(TAIL, '');
  const heads = [text, tail].flatMap((t) => [t.replace(DEGREE, ''), t.replace(DEGREE_LONG, '')]);
  const isShort = (t: string) => DEGREE_LONG.test(text) && [...t].length < 2;
  const all = [text, tail, ...heads.filter((t) => !isShort(t)), ...heads.filter(isShort)];
  return [...new Set(all)].filter((t) => t !== '' && t !== mandarinKey(query));
}

/**
 * simpler 給的說法裡靠得住的：原來的說法另有結果時，也可以拿來加找。
 * 剩兩個字以上的都算；只剩一個字的，要是去掉「很」「非常」這種不會認錯的程度副詞
 */
export function isPlainer(query: string, alternative: string): boolean {
  if ([...alternative].length > 1) return true;
  const text = mandarinKey(query).replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '');
  return DEGREE_SURE.test(text) && text.replace(DEGREE_SURE, '').startsWith(alternative);
}

/** 拆開來找的單位：一個漢字算一個，連在一起的拼音、英文、數字整串算一個，不拆成字母 */
const units = (query: string) =>
  mandarinKey(query)
    .replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '')
    .match(/[\p{Script=Han}\p{Co}]|[^\p{Script=Han}\p{Co}]+/gu) ?? [];

/** 可以拿去查的每一個片段，長的在前 */
export function pieces(query: string): string[] {
  const chars = units(query);
  if (chars.length < 2) return [];
  const out = new Set<string>();
  for (let n = Math.min(MAX_PIECE, chars.length - 1); n >= 1; n--) {
    for (let i = 0; i + n <= chars.length; i++) out.add(chars.slice(i, i + n).join(''));
  }
  return [...out].filter((piece) => !FILLER.test(piece));
}

/**
 * 用查得到的片段把查詢拆開：段數最少的拆法，查不到的字略過。
 * 全是單字時不算，那可能是人名或借音字（趴趴走）；有「我」「這」「太」這種字、而且每個字都查得到的是華語句子（水太燙）。
 * isWritten 是辭典的華語文字裡就有整串（曬乾），不會是人名或借音字，每個字都查得到就算
 */
export function split(query: string, known: ReadonlySet<string>, isWritten = false): string[] {
  const chars = units(query);
  const { out, skipped } = fewest(chars, known);
  const unknown = skipped - chars.filter((char) => FILLER.test(char)).length;
  const isSentence = chars.length > 2 && unknown === 0 && chars.some((char) => PLAIN_WORD.test(char));
  const isWord = isWritten && unknown === 0;
  const parts = out.filter((part) => known.has(part));
  return isWord || isSentence || parts.some((part) => [...part].length > 1) ? [...new Set(parts)] : [];
}

/** 段數最少的拆法。查不到的字自己一段，skipped 是有幾個這種字 */
function fewest(chars: readonly string[], known: ReadonlySet<string>): { out: string[]; skipped: number } {
  /** 每個起點：略過的字數、段數、這一段多長（0 是略過這個字） */
  const best: { skipped: number; parts: number; length: number }[] = [];
  best[chars.length] = { skipped: 0, parts: 0, length: 0 };
  for (let i = chars.length - 1; i >= 0; i--) {
    const rest = best[i + 1] as { skipped: number; parts: number };
    let choice = { skipped: rest.skipped + 1, parts: rest.parts, length: 0 };
    for (let n = 1; n <= MAX_PIECE && i + n <= chars.length; n++) {
      if (!known.has(chars.slice(i, i + n).join(''))) continue;
      const next = best[i + n] as { skipped: number; parts: number };
      const candidate = { skipped: next.skipped, parts: next.parts + 1, length: n };
      const better = candidate.skipped - choice.skipped || candidate.parts - choice.parts;
      if (better < 0 || (better === 0 && n > choice.length)) choice = candidate;
    }
    best[i] = choice;
  }
  const out: string[] = [];
  for (let i = 0; i < chars.length; ) {
    const length = Math.max(1, (best[i] as { length: number }).length);
    out.push(chars.slice(i, i + length).join(''));
    i += length;
  }
  return { out, skipped: best[0]?.skipped ?? 0 };
}
