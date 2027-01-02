/**
 * 拼音轉寫：臺羅 ↔ 白話字 ↔ 數字調。
 * 規格：docs/03-romanization.md 第 5–8 節；行為與 reference/convert.py 一致。
 */
import { halfWidth } from './text.ts';
import {
  DOT_ABOVE_RIGHT,
  isSyllabicNasal,
  numbered,
  parseSyllable,
  placeToneMark,
  type Syllable,
  toneless,
  toTl,
  typedRomanization,
} from './tl.ts';

export type Notation = 'tl' | 'poj' | 'tl-numeric';

/** 白話字標調位置。body 是韻母主體，含韻尾，不含 ⁿ。 */
function pojMarkIndex(body: string): number {
  const letters = [...body].flatMap((ch, i) => (ch === DOT_ABOVE_RIGHT ? [] : [{ i, ch }]));
  const vowels = letters.filter(({ ch }) => 'aeiou'.includes(ch));
  const [first, second] = vowels;
  if (!first) return letters.find(({ ch }) => ch === 'm' || ch === 'n')?.i ?? 0;
  if (!second) return first.i;
  const chars = vowels.map(({ ch }) => ch).join('');
  if (chars === 'iu' || chars === 'ui') return vowels[chars.indexOf('u')]?.i ?? first.i;
  if (letters.length >= 3) {
    // ai、au 加韻尾仍標主要母音；其餘標第二個母音
    return vowels.length === 2 && 'iu'.includes(second.ch) && !'iu'.includes(first.ch) ? first.i : second.i;
  }
  if (chars === 'oa' || chars === 'oe') return first.i;
  return (vowels.find(({ ch }) => !'iu'.includes(ch)) ?? first).i;
}

/** 調符形式的白話字音節。 */
export function toPoj(s: Syllable): string {
  const initial = s.initial.replace('ts', 'ch');
  let vowel = s.vowel;
  if (!isSyllabicNasal(s)) {
    vowel = vowel.replace('ua', 'oa').replace('ue', 'oe');
    if (vowel === 'oo') vowel = `o${DOT_ABOVE_RIGHT}`;
    if (vowel === 'i' && (s.coda === 'ng' || s.coda === 'k')) vowel = 'e';
  }
  const body = s.nasal ? vowel : vowel + s.coda;
  const suffix = s.nasal ? `ⁿ${s.coda}` : '';
  return placeToneMark(initial + body + suffix, s.tone, () => initial.length + pojMarkIndex(body));
}

/** 數字調。預設第 1、4 調不寫數字。 */
export function toNumeric(s: Syllable, explicitTone14 = false): string {
  return !explicitTone14 && (s.tone === 1 || s.tone === 4) ? toneless(s) : numbered(s);
}

/**
 * 一個音節：一串拉丁字母（含調符、ⁿ），後面可接一個數字調；數字後面還有數字的（如年份）不算聲調。
 * · 與上標數字是常見的打法（ó·、m⁷），全形的字母與數字（Ｇｕａ２）是中文輸入法打的；× 與 ÷ 不是字母
 */
const LETTER =
  '[A-Za-zＡ-Ｚａ-ｚ\\u00c0-\\u00d6\\u00d8-\\u00f6\\u00f8-\\u024f\\u1e00-\\u1eff\\u0300-\\u036fⁿᴺ]';
const DOT =
  '(?<=[Oo\\u00d2-\\u00d4\\u00f2-\\u00f4\\u014c\\u014d\\u0300-\\u036f])[\\u00b7\\u02d1](?![a-gijloq-zA-GIJLOQ-Z])';
export const SYLLABLE = new RegExp(`(?:${LETTER}|${DOT})+(?:[1-9１-９](?![0-9０-９])|[¹²³⁴-⁹])?`, 'g');
/** 用連字號連起來的音節是一個詞 */
export const WORD = new RegExp(`${SYLLABLE.source}(?:[-－]{1,2}${SYLLABLE.source})*`, 'g');

/** 整個詞都是大寫：TÂI-UÂN、JI̍P-ĪNN。只有一個字母的看不出來，當成句首的大寫 */
export function isAllCaps(word: string): boolean {
  const letters = word.normalize('NFD').match(/[A-Za-z]/g) ?? [];
  return letters.length >= 2 && word === word.toUpperCase();
}

export function matchCase(raw: string, out: string, allCaps: boolean): string {
  if (allCaps) return out.toUpperCase().normalize('NFC');
  const head = raw.charAt(0);
  if (head !== head.toLowerCase()) return (out.charAt(0).toUpperCase() + out.slice(1)).normalize('NFC');
  return out;
}

export interface ConvertResult {
  text: string;
  /** 無法解析、原樣保留的拉丁字串（去重複，依出現順序） */
  unparsed: string[];
}

/** 逐音節轉換；漢字、標點、連字號、空白與無法解析的字串一律原樣保留。 */
export function convert(
  text: string,
  to: Notation,
  options: { explicitTone14?: boolean } = {},
): ConvertResult {
  const unparsed = new Set<string>();
  const out = text.replace(WORD, (word) => {
    const allCaps = isAllCaps(halfWidth(word));
    let kept = false;
    const converted = word.replace(SYLLABLE, (raw) => {
      const typed = halfWidth(raw);
      // 單獨一個音節後面的 ¹²³ 多半是平方、立方或註腳，不是聲調
      const s =
        raw === word && /[¹²³]$/.test(raw)
          ? null
          : parseSyllable(typedRomanization(typed), { acceptPoj: true });
      if (!s) {
        kept = true;
        unparsed.add(raw);
        return raw;
      }
      const spelled =
        to === 'tl' ? toTl(s) : to === 'poj' ? toPoj(s) : toNumeric(s, options.explicitTone14 ?? false);
      return matchCase(typed, spelled, allCaps);
    });
    return kept ? converted : converted.replaceAll('－', '-');
  });
  return { text: out, unparsed: [...unparsed] };
}
