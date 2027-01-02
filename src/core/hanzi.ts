/**
 * 漢字（諧音字）→ 可能的台語讀法。
 * 規格：docs/04-matching.md 第 3 節；對應表以 reference/match.py 為準。
 */
import type { QuerySyllable } from './distance.ts';
import type { Syllable } from './tl.ts';

const PINYIN_INITIAL = /^(zh|ch|sh|b|p|m|f|d|t|n|l|g|k|h|j|q|x|r|z|c|s)?(.*)$/;

const INITIAL_TO_TL: Readonly<Record<string, string>> = {
  '': '',
  b: 'p',
  p: 'ph',
  m: 'm',
  f: 'h',
  d: 't',
  t: 'th',
  n: 'n',
  l: 'l',
  g: 'k',
  k: 'kh',
  h: 'h',
  j: 'ts',
  q: 'tsh',
  x: 's',
  zh: 'ts',
  ch: 'tsh',
  sh: 's',
  r: 'j',
  z: 'ts',
  c: 'tsh',
  s: 's',
};

type Rime = readonly [vowel: string, coda: string];

/** 華語韻母 → 臺羅的母音與韻尾 */
const FINAL_TO_TL: Readonly<Record<string, Rime>> = {
  a: ['a', ''],
  o: ['o', ''],
  e: ['o', ''],
  ai: ['ai', ''],
  ei: ['e', ''],
  ao: ['au', ''],
  ou: ['oo', ''],
  an: ['a', 'n'],
  en: ['u', 'n'],
  ang: ['a', 'ng'],
  eng: ['i', 'ng'],
  ong: ['o', 'ng'],
  er: ['e', ''],
  i: ['i', ''],
  u: ['u', ''],
  v: ['u', ''],
  ia: ['ia', ''],
  ie: ['e', ''],
  iao: ['iau', ''],
  iu: ['iu', ''],
  ian: ['ia', 'n'],
  in: ['i', 'n'],
  iang: ['ia', 'ng'],
  ing: ['i', 'ng'],
  iong: ['io', 'ng'],
  ua: ['ua', ''],
  uo: ['o', ''],
  uai: ['uai', ''],
  ui: ['ui', ''],
  uan: ['ua', 'n'],
  un: ['u', 'n'],
  uang: ['o', 'ng'],
  ueng: ['o', 'ng'],
  ve: ['ue', ''],
  van: ['ua', 'n'],
  vn: ['u', 'n'],
};

/** 台語沒有 f，多對應 h 加合口音：發 fa ↔ huat、分 fen ↔ hun、風 feng ↔ hong */
const FINAL_AFTER_F: Readonly<Record<string, Rime>> = {
  a: ['ua', ''],
  an: ['ua', 'n'],
  ang: ['o', 'ng'],
  ei: ['ui', ''],
  en: ['u', 'n'],
  eng: ['o', 'ng'],
  o: ['oo', ''],
  ou: ['oo', ''],
  u: ['u', ''],
};

/** y-、w- 開頭的零聲母音節 → 韻母 */
const GLIDE_FINAL: Readonly<Record<string, string>> = {
  yi: 'i',
  ya: 'ia',
  ye: 'ie',
  yao: 'iao',
  you: 'iu',
  yan: 'ian',
  yin: 'in',
  yang: 'iang',
  ying: 'ing',
  yong: 'iong',
  yu: 'v',
  yue: 've',
  yuan: 'van',
  yun: 'vn',
  yo: 'o',
  wu: 'u',
  wa: 'ua',
  wo: 'uo',
  wai: 'uai',
  wei: 'ui',
  wan: 'uan',
  wen: 'un',
  wang: 'uang',
  weng: 'ueng',
};

const FULL_FINAL: Readonly<Record<string, string>> = { iou: 'iu', uei: 'ui', uen: 'un' };
const VELAR_OF: Readonly<Record<string, string>> = { j: 'k', q: 'kh', x: 'h' };
/** 備選讀法的加價 */
export const ALTERNATIVE = 0.05;

/**
 * 一個華語拼音音節（無調，ü 寫成 v）→ 近似的臺羅讀法；備選讀法帶加價。
 * syllabicNg：ㄣ、ㄥ 也讀成 ng（崩 → pn̄g）。
 */
export function pinyinToTaigi(pinyin: string, syllabicNg = true): QuerySyllable[] {
  const glideFinal = GLIDE_FINAL[pinyin];
  const glide = glideFinal ? pinyin.charAt(0) : '';
  const [, consonant = '', rest = ''] = glideFinal ? [] : (PINYIN_INITIAL.exec(pinyin) ?? []);
  let final = glideFinal ?? rest;
  if (VELAR_OF[consonant] && final.startsWith('u')) final = `v${final.slice(1)}`;
  final = FULL_FINAL[final] ?? final;

  const rime = (consonant === 'f' ? FINAL_AFTER_F[final] : undefined) ?? FINAL_TO_TL[final];
  const initial = INITIAL_TO_TL[consonant];
  if (!rime || initial === undefined) return [];
  const [vowel, coda] = rime;
  const make = (i: string, v: string, c: string, penalty: number): QuerySyllable => ({
    initial: i,
    vowel: v,
    nasal: false,
    coda: c,
    tone: null,
    penalty,
  });

  const out = [make(initial, vowel, coda, 0)];
  // 唇音後的 eng 聽起來近 ong：碰 peng ↔ phòng
  if (final === 'eng' && /^[bpm]$/.test(consonant)) out.push(make(initial, 'o', 'ng', ALTERNATIVE));
  // ㄥ、ㄣ 前面沒有別的母音，最像成音節的 ng：崩 beng ↔ pn̄g、悶 men ↔ mn̂g、等 deng ↔ tńg
  if (syllabicNg && (final === 'eng' || final === 'en') && consonant !== 'f')
    out.push(make(initial, 'ng', '', ALTERNATIVE));
  if (glide === 'w') {
    // 我 wo ↔ guá、未 wei ↔ buē、萬 wan ↔ bān
    const inner = vowel.length > 1 && vowel.startsWith('u') ? vowel.slice(1) : vowel;
    out.push(make('g', vowel, coda, ALTERNATIVE));
    out.push(make('b', inner, coda, ALTERNATIVE));
    out.push(make('b', vowel, coda, ALTERNATIVE));
  }
  // 月 yue ↔ gue̍h、銀 yin ↔ gîn
  if (glide === 'y') out.push(make('g', vowel, coda, ALTERNATIVE));
  // 華語顎化音在台語常是舌根音：金 jin ↔ kim、氣 qi ↔ khì
  const velar = VELAR_OF[consonant];
  if (velar) out.push(make(velar, vowel, coda, ALTERNATIVE));
  // 華語 e（ㄜ）也常被拿來記台語的 e
  if (final === 'e' && !glide) out.push(make(initial, 'e', coda, ALTERNATIVE));
  return out;
}

/** build/hanzi-pinyin.json：依序是第一個、第二個讀音；拼音 → 讀這個音的字。第一個讀音的拼音後面有聲調（tang1） */
export type PinyinFile = readonly Readonly<Record<string, string>>[];

export class HanziReader {
  /** 字 → 第一個讀音的拼音加聲調（tang1）；測試用的小表可以沒有聲調 */
  readonly #first = new Map<string, string>();
  /** 字 → 第二個讀音 */
  readonly #second = new Map<string, string>();
  /** 華語有的音節，沒有聲調 */
  readonly #sounds = new Set<string>();
  readonly #taigi: (char: string) => readonly Syllable[];

  /** taigi：這個字在辭典裡作為單字詞目的全部讀音 */
  constructor(file: PinyinFile, taigi: (char: string) => readonly Syllable[]) {
    this.#taigi = taigi;
    for (const group of file) {
      for (const [key, chars] of Object.entries(group)) {
        this.#sounds.add(key.replace(/\d$/, ''));
        for (const char of chars) (this.#first.has(char) ? this.#second : this.#first).set(char, key);
      }
    }
  }

  /** 華語拼音，多音字取前兩個 */
  pinyinOf(char: string): readonly string[] {
    return [this.#first.get(char), this.#second.get(char)].flatMap((key) => key?.replace(/\d$/, '') ?? []);
  }

  /** 第一個華語讀音，帶聲調（tang1） */
  firstOf(char: string): string | undefined {
    return this.#first.get(char);
  }

  /** 注音寫的華語音節（無調的拼音，加聲調；0 是不知道），讀法和同音的字相同。華語沒有這個音節時是空的 */
  readPinyin(pinyin: string, tone: number): QuerySyllable[] {
    const key = /^[jqx]v/.test(pinyin) ? pinyin.replace('v', 'u') : pinyin;
    if (!this.#sounds.has(key)) return [];
    const [first, ...others] = pinyinToTaigi(key);
    return first ? [{ ...first, heard: { char: '', tone } }, ...others] : [];
  }

  /**
   * 一個字的候選讀法，來源有兩個：華語讀音換成的近似臺羅（諧音借字），
   * 與這個字本身的台語讀音（混寫時有些字本來就是正字，如「逗陣」的「陣」）。
   */
  read(char: string, syllabicNg = true): QuerySyllable[] {
    const out = new Map<string, QuerySyllable>();
    const add = (q: QuerySyllable) => {
      out.set([q.initial, q.vowel, q.nasal, q.coda, q.penalty].join(), q);
    };
    this.pinyinOf(char).forEach((pinyin, i) => {
      for (const q of pinyinToTaigi(pinyin, syllabicNg)) add({ ...q, penalty: q.penalty + ALTERNATIVE * i });
    });
    for (const { initial, vowel, nasal, coda } of this.#taigi(char)) {
      add({ initial, vowel, nasal, coda, tone: null, penalty: 0 });
    }
    const readings = [...out.values()];
    const [first] = readings;
    const key = this.firstOf(char);
    // 有華語讀音時，第一個讀法就是照華語唸的
    if (first && key !== undefined) {
      readings[0] = { ...first, heard: { char, tone: Number(/\d$/.exec(key)?.[0] ?? 0) } };
    }
    return readings;
  }
}
