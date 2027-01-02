/**
 * 連讀變調：把本調的拼音換成實際唸出來的聲調。規格與出處：docs/03-romanization.md 第 9 節。
 * 哪裡停頓由呼叫端用標點和「/」標，或由 stops.ts 照詞性判斷，這裡只照停頓算
 */
import type { AnnotatedWord } from './annotate.ts';
import { isAllCaps, matchCase, SYLLABLE, WORD } from './convert.ts';
import type { Joint } from './stops.ts';
import { halfWidth } from './text.ts';
import { parseSyllable, type Syllable, type Tone, toTl, typedRomanization } from './tl.ts';

/** 一個詞，或詞和詞中間的文字。han 是這個詞的漢字，知道時才有 */
export type Piece = { word: string; han?: string } | { gap: string };

/** 後面還有音節時：教育部的變調規則；入聲 -h 變調後不再有喉塞尾（鐵馬 thih-bé → thí-bé） */
function regular({ tone, coda }: Syllable): Tone {
  const open = coda === 'h';
  const rule: Partial<Record<Tone, Tone>> = {
    1: 7,
    2: 1,
    3: 2,
    4: open ? 2 : 8,
    5: 7,
    7: 3,
    8: open ? 3 : 4,
  };
  return rule[tone] ?? tone;
}

/** 後面是「仔」時（孫仔、桌仔） */
function beforeDiminutive({ tone, coda }: Syllable): Tone {
  const open = coda === 'h';
  const rule: Partial<Record<Tone, Tone>> = {
    1: 7,
    2: 1,
    3: 1,
    4: open ? 1 : 8,
    5: 7,
    7: 7,
    8: open ? 7 : 4,
  };
  return rule[tone] ?? tone;
}

/** 變調兩次、唸成第 1 聲的詞：欲、閣不論在不在詞裡面，甲、咧、去要自己是一個詞 */
const TWICE = new Map([
  ['beh4', '欲'],
  ['bueh4', '欲'],
  ['koh4', '閣'],
]);
const TWICE_ALONE = new Map([
  ['kah4', '甲'],
  ['teh4', '咧'],
  ['khi3', '去'],
]);
/** 第 5 聲唸成第 3 聲的詞，教育部的錄音說明舉的兩個 */
const LOW = new Set(['jî-tshiánn', 'phông-kong']);
/** 主語加謂語的詞，兩個字都唸本調。只列論文舉的；同一類的「喙焦、面熟」照一般的規則，不能類推 */
const EACH_BASE = new Set(['地動', '天光', '頭痛', '喉滇', '心悶']);
/** 三連音的第一個音節唸第 9 聲的本調；第 2、3、4 聲照一般的規則 */
const RISING: ReadonlySet<Tone> = new Set([1, 5, 7, 8]);

const same = (a: Syllable, b: Syllable | undefined) => b !== undefined && toTl(a) === toTl(b);
const isDiminutive = (s: Syllable | undefined) => s !== undefined && toTl(s) === 'á';

function changed(word: readonly Syllable[], at: number, han: string | undefined): Syllable {
  const s = word[at] as Syllable;
  const key = `${s.initial}${s.vowel}${s.coda}${s.tone}`;
  const twice = TWICE.get(key) ?? (word.length === 1 ? TWICE_ALONE.get(key) : undefined);
  let tone = regular(s);
  if (isDiminutive(word[at + 1])) tone = beforeDiminutive(s);
  else if (at === 0 && word.length === 3 && same(s, word[1]) && same(s, word[2]) && RISING.has(s.tone))
    tone = 9;
  else if (twice && !s.nasal && (han === undefined || han.includes(twice))) tone = 1;
  else if (at === 0 && LOW.has(word.map(toTl).join('-'))) tone = 3;
  return { ...s, tone, coda: s.coda === 'h' ? '' : s.coda };
}

export interface Spoken {
  /** 實際的唸法，臺羅；標點與無法解析的字串原樣保留 */
  text: string;
  /** 有沒有第 5 聲變調：偏泉的腔調不同 */
  fifth: boolean;
  /** 中間沒有停頓、連在一起的詞，最多幾個 */
  longest: number;
}

/** 把拼音切成詞和中間的文字 */
export function piecesOf(text: string): Piece[] {
  const pieces: Piece[] = [];
  let from = 0;
  for (const { 0: word, index } of text.matchAll(WORD)) {
    if (index > from) pieces.push({ gap: text.slice(from, index) });
    pieces.push({ word });
    from = index + word.length;
  }
  if (from < text.length) pieces.push({ gap: text.slice(from) });
  return pieces;
}

/**
 * 一行漢字標好音以後切成詞和中間的文字。標點與「/」照原文留著，詞和詞之間空一格；
 * 「仔」和重複三次的字接在前一個詞後面；查不到的漢字原樣放著，不算停頓。
 * joints 是每個詞後面停不停，標成「/」與「--」；沒有給就只照原文的標記
 */
export function piecesOfHan(
  line: string,
  words: readonly (AnnotatedWord | string)[],
  joints?: readonly Joint[],
): Piece[] {
  const pieces: Piece[] = [];
  /** 相鄰的文字併成一段：空白後面可能緊接著輕聲符（去 --矣） */
  const fill = (gap: string) => {
    const last = pieces.at(-1);
    if (last && 'gap' in last) last.gap += gap;
    else if (gap) pieces.push({ gap });
  };
  const written = words.map((word) => (typeof word === 'string' ? word : word.han));
  let from = 0;
  words.forEach((word, i) => {
    const han = written[i] as string;
    const at = line.indexOf(han, from);
    const between = line.slice(from, at).trim();
    const adjacent = at === from;
    from = at + han.length;
    const last = pieces.at(-1);
    const tl = typeof word === 'string' ? '' : word.reading.tl;
    if (han === '仔' && adjacent && last && 'word' in last) {
      last.word += '-á';
      return;
    }
    // 同一個字連著寫是一個詞：厚厚厚、金金金
    if (tl && adjacent && last && 'word' in last && new Set([...(last.han ?? ''), ...han]).size === 1) {
      last.word += `-${tl}`;
      last.han += han;
      return;
    }
    if (/^[/／]$/.test(between) || (!between && i > 0 && joints?.[i - 1] === 'stop' && joints[i] !== 'soft'))
      fill(' / ');
    else if (isNeutral(between)) fill(` ${between}`);
    else if (pieces.length > 0 || between) fill(`${between} `);
    if (joints?.[i] === 'soft' && !tl.startsWith('--')) fill('--');
    if (typeof word === 'string') fill(word);
    else {
      piecesOf(tl).forEach((piece, k) => {
        const last = pieces.at(-1);
        // 原文已經標了輕聲符（去--矣），讀音裡的就不必再加
        if ('word' in piece) pieces.push({ ...piece, han });
        else if (k > 0 || !(last && 'gap' in last && isNeutral(last.gap))) fill(piece.gap);
      });
    }
  });
  fill(line.slice(from).trim());
  return pieces;
}

const isStop = (gap: string) => /[\n\p{P}\p{S}]/u.test(gap.replaceAll('-', ''));
const isNeutral = (gap: string) => /--\s*$/.test(gap);

export function speak(pieces: readonly Piece[]): Spoken {
  let fifth = false;
  let longest = 0;
  let run = 0;
  const out = pieces.map((piece, i) => {
    if ('gap' in piece) {
      if (isStop(piece.gap)) run = 0;
      return piece.gap;
    }
    run += 1;
    longest = Math.max(longest, run);
    const before = pieces[i - 1];
    const gap = pieces[i + 1];
    const next = gap && 'gap' in gap ? gap.gap : '';
    const isLast = pieces.slice(i + 1).every((p) => 'gap' in p);
    const stops = isLast || isStop(next) || isNeutral(next);

    const raw = halfWidth(piece.word).match(SYLLABLE) ?? [];
    const joints = halfWidth(piece.word).split(SYLLABLE);
    const syllables = raw.map((s) => parseSyllable(typedRomanization(s), { acceptPoj: true }));
    if (syllables.some((s) => s === null)) return piece.word;
    const word = syllables as Syllable[];
    // 輕聲符後面的都是輕聲，唸法不變；前面那個音節唸本調
    const soft = joints.findIndex((joint, k) => k > 0 && joint === '--');
    const neutralFrom =
      before && 'gap' in before && isNeutral(before.gap) ? 0 : soft < 0 ? word.length : soft;
    const spoken = word.map((s, k) => {
      const keeps = k >= neutralFrom - 1 && (neutralFrom < word.length || k >= neutralFrom || stops);
      if (keeps || (piece.han !== undefined && EACH_BASE.has(piece.han))) return raw[k] as string;
      fifth ||= s.tone === 5;
      return matchCase(raw[k] as string, toTl(changed(word, k, piece.han)), isAllCaps(halfWidth(piece.word)));
    });
    return spoken.map((s, k) => (joints[k] ?? '') + s).join('');
  });
  return { text: out.join(''), fifth, longest };
}
