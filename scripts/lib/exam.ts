/**
 * 把一批正確的台語句子（漢字與臺羅）當考卷：整段檢查回報幾處、漢字標音和句子的臺羅差多少。
 * 只算數字，句子由呼叫端給（scripts/corpus-exam.ts）。規格：docs/08-testing.md 第 7 節。
 */
import { createHash } from 'node:crypto';
import { annotateHan } from '../../src/core/annotate.ts';
import { checkText, type Mode } from '../../src/core/check.ts';
import type { Lexicon } from '../../src/core/lexicon.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { keyTonal, parseWord } from '../../src/core/tl.ts';

export interface Sentence {
  han: string;
  tl: string;
}

export interface Reported {
  high: number;
  medium: number;
  low: number;
  /** 有回報的句子數 */
  sentences: number;
}

export interface Annotated {
  /** 漢字與臺羅的音節數對得齊的句子數 */
  sentences: number;
  /** 其中每個音節都相同的句子數 */
  same: number;
  syllables: number;
  right: number;
}

/**
 * 依句子內容分成四份，0 那一份是固定的考題。
 * 以後如果拿語料來統計，只能用另外三份，這一份才一直是沒看過的。
 */
export const quarter = (han: string) => (createHash('sha1').update(`x${han}`).digest()[0] ?? 0) & 3;

const syllables = (tl: string) =>
  tl
    .split(/[\s\p{P}]+/u)
    .filter(Boolean)
    .map((t) => keyTonal(parseWord(t, { acceptPoj: false }) ?? []));

/** 正確的句子被回報了幾處 */
export function reported(lexicon: Lexicon, sentences: readonly Sentence[], mode: Mode): Reported {
  const counts: Reported = { high: 0, medium: 0, low: 0, sentences: 0 };
  for (const { han } of sentences) {
    const { findings } = checkText(lexicon, parseText(han, 'plain'), {
      mode,
      minConfidence: 'low',
      customTerms: [],
    });
    for (const f of findings) counts[f.confidence] += f.count;
    if (findings.length > 0) counts.sentences++;
  }
  return counts;
}

/** 漢字標音和句子的臺羅比。漢字欄夾羅馬字的句子、音節數對不齊的句子不算 */
export function annotated(lexicon: Lexicon, sentences: readonly Sentence[]): Annotated {
  const total: Annotated = { sentences: 0, same: 0, syllables: 0, right: 0 };
  for (const { han, tl } of sentences) {
    if (/[A-Za-z]/.test(han)) continue;
    const expected = syllables(tl);
    const words = annotateHan(lexicon, han).lines.flat();
    const actual = words.flatMap((w) =>
      typeof w === 'string' ? [...w].map(() => '?') : syllables(w.reading.tl),
    );
    if (actual.length !== expected.length) continue;
    const right = expected.filter((syllable, i) => syllable === actual[i]).length;
    total.sentences++;
    total.syllables += expected.length;
    total.right += right;
    if (right === expected.length) total.same++;
  }
  return total;
}
