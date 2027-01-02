/**
 * 不是臺羅也不是白話字的拼法：照英文或漢語拼音的習慣隨手拼的羅馬字（jiah beng、za bo）、
 * 注音符號（ㄍㄧㄥ），以及夾在漢字裡的英文字母（A賽）。
 * 規格：docs/04-matching.md 第 3 節。讀出來都是近似音，交給比對去找最接近的詞。
 */
import type { QuerySyllable } from './distance.ts';
import { pinyinToTaigi } from './hanzi.ts';
import { parseSyllable } from './tl.ts';

/** 一個音節的各種讀法 */
export type Readings = QuerySyllable[];

/** 照臺羅讀不是唯一的可能：每換一種讀法加的價 */
const GUESS = 0.05;

/** 聲母的各種可能；第一個最可能 */
const ONSETS: Readonly<Record<string, readonly string[]>> = {
  '': [''],
  p: ['ph', 'p'],
  ph: ['ph'],
  b: ['p', 'b'],
  bh: ['b'],
  v: ['b'],
  m: ['m', 'b'],
  f: ['h', 'ph'],
  t: ['t', 'th'],
  th: ['th'],
  d: ['t', 'l'],
  n: ['n', 'l'],
  l: ['l', 'n'],
  r: ['l', 'j'],
  k: ['k', 'kh'],
  kh: ['kh'],
  ck: ['kh'],
  c: ['tsh', 'k'],
  g: ['k', 'g'],
  gh: ['g'],
  ng: ['ng'],
  h: ['h'],
  j: ['ts', 'j', 'k'],
  z: ['ts', 'j'],
  zh: ['ts'],
  dz: ['j', 'ts'],
  ts: ['ts', 'tsh'],
  tz: ['ts'],
  tsh: ['tsh'],
  ch: ['tsh', 'ts'],
  chh: ['tsh'],
  q: ['tsh', 'kh'],
  s: ['s'],
  sh: ['s'],
  x: ['s', 'h'],
  y: [''],
  w: ['', 'g'],
};

/** 英文與漢語拼音的韻母寫法 → 臺羅；沒列的照原樣 */
const RIMES: Readonly<Record<string, readonly string[]>> = {
  ao: ['au'],
  aow: ['au'],
  ow: ['au', 'oo'],
  ou: ['oo', 'au'],
  ay: ['e', 'ai'],
  ei: ['e'],
  ey: ['e'],
  ee: ['i'],
  eh: ['eh', 'e'],
  ah: ['ah', 'a'],
  oh: ['oh', 'o'],
  ar: ['a'],
  or: ['oo', 'o'],
  er: ['o', 'e'],
  aa: ['a'],
  oo: ['oo', 'u'],
  uh: ['uh', 'u'],
  ew: ['iu'],
  iew: ['iu'],
  io: ['io', 'iu'],
  iao: ['iau'],
  iaw: ['iau'],
  ie: ['e', 'ia'],
  ien: ['ian'],
  en: ['ing', 'un', 'ian'],
  eng: ['ing', 'ng'],
  ern: ['un'],
  ung: ['ng', 'ong'],
  uo: ['o'],
  uei: ['ue', 'ui'],
  uey: ['ue'],
  wee: ['ui'],
  ek: ['ik', 'iah'],
  uk: ['ok'],
};

const ONSET = /^(?:tsh|chh|ts|tz|dz|zh|ch|sh|ph|bh|th|kh|ck|gh|ng|[bcdfghjklmnpqrstvwxyz])?/;
const RIME = /^(?:[aeiou]+[rwy]?)(?:nng|nnh|ng|nn|[mnptkh])?$/;
const SYLLABIC = /^(?:m|ng)h?$/;
const MAX_LETTERS = 7;
/** 一個沒有空格的字串最多切成幾個音節 */
const MAX_SYLLABLES = 5;

/** 一個音節的字母 → 各種讀法 */
function readLetters(letters: string): Readings {
  const out = new Map<string, QuerySyllable>();
  const add = (q: Omit<QuerySyllable, 'tone' | 'penalty'>, penalty: number) => {
    const key = [q.initial, q.vowel, q.nasal, q.coda].join();
    const known = out.get(key);
    if (!known || penalty < known.penalty) {
      const { initial, vowel, nasal, coda } = q;
      out.set(key, { initial, vowel, nasal, coda, tone: null, penalty });
    }
  };
  const strict = parseSyllable(letters, { acceptPoj: true });
  if (strict) add(strict, 0);
  for (const q of pinyinToTaigi(letters)) add(q, q.penalty + GUESS);

  const onset = ONSET.exec(letters)?.[0] ?? '';
  let rime = letters.slice(onset.length);
  // y、w 開頭：yin → in、wan → uan
  if (onset === 'y' && !/^[iu]/.test(rime)) rime = `i${rime}`;
  if (onset === 'w' && !rime.startsWith('u')) rime = `u${rime}`;
  if (RIME.test(rime)) {
    const base = /^(.*?)(nng|nnh|ng|nn|[mnptkh])?$/.exec(rime);
    const [, body = '', coda = ''] = base ?? [];
    const rimes = RIMES[rime] ?? (RIMES[body] ? RIMES[body].map((b) => b + coda) : [rime]);
    (ONSETS[onset] ?? []).forEach((initial, i) => {
      rimes.forEach((r, k) => {
        const syllable = parseSyllable(initial + r, { acceptPoj: false });
        if (syllable) add(syllable, GUESS * (1 + i + k));
      });
    });
  }
  return [...out.values()];
}

/** 沒有空格的一串字母 → 各種切法，音節少的在前。讀不出來是空陣列 */
function cut(run: string): Readings[][] {
  if (run === '') return [[]];
  const out: Readings[][] = [];
  const walk = (rest: string, done: Readings[]) => {
    if (rest === '') return void out.push(done);
    if (done.length === MAX_SYLLABLES) return;
    for (let n = Math.min(MAX_LETTERS, rest.length); n >= 1; n--) {
      const piece = rest.slice(0, n);
      const onset = ONSET.exec(piece)?.[0] ?? '';
      if (!RIME.test(piece.slice(onset.length)) && !SYLLABIC.test(piece)) continue;
      const readings = readLetters(piece);
      if (readings.length > 0) walk(rest.slice(n), [...done, readings]);
    }
  };
  walk(run, []);
  return out.sort((a, b) => a.length - b.length);
}

/** 組合數的上限 */
const MAX_WAYS = 24;

/** 隨手拼的羅馬字 → 每一種切法的每個音節；空格與連字號一定是音節的界線 */
export function readLoose(text: string): Readings[][] {
  const runs = text
    .toLowerCase()
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .split(/[^a-z]+/)
    .filter(Boolean);
  let ways: Readings[][] = [[]];
  for (const run of runs) {
    const all = cut(run);
    // 有空格的，一段通常就是一個音節；真的讀不成一個音節才切
    const whole = runs.length > 1 ? all.filter((o) => o.length === 1) : [];
    const options = whole.length > 0 ? whole : all;
    ways = ways.flatMap((way) => options.map((o) => [...way, ...o])).slice(0, MAX_WAYS);
  }
  return ways.filter((way) => way.length > 0);
}

/** 夾在漢字裡的單一字母，照字母的名稱讀；「我E」的 E 是「的」 */
const LETTER_NAMES: Readonly<Record<string, readonly string[]>> = {
  a: ['e', 'a'],
  b: ['bi', 'pi'],
  c: ['si'],
  d: ['ti', 'li'],
  e: ['e', 'i'],
  g: ['tsi', 'ki'],
  i: ['i', 'ai'],
  k: ['khe'],
  o: ['oo', 'o'],
  p: ['phi'],
  q: ['khiu'],
  t: ['thi'],
  u: ['iu', 'u'],
};

const plain = (tl: string, penalty: number): QuerySyllable[] => {
  const s = parseSyllable(tl, { acceptPoj: false });
  if (!s) return [];
  const { initial, vowel, nasal, coda } = s;
  return [{ initial, vowel, nasal, coda, tone: null, penalty }];
};

const BOPOMOFO_INITIAL: Readonly<Record<string, string>> = {
  ㄅ: 'p',
  ㄆ: 'ph',
  ㄇ: 'm',
  ㄈ: 'h',
  ㄉ: 't',
  ㄊ: 'th',
  ㄋ: 'n',
  ㄌ: 'l',
  ㄍ: 'k',
  ㄎ: 'kh',
  ㄏ: 'h',
  ㄐ: 'ts',
  ㄑ: 'tsh',
  ㄒ: 's',
  ㄓ: 'ts',
  ㄔ: 'tsh',
  ㄕ: 's',
  ㄖ: 'j',
  ㄗ: 'ts',
  ㄘ: 'tsh',
  ㄙ: 's',
  ㄪ: 'b',
  ㄫ: 'ng',
  ㄬ: 'n',
  ㆠ: 'b',
  ㆡ: 'j',
  ㆢ: 'j',
  ㆣ: 'g',
};
/** 介音加韻母 → 臺羅；含台語方音符號 */
const BOPOMOFO_RIME: Readonly<Record<string, readonly string[]>> = {
  ㄧ: ['i'],
  ㄨ: ['u'],
  ㄩ: ['u', 'i'],
  ㄚ: ['a'],
  ㄛ: ['o', 'oo'],
  ㄜ: ['o', 'e'],
  ㄝ: ['e'],
  ㄞ: ['ai'],
  ㄟ: ['e'],
  ㄠ: ['au'],
  ㄡ: ['oo'],
  ㄢ: ['an'],
  ㄣ: ['un', 'in'],
  ㄤ: ['ang'],
  ㄥ: ['ing', 'ng'],
  ㄦ: ['e'],
  ㆤ: ['e'],
  ㆥ: ['enn'],
  ㆦ: ['oo'],
  ㆧ: ['onn'],
  ㆨ: ['ir'],
  ㆩ: ['ann'],
  ㆪ: ['inn'],
  ㆫ: ['unn'],
  ㆬ: ['m'],
  ㆭ: ['ng'],
  ㆮ: ['ainn'],
  ㆯ: ['aunn'],
  ㆰ: ['am'],
  ㆱ: ['om'],
  ㆲ: ['ong'],
  ㄧㄝ: ['e', 'ia'],
  ㄧㄛ: ['io'],
  ㄧㄡ: ['iu'],
  ㄧㄣ: ['in'],
  ㄧㄥ: ['ing'],
  ㄧㆬ: ['im'],
  ㄨㄛ: ['o', 'ue'],
  ㄨㄟ: ['ui', 'ue'],
  ㄨㄣ: ['un'],
  ㄨㄥ: ['ong'],
  ㄩㄥ: ['iong'],
};
const BOPOMOFO_STOP: Readonly<Record<string, string>> = { ㆴ: 'p', ㆵ: 't', ㆶ: 'k', ㆷ: 'h', ㆻ: 'k' };
const BOPOMOFO =
  /(?:([ㄅ-ㄙㄪ-ㄬㆠ-ㆣ]?)([ㄧㄨㄩ]?[ㄚ-ㄦㆤ-ㆲ]|[ㄧㄨㄩ])|([ㄓ-ㄙ]))([ㆴ-ㆷㆻ]?)([ˊˇˋ˙˪˫]?)/uy;

const PINYIN_INITIAL: Readonly<Record<string, string>> = {
  ㄅ: 'b',
  ㄆ: 'p',
  ㄇ: 'm',
  ㄈ: 'f',
  ㄉ: 'd',
  ㄊ: 't',
  ㄋ: 'n',
  ㄌ: 'l',
  ㄍ: 'g',
  ㄎ: 'k',
  ㄏ: 'h',
  ㄐ: 'j',
  ㄑ: 'q',
  ㄒ: 'x',
  ㄓ: 'zh',
  ㄔ: 'ch',
  ㄕ: 'sh',
  ㄖ: 'r',
  ㄗ: 'z',
  ㄘ: 'c',
  ㄙ: 's',
};
/** 注音的韻母 → 漢語拼音的韻母；後一個是前面沒有聲母時的寫法 */
const PINYIN_RIME: Readonly<Record<string, readonly [string, string]>> = {
  '': ['i', ''],
  ㄧ: ['i', 'yi'],
  ㄨ: ['u', 'wu'],
  ㄩ: ['v', 'yu'],
  ㄚ: ['a', 'a'],
  ㄛ: ['o', 'o'],
  ㄜ: ['e', 'e'],
  ㄞ: ['ai', 'ai'],
  ㄟ: ['ei', 'ei'],
  ㄠ: ['ao', 'ao'],
  ㄡ: ['ou', 'ou'],
  ㄢ: ['an', 'an'],
  ㄣ: ['en', 'en'],
  ㄤ: ['ang', 'ang'],
  ㄥ: ['eng', 'eng'],
  ㄦ: ['er', 'er'],
  ㄧㄚ: ['ia', 'ya'],
  ㄧㄛ: ['io', 'yo'],
  ㄧㄝ: ['ie', 'ye'],
  ㄧㄠ: ['iao', 'yao'],
  ㄧㄡ: ['iu', 'you'],
  ㄧㄢ: ['ian', 'yan'],
  ㄧㄣ: ['in', 'yin'],
  ㄧㄤ: ['iang', 'yang'],
  ㄧㄥ: ['ing', 'ying'],
  ㄨㄚ: ['ua', 'wa'],
  ㄨㄛ: ['uo', 'wo'],
  ㄨㄞ: ['uai', 'wai'],
  ㄨㄟ: ['ui', 'wei'],
  ㄨㄢ: ['uan', 'wan'],
  ㄨㄣ: ['un', 'wen'],
  ㄨㄤ: ['uang', 'wang'],
  ㄨㄥ: ['ong', 'weng'],
  ㄩㄝ: ['ve', 'yue'],
  ㄩㄢ: ['van', 'yuan'],
  ㄩㄣ: ['vn', 'yun'],
  ㄩㄥ: ['iong', 'yong'],
};
/** 台語方音符號才有的字母與聲調 */
const TAIGI_ONLY = /[ㄪ-ㄬㆠ-ㆻ˪˫]/u;
const MANDARIN_TONE: Readonly<Record<string, number>> = { ˊ: 2, ˇ: 3, ˋ: 4, '˙': 0 };

export const HAS_BOPOMOFO = /\p{Script=Bopomofo}/u;

/**
 * 注音或台語方音符號；有一個音節讀不出來就回 null。
 * 華語有的音節（ㄍㄢ、ㄕˋ）和同音的借音字一樣讀：打「ㄍㄢㄎㄨˇㄖㄣˊ」和打「甘苦人」是同一件事。
 * 華語沒有的（ㄍㄧㄥ）照台語的音讀；用到台語方音符號的（ㆠㄚˋ、ㄍㄚ˪），整串都照台語的音讀。mandarin：漢語拼音與聲調 → 照華語唸的讀法，沒有這個音節是空的
 */
export function readBopomofo(
  text: string,
  mandarin: (pinyin: string, tone: number) => Readings = () => [],
): Readings[] | null {
  // 一個聲調都沒標的，不是每個字都唸第一聲，是沒寫
  const unmarked = /[ˊˇˋ˙]/.test(text) ? 1 : 0;
  const isTaigi = TAIGI_ONLY.test(text);
  const out: Readings[] = [];
  BOPOMOFO.lastIndex = 0;
  while (BOPOMOFO.lastIndex < text.length) {
    const from = BOPOMOFO.lastIndex;
    const found = BOPOMOFO.exec(text);
    if (!found) {
      // 單獨一個聲母：ㄅ、ㄍ 常代表「的」以外的語助詞，讀不出來
      BOPOMOFO.lastIndex = from;
      return null;
    }
    const [, onset = '', rime = '', alone = '', stop = '', mark = ''] = found;
    const initial = onset || alone;
    const [after, bare] = PINYIN_RIME[rime] ?? [];
    const pinyin = initial ? `${PINYIN_INITIAL[initial] ?? '?'}${after ?? '?'}` : (bare ?? '?');
    const heard = isTaigi ? [] : mandarin(pinyin, MANDARIN_TONE[mark] ?? unmarked);
    const medial = /^[ㄧㄨ]/.test(rime) && rime.length > 1 ? (rime.startsWith('ㄧ') ? 'i' : 'u') : '';
    const rimes = alone
      ? ['i', 'u']
      : (BOPOMOFO_RIME[rime] ?? (BOPOMOFO_RIME[rime.slice(1)] ?? []).map((r) => medial + r));
    const spelled = rimes.flatMap((r, i) =>
      plain((BOPOMOFO_INITIAL[initial] ?? '') + r + (BOPOMOFO_STOP[stop] ?? ''), GUESS * i),
    );
    const readings = heard.length > 0 ? heard : spelled;
    if (readings.length === 0) return null;
    out.push(readings);
  }
  return out;
}

/** 夾在漢字裡的一串字母：單一字母照字母名稱讀，其餘當作羅馬字 */
export function readInline(letters: string): Readings[] | null {
  const name = letters.length === 1 ? LETTER_NAMES[letters.toLowerCase()] : undefined;
  if (name) return [name.flatMap((tl, i) => plain(tl, GUESS * i))];
  return readLoose(letters)[0] ?? null;
}
