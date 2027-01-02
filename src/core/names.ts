/**
 * 人名與專有名詞怎麼唸。姓照辭典附錄的姓氏（陳 Tân、黃 N̂g，多半是白讀），名字通常唸文讀；
 * 廟名也多半唸文讀。地名、術語兩種都有，所以這裡只提供文讀的唸法，不取代標音的結果。
 * 依據與量測：docs/09-decisions.md P104。
 */
import type { AnnotatedWord } from './annotate.ts';
import type { Lexicon } from './lexicon.ts';
import type { Register } from './reading.ts';

/** 附錄的姓氏依筆畫分類（全部,十一畫）；諺語是「全部,首字十一畫」 */
const SURNAME = /^全部,(?!首字).+畫$/u;
/** 辭典的廟名都是這幾個字結尾 */
const TEMPLE = /[宮廟寺殿府堂巖]$/u;
const MAX_CHARS = 8;
/** 有這些字的是句子，不是名稱 */
const SENTENCE = /[我你伊咱阮恁𪜶的矣咧欲毋無佮予共攏嘛遮遐這啥乜]/u;

type Spoken = { tl: string; register: Register };

export interface ProperName {
  /** person 是姓加名字；name 是其他的專有名詞 */
  kind: 'person' | 'name';
  parts: { han: string; tl: string; register: Register; isSurname: boolean }[];
}

function surnameReading(lexicon: Lexicon, han: string): string | undefined {
  for (const owner of lexicon.byHan(han)) {
    const { categories, readings } = lexicon.entry(owner);
    if (SURNAME.test(categories)) return readings[0]?.tl;
  }
  return undefined;
}

/**
 * 一個字的文讀，不只一個時都列（斷 tuàn／tuān）；沒有標文讀的，用沒有標白讀的那一個。
 * 姓氏等附錄、借來表意的替代字（一【替】tsi̍t、才【替】tsiah）不是這個字本來的音，不用。
 * usual 是標音選的讀音；它本來就是文讀、或沒有文白之分時照用
 */
function literary(lexicon: Lexicon, han: string, usual: Spoken): Spoken {
  const readings = lexicon.byHan(han).flatMap((owner) => {
    const { type, isSubstitute, readings } = lexicon.entry(owner);
    return type === '附錄' || isSubstitute ? [] : readings.filter(({ kind }) => kind === 'main');
  });
  const pick = (register: Register) => [
    ...new Set(readings.flatMap((r) => (r.register === register ? r.tl : []))),
  ];
  const marked = pick('文');
  const spoken = (tls: readonly string[]) => tls.some((tl) => tl.toLowerCase() === usual.tl.toLowerCase());
  if (marked.length > 0) {
    return spoken(marked) ? { ...usual, register: '文' } : { tl: marked.join('／'), register: '文' };
  }
  const [plain] = pick('');
  return plain === undefined || spoken(pick('')) ? usual : { tl: plain, register: '' };
}

/** words 是標好音的整個名稱。唸法和標音的結果相同、或不像名稱時是 null */
export function properName(lexicon: Lexicon, words: readonly (AnnotatedWord | string)[]): ProperName | null {
  const known = words.filter((word) => typeof word !== 'string');
  const han = known.map((word) => word.han).join('');
  const chars = [...han];
  if (known.length !== words.length || known.length < 2 || chars.length > MAX_CHARS) return null;
  if (!/^\p{Script=Han}+$/u.test(han)) return null;
  const usual = known
    .map(({ reading }) => reading.tl.toLowerCase())
    .join(' ')
    .replaceAll('-', ' ');
  const differs = (parts: ProperName['parts']) =>
    parts
      .map(({ tl }) => tl.toLowerCase())
      .join(' ')
      .replaceAll('-', ' ') === usual
      ? null
      : parts;
  // 每個字在標音裡的讀音；好幾個字的詞沒有標文白
  const each = known.flatMap(({ han: word, reading }) => {
    const syllables = [...word].length === 1 ? [reading.tl] : reading.tl.split(/[\s-]+/);
    return [...word].map((char, i): Spoken & { han: string } => ({
      han: char,
      tl: syllables[i] ?? '',
      register: syllables.length === 1 ? reading.register : '',
    }));
  });

  for (const length of TEMPLE.test(han) ? [] : [2, 1]) {
    const surname = chars.slice(0, length).join('');
    const tl = surnameReading(lexicon, surname);
    const given = each.slice(length);
    if (!tl || given.length < 1 || given.length > 2 || each.some((char) => char.tl === '')) continue;
    const parts = differs([
      { han: surname, tl, register: '', isSurname: true },
      ...given.map((char) => ({ han: char.han, isSurname: false, ...literary(lexicon, char.han, char) })),
    ]);
    return parts && { kind: 'person', parts };
  }
  if (SENTENCE.test(han)) return null;
  const parts = differs(
    known.map(({ han: word, reading: { tl, register } }) => ({
      han: word,
      isSurname: false,
      ...([...word].length === 1 ? literary(lexicon, word, { tl, register }) : { tl, register }),
    })),
  );
  return parts && { kind: 'name', parts };
}
