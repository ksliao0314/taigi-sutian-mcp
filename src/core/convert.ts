/**
 * 拼音轉寫：臺羅 ↔ 白話字 ↔ 數字調。
 * 規格：docs/03-romanization.md 第 5–8 節；行為與 reference/convert.py 一致。
 */
import {
  DOT_ABOVE_RIGHT,
  isSyllabicNasal,
  numbered,
  parseSyllable,
  placeToneMark,
  type Syllable,
  toneless,
  toTl,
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

/** 一串拉丁字母（含調符），後面可接一個數字調；數字後面還有數字的（如年份）不算聲調。 */
const TOKEN = /(?:[A-Za-z\u00c0-\u024f\u1e00-\u1effⁿ]|[\u0300-\u036f])+(?:[1-9](?![0-9]))?/g;

function matchCase(raw: string, out: string): string {
  const letters = raw.normalize('NFD').match(/[A-Za-z]/g) ?? [];
  if (letters.length >= 2 && raw === raw.toUpperCase()) return out.toUpperCase().normalize('NFC');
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
  const out = text.replace(TOKEN, (raw) => {
    const s = parseSyllable(raw, { acceptPoj: true });
    if (!s) {
      unparsed.add(raw);
      return raw;
    }
    const converted =
      to === 'tl' ? toTl(s) : to === 'poj' ? toPoj(s) : toNumeric(s, options.explicitTone14 ?? false);
    return matchCase(raw, converted);
  });
  return { text: out, unparsed: [...unparsed] };
}
