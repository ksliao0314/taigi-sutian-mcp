/**
 * 漢羅：漢字和羅馬字混著寫的台語（我 beh 去 tshī-tiûnn、m̄通）。漢字是要的字本身，不是借音。
 * 規格：docs/04-matching.md 第 1 節
 */
import type { QuerySyllable } from './distance.ts';
import type { Lexicon } from './lexicon.ts';
import { hasHan, searchKey } from './text.ts';
import { hasToneInfo, parseRunTogether, parseWord, type Syllable } from './tl.ts';

const RUN = /[\p{Script=Han}\p{Co}]+|[\p{Script=Latin}\p{M}\p{Nd}'’-]+/gu;

export interface HanLo {
  syllables: QuerySyllable[][];
  /** 每個音節打出來的漢字，寫羅馬字的是空的：候選的那個位置要是這個字 */
  han: string[];
  /** 羅馬字有標調 */
  toned: boolean;
  /** 一定是漢羅：有標調，或有兩段以上的羅馬字。不然（母tang）漢字也可能是借音 */
  sure: boolean;
}

const option = (syllable: Syllable, toned: boolean): QuerySyllable => ({
  ...syllable,
  tone: toned ? syllable.tone : null,
  penalty: 0,
});

/** 唸字母名稱的（A賽、K書、OK啦）、數字，不是羅馬字 */
const LETTERS = /^(?:[A-Za-z]|[A-Z]{2,}|ok|\p{Nd}+)$/u;

/** 不是漢羅，或有一段讀不出來時是 null */
export function readHanLo(lexicon: Lexicon, query: string): HanLo | null {
  const text = query.normalize('NFC');
  const runs = text.match(RUN) ?? [];
  const latin = runs.filter((run) => !hasHan(run));
  if (latin.length === 0 || latin.length === runs.length) return null;
  if (text.replace(RUN, '').replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '') !== '') return null;
  // 旁邊有別的羅馬字時，單獨的字母就是音節（I 共花 kan 排做 tsi̍t 列）
  if (latin.every((run) => LETTERS.test(run))) return null;
  const toned = latin.some(hasToneInfo);
  const known = lexicon.soundsOf(
    new Set(
      runs
        .filter((run) => hasHan(run))
        .map(searchKey)
        .join(''),
    ),
  );
  const syllables: QuerySyllable[][] = [];
  const han: string[] = [];
  for (const run of runs) {
    if (hasHan(run)) {
      for (const char of searchKey(run)) {
        const sounds = known.get(char);
        if (!sounds) return null;
        syllables.push(sounds.map((syllable) => option(syllable, toned)));
        han.push(char);
      }
      continue;
    }
    const read = parseWord(run, { acceptPoj: true }) ?? parseRunTogether(run, { acceptPoj: true })[0];
    if (!read) return null;
    // 有一段標調的，沒有調符的就是第一、四聲（我 beh 去 tshī-tiûnn）
    syllables.push(...read.map((syllable) => [option(syllable, toned)]));
    han.push(...read.map(() => ''));
  }
  return { syllables, han, toned, sure: toned || latin.length > 1 };
}
