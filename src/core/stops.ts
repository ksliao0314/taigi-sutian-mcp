/**
 * 整句話哪裡停頓（唸本調）、哪些字是輕聲：照辭典標的詞性判斷，給連讀變調用。
 * 規則與出處：docs/03-romanization.md 第 9 節。字面分不出來的會判錯，結果要請呼叫端照句意檢查
 */

import type { AnnotatedWord } from './annotate.ts';
import { searchKey } from './text.ts';

/** n 名詞、t 時間詞、l 方位詞、r 人稱代名詞、v 動詞、a 形容詞、d 副詞、p 介詞、c 連詞、q 數詞、m 量詞、x 語尾助詞、o 其他 */
export type Part = 'n' | 't' | 'l' | 'r' | 'v' | 'a' | 'd' | 'p' | 'c' | 'q' | 'm' | 'x' | 'o';

interface Word {
  han: string;
  /** 每個義項的詞性，照辭典的順序；查不到的詞是空的 */
  parts: readonly Part[];
}

/** 詞怎麼接下去：stop 停頓、唸本調；link 連著下一個詞唸、變調；soft 整個詞是輕聲，前一個詞唸本調 */
export type Joint = 'stop' | 'link' | 'soft';

const PRONOUN = new Set([...'我你伊咱阮恁𪜶']);
/** 辭典的第一個詞性和在句子裡的用法不同的虛詞 */
const USED_AS = new Map<string, Part>(
  Object.entries({
    c: '佮 抑 抑是 毋過 但是 因為 所以 若 雖然 而且 猶毋過',
    d: '先 早 閣 咧 才 就 嘛 也 攏 煞 猶 猶閣 隨 毋 袂 欲 敢 通 會 當 會當 會曉 愛 無愛 共 予 佇',
    l: '遮 遐 按呢 安呢 以後 以前 了後 進前 頭前 後壁 頂面 下面 內面 外口 附近',
  }).flatMap(([part, words]) => words.split(' ').map((word): [string, Part] => [word, part as Part])),
);
/** 前面的動作說完了、後面另起一段的副詞 */
const RESUME = new Set(['才', '就', '閣', '嘛', '也', '煞']);
/** 前面那一段一定自成一組的：食飽#以後#、三年#以後# */
const AFTERWARDS = new Set(['以後', '以前', '了後', '進前']);
/** 後面還有數字時唸本調的位數：二千#一百三十五 */
const PLACES = new Set(['千', '萬', '億', '兆']);
/** 後面接量詞的詞 */
const COUNTING = new Set(['這', '彼', '幾', '逐', '每', '半', '全', '頭']);
/** 跟在動詞後面表示方向、完成的詞，在句尾唸輕聲 */
const COMPLEMENT =
  /^(?:來|去|起來|起去|落來|落去|出來|出去|入來|入去|過來|過去|轉來|轉去|倒來|倒去|倒轉來|倒轉去|著|過|咧)$/;
const PARTICLE = /^(?:矣|啦|咧|喔|啊|呢|嘛|囉|呀|哩|諾|嘿|乎|的)$/;

interface Unit {
  /** 第幾個詞到第幾個詞（不含） */
  from: number;
  to: number;
  han: string;
  part: Part;
  /** 有沒有副詞的用法：真、緊、足 */
  adverbial: boolean;
}

const written = (words: readonly Word[]) => words.map(({ han }) => han).join('');

/** 從 from 開始重複的一段：疊字（澀澀澀）、兩個詞的疊用（一本一本）。沒有重複回 0 */
function repeated(words: readonly Word[], from: number): number {
  for (const length of [1, 2]) {
    const first = written(words.slice(from, from + length));
    let times = 1;
    while (
      words.length >= from + (times + 1) * length &&
      written(words.slice(from + times * length, from + (times + 1) * length)) === first
    )
      times += 1;
    if (times > 1) return times * length;
  }
  return 0;
}

/** 合起來才是一個詞的：疊字、連著的數字、辭典沒有當詞目的專有名詞 */
function unitsOf(words: readonly Word[], isName: (han: string) => boolean): Unit[] {
  const units: Unit[] = [];
  for (let from = 0; from < words.length; ) {
    const word = words[from] as Word;
    const before = units.at(-1);
    // 「仔」接在前一個詞後面：孫仔
    if (word.han === '仔' && before) {
      before.to = from + 1;
      before.han += '仔';
      before.part = 'n';
      from += 1;
      continue;
    }
    let to = from + Math.max(1, repeated(words, from));
    let part = partOf(words[to - 1] as Word);
    if (to === from + 1) {
      for (let end = Math.min(words.length, from + 4); end > to; end--) {
        if (!isName(written(words.slice(from, end)))) continue;
        to = end;
        part = 'n';
      }
      while (
        part === 'q' &&
        !PLACES.has(words[to - 1]?.han ?? '') &&
        words[to] &&
        partOf(words[to] as Word) === 'q'
      )
        to += 1;
    }
    const counted = before && (before.part === 'q' || COUNTING.has(before.han));
    if (counted && to === from + 1 && word.parts.includes('m')) part = 'm';
    units.push({ from, to, han: written(words.slice(from, to)), part, adverbial: word.parts.includes('d') });
    from = to;
  }
  return units;
}

function partOf({ han, parts }: Word): Part {
  if (PRONOUN.has(han)) return 'r';
  return USED_AS.get(han) ?? parts[0] ?? (COMPLEMENT.test(han) ? 'v' : 'n');
}

/** words 是標點之間的一段；question：是不是問句 */
function jointsOf(words: readonly Word[], question: boolean, isName: (han: string) => boolean): Joint[] {
  const units = unitsOf(words, isName);
  const joints = words.map((): Joint => 'link');
  const set = (unit: Unit | undefined, joint: Joint) => {
    if (unit) joints[unit.to - 1] = joint;
  };
  let end = units.length - 1;
  // 句尾的輕聲：語尾助詞、問句的「無」、動詞後面的趨向補語、當受詞的代名詞
  while (end > 0) {
    const { han, part } = units[end] as Unit;
    const before = units[end - 1]?.part;
    const isSoft =
      PARTICLE.test(han) ||
      (question && (han === '無' || han === '未')) ||
      ((before === 'v' || before === 'a') && COMPLEMENT.test(han)) ||
      (before === 'v' && part === 'r');
    if (!isSoft) break;
    set(units[end], 'soft');
    end -= 1;
  }
  set(units[end], 'stop');
  for (let i = 0; i < end; i++) {
    if (stops(units[i - 1], units[i] as Unit, units[i + 1] as Unit)) set(units[i], 'stop');
  }
  return joints;
}

function stops(before: Unit | undefined, { han, part, adverbial }: Unit, next: Unit): boolean {
  if (part === 'r' || han === '的') return false;
  if (next.han === '的' || next.part === 'c') return true;
  if (AFTERWARDS.has(next.han)) return !'dp'.includes(part);
  if (next.part === 'm' && COUNTING.has(han)) return false;
  // 有人、無人：這個「人」是代名詞
  if (han === '人' && (before?.han === '有' || before?.han === '無')) return false;
  switch (part) {
    case 't':
    case 'l':
      return !(next.part === 'l' && [...next.han].length === 1);
    case 'n':
      return next.part === 'l' ? [...next.han].length > 1 : next.part !== 'n';
    case 'v':
      return RESUME.has(next.han);
    case 'a':
      return next.part === 'a' ? !adverbial : 'drpc'.includes(next.part);
    case 'q':
      return next.part === 'q';
    case 'm':
      return 'qvdrp'.includes(next.part);
    default:
      return false;
  }
}

export interface Grammar {
  partsOf(entryId: number): readonly Part[];
  isName(key: string): boolean;
}

/** 一行標好音的漢字，每個詞後面停不停、是不是輕聲。標點隔開的各段分開判斷 */
export function pauses(line: string, words: readonly (AnnotatedWord | string)[], grammar: Grammar): Joint[] {
  // 教育部的文字寫「臺灣」，一般人多半寫「台灣」
  const isName = (han: string) => grammar.isName(searchKey(han.replaceAll('台', '臺')));
  const joints: Joint[] = [];
  let group: Word[] = [];
  let from = 0;
  words.forEach((word, i) => {
    const [han, parts] =
      typeof word === 'string' ? [word, []] : [word.han, grammar.partsOf(word.reading.entryId)];
    from = line.indexOf(han, from) + han.length;
    group.push({ han, parts });
    const next = words[i + 1];
    const to =
      next === undefined ? line.length : line.indexOf(typeof next === 'string' ? next : next.han, from);
    const between = line.slice(from, to);
    if (next !== undefined && !/[\p{P}\p{S}]/u.test(between)) return;
    joints.push(...jointsOf(group, /[?？]/.test(between), isName));
    group = [];
  });
  return joints;
}
