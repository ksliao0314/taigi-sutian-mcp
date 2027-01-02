/**
 * 臺羅（Tâi-lô）與白話字（POJ）的解析、查詢鍵與輸出。
 * 規格：docs/03-romanization.md；行為與 reference/tl.py 一致。
 */

export type Tone = 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9;

export interface Syllable {
  /** 聲母；零聲母為空字串 */
  readonly initial: string;
  /** 母音串；成音節鼻音時是 `m` 或 `ng` */
  readonly vowel: string;
  /** 鼻化（nn） */
  readonly nasal: boolean;
  /** 韻尾：空、m、n、ng、p、t、k、h */
  readonly coda: string;
  readonly tone: Tone;
  /** 位於輕聲符 `--` 之後 */
  readonly neutral: boolean;
}

export interface ParseOptions {
  /** 是否同時接受白話字。匯入辭典資料用 false，處理使用者輸入用 true。 */
  acceptPoj: boolean;
}

/** 白話字 o͘ 的右上點 */
export const DOT_ABOVE_RIGHT = '\u0358';

const TONE_OF_MARK = new Map<string, Tone>([
  ['\u0301', 2], // á
  ['\u0300', 3], // à
  ['\u0302', 5], // â
  ['\u030c', 6], // ǎ
  ['\u0304', 7], // ā
  ['\u030d', 8], // a̍
  ['\u030b', 9], // a̋
]);
const MARK_OF_TONE = new Map<Tone, string>([...TONE_OF_MARK].map(([mark, tone]) => [tone, mark]));

/** 聲母，長的在前；最後是零聲母 */
const INITIALS = [
  'tsh',
  'ts',
  'ph',
  'th',
  'kh',
  'ng',
  'p',
  'b',
  'm',
  't',
  'n',
  'l',
  'k',
  'g',
  'h',
  's',
  'j',
  '',
];

/** 母音串 +（鼻化 nn）+（韻尾）。r 只用於方言韻母 ir、er；oo 是一個母音。 */
const RIME_VOWEL = /^([aeiour]+)(nn)?(ng|m|n|p|t|k|h)?$/;
/** 成音節鼻音，可帶喉塞尾 */
const RIME_SYLLABIC = /^(m|ng)(h)?$/;

const COMBINING = /^\p{M}$/u;

/** 沒有白話字字型時，o͘ 右上的點常打成間隔號或半長音符號；後面接的是韻尾才算，「Mario·Rossi」不是 */
const TYPED_DOT =
  /([oO\u00d2-\u00d4\u00f2-\u00f4\u014c\u014d\u0150\u0151\u01d1\u01d2]\p{M}*)[\u00b7\u02d1](?![a-gijloq-z])/giu;
const SUPERSCRIPT_DIGITS = '⁰¹²³⁴⁵⁶⁷⁸⁹';

/** 看起來一樣、但不是白話字與數字調該用的字元，換成該用的：o· → o͘、ᴺ → ⁿ、m⁷ → m7 */
export function typedRomanization(text: string): string {
  return text
    .replace(TYPED_DOT, `$1${DOT_ABOVE_RIGHT}`)
    .replaceAll('\u1d3a', 'ⁿ')
    .replace(/(?<=[\p{L}\p{M}])[¹²³⁴-⁹]/gu, (digit) => String(SUPERSCRIPT_DIGITS.indexOf(digit)));
}

/** 白話字拼寫 → 臺羅拼寫。作用在已去調、小寫的單一音節上。 */
export function pojToTlLetters(body: string): string {
  let s = body.replaceAll(DOT_ABOVE_RIGHT, 'o').replaceAll('ⁿ', 'nn').replaceAll('ou', 'oo');
  if (s.endsWith('hnn')) s = `${s.slice(0, -3)}nnh`;
  return s
    .replace(/^chh/, 'tsh')
    .replace(/^ch/, 'ts')
    .replaceAll('oa', 'ua')
    .replaceAll('oe', 'ue')
    .replace(/eng$/, 'ing')
    .replace(/ek$/, 'ik');
}

/** 解析單一音節。調符或數字調皆可；不是合法音節時回 null。 */
export function parseSyllable(raw: string, { acceptPoj }: ParseOptions, neutral = false): Syllable | null {
  let s = raw.trim().toLowerCase().normalize('NFD');
  let tone: Tone | null = null;
  const digit = /[1-9]$/.exec(s);
  if (digit) {
    tone = Number(digit[0]) as Tone;
    s = s.slice(0, -1);
  }
  let body = '';
  for (const ch of s) {
    const marked = TONE_OF_MARK.get(ch);
    if (marked !== undefined) tone ??= marked;
    else if (ch !== DOT_ABOVE_RIGHT && COMBINING.test(ch)) return null;
    else body += ch;
  }
  if (!/^(?:[a-zⁿ]|\u0358)+$/.test(body)) return null;
  if (acceptPoj) body = pojToTlLetters(body);

  for (const initial of INITIALS) {
    if (!body.startsWith(initial)) continue;
    const rime = body.slice(initial.length);
    const syllabic = RIME_SYLLABIC.exec(rime);
    const plain = syllabic ? null : RIME_VOWEL.exec(rime);
    const vowel = syllabic?.[1] ?? plain?.[1];
    if (vowel === undefined) continue;
    const coda = syllabic ? (syllabic[2] ?? '') : (plain?.[3] ?? '');
    const nasal = plain?.[2] !== undefined;
    const stopped = /^[ptkh]$/.test(coda);
    // 第 4 調只有入聲才有：「A4 紙」的 A4 不是拼音，轉寫時不能把 4 去掉
    if (tone === 4 && !stopped) return null;
    return { initial, vowel, nasal, coda, tone: tone ?? (stopped ? 4 : 1), neutral };
  }
  return null;
}

const PUNCTUATION = /[,.;:!?，。．；：！？、「」『』"'“”‘’()（）─―—–…]+/g;

/** 解析一個詞或片語。任何一個音節不合法就整個回 null。 */
export function parseWord(text: string, options: ParseOptions): Syllable[] | null {
  const cleaned = text.normalize('NFC').replace(PUNCTUATION, ' ').trim();
  const syllables: Syllable[] = [];
  let neutral = false;
  for (const token of cleaned.split(/(--|-|\s+)/)) {
    if (token === '' || token === '-') continue;
    if (token === '--') neutral = true;
    else if (/^\s+$/.test(token)) neutral = false;
    else {
      const syllable = parseSyllable(token, options, neutral);
      if (!syllable) return null;
      syllables.push(syllable);
    }
  }
  return syllables.length > 0 ? syllables : null;
}

/** 一個音節最長的寫法：chhiaunnh 加上數字調 */
const LONGEST_SYLLABLE = 10;
/** 連著寫的拼音最多試幾種切法。整本辭典連著寫來查，正確的切法 99% 排在前六種 */
const MAX_CUTS = 8;
/** 連著寫的拼音最多切成幾個音節 */
const MAX_CUT_SYLLABLES = 12;

/** 一段連著寫的拼音 → 各種切法，音節少的在前 */
function cutRun(run: string, options: ParseOptions): Syllable[][] {
  const letters = run.normalize('NFC').match(/.\p{M}*/gu) ?? [];
  const piecesAt = letters.map((_, from) => {
    const pieces: { end: number; syllable: Syllable }[] = [];
    let tones = 0;
    for (let end = from + 1; end <= Math.min(letters.length, from + LONGEST_SYLLABLE); end++) {
      // 一個音節只有一個聲調：「tńgkhì」不會是一個音節
      if (hasToneInfo(letters[end - 1] ?? '') && ++tones > 1) break;
      const syllable = parseSyllable(letters.slice(from, end).join(''), options);
      if (syllable) pieces.unshift({ end, syllable });
    }
    return pieces;
  });
  // 從這個位置到結尾剛好可以是幾個音節。只走走得完的路，亂打的一長串字母才不會拖住程式
  const counts: Set<number>[] = [...letters.map(() => new Set<number>()), new Set([0])];
  for (let from = letters.length - 1; from >= 0; from--) {
    for (const { end } of piecesAt[from] ?? []) {
      for (const n of counts[end] ?? []) if (n < MAX_CUT_SYLLABLES) counts[from]?.add(n + 1);
    }
  }
  const ways: Syllable[][] = [];
  const walk = (from: number, left: number, done: Syllable[]) => {
    if (left === 0) return void ways.push(done);
    for (const { end, syllable } of piecesAt[from] ?? []) {
      if (ways.length >= MAX_CUTS) return;
      if (counts[end]?.has(left - 1)) walk(end, left - 1, [...done, syllable]);
    }
  };
  for (const n of [...(counts[0] ?? [])].sort((a, b) => a - b)) walk(0, n, []);
  return ways;
}

/** 音節之間沒有隔開的拼音（tngkhi、tńgkhì、m7thang1）→ 各種切法，音節少的在前。有一段切不出來就是空的 */
export function parseRunTogether(text: string, options: ParseOptions): Syllable[][] {
  const runs = text
    .normalize('NFC')
    .replace(PUNCTUATION, ' ')
    .split(/[-\s]+/)
    .filter(Boolean);
  let ways: Syllable[][] = runs.length > 0 ? [[]] : [];
  for (const run of runs) {
    const whole = parseSyllable(run, options);
    const cuts = whole ? [[whole]] : cutRun(run, options);
    ways = ways.flatMap((way) => cuts.map((cut) => [...way, ...cut]));
    ways = ways.sort((a, b) => a.length - b.length).slice(0, MAX_CUTS);
  }
  return ways;
}

/** 輸入裡有沒有寫出聲調（調符或數字）。 */
export function hasToneInfo(text: string): boolean {
  if (/[1-9]/.test(text)) return true;
  for (const ch of text.normalize('NFD')) if (TONE_OF_MARK.has(ch)) return true;
  return false;
}

export function isSyllabicNasal(s: Syllable): boolean {
  return s.vowel === 'm' || s.vowel === 'ng';
}

export function toneless(s: Pick<Syllable, 'initial' | 'vowel' | 'nasal' | 'coda'>): string {
  return `${s.initial}${s.vowel}${s.nasal ? 'nn' : ''}${s.coda}`;
}

/** 完整數字調，第 1、4 調也寫出。 */
export function numbered(s: Syllable): string {
  return toneless(s) + s.tone;
}

export function keyTonal(syllables: readonly Syllable[]): string {
  return syllables.map(numbered).join('-');
}

export function keyToneless(syllables: readonly Syllable[]): string {
  return syllables.map(toneless).join('-');
}

/** 在 base 的第 index 個字元後面加上調符，合成為 NFC。沒有調符的聲調原樣回傳。 */
export function placeToneMark(base: string, tone: Tone, index: () => number): string {
  const mark = MARK_OF_TONE.get(tone);
  if (!mark) return base.normalize('NFC');
  const at = index() + 1;
  return (base.slice(0, at) + mark + base.slice(at)).normalize('NFC');
}

/** 臺羅調符在母音串裡的位置（docs/03 第 7 節）。 */
function tlMarkIndex(s: Syllable): number {
  const v = s.vowel;
  if (isSyllabicNasal(s)) return 0;
  if (v.includes('a')) return v.indexOf('a');
  if (v.includes('oo')) return v.indexOf('oo');
  if (v.includes('e') && !v.includes('r')) return v.indexOf('e');
  if (v.includes('o')) return v.indexOf('o');
  if (v.endsWith('iu') || v.endsWith('ui')) return v.length - 1;
  return Math.max(0, v.search(/[iue]/));
}

/** 調符形式的臺羅音節。 */
export function toTl(s: Syllable): string {
  return placeToneMark(toneless(s), s.tone, () => s.initial.length + tlMarkIndex(s));
}
