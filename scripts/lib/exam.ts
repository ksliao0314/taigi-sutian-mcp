/**
 * 把一批正確的台語句子（漢字與臺羅）當考卷：整段檢查回報幾處、漢字標音和句子的臺羅差多少。
 * 只算數字，句子由呼叫端給（scripts/corpus-exam.ts）。規格：docs/08-testing.md 第 7 節。
 */
import { createHash } from 'node:crypto';
import { annotateHan, splitWords } from '../../src/core/annotate.ts';
import { checkText, type Mode } from '../../src/core/check.ts';
import type { Lexicon } from '../../src/core/lexicon.ts';
import { MAX_SYLLABLES, readSoundInput, soundMatch } from '../../src/core/sound.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { searchText } from '../../src/core/text.ts';
import { keyTonal, parseWord, toneless } from '../../src/core/tl.ts';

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

/** 只有拼音的時候，以音找字換成漢字對了多少 */
export interface Romanized {
  /** 幾句（或幾個片段） */
  sentences: number;
  /** 每一段的第一個候選接起來，整句都對 */
  whole: number;
  /** 每一段的前五個候選裡都有對的 */
  listed: number;
  chars: number;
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

/** 對得齊的一句：每個字配一個音節 */
interface Aligned {
  chars: string[];
  tls: string[];
}

function aligned({ han, tl }: Sentence): Aligned | null {
  const chars = [...searchText(han).replace(/[\p{P}\p{S}\s]/gu, '')];
  const tls = tl.split(/[\s\p{P}]+/u).filter(Boolean);
  const readable = chars.every((char) => /[\p{Script=Han}\p{Co}]/u.test(char));
  return readable && chars.length === tls.length ? { chars, tls } : null;
}

/** 整句：3 個音節到以音找字的上限 */
export const wholeSentences = (sentences: readonly Sentence[]): Aligned[] =>
  sentences
    .map(aligned)
    .filter((s) => s !== null)
    .filter(({ chars }) => chars.length >= 3 && chars.length <= MAX_SYLLABLES);

/** 句子裡相鄰的兩、三個詞。合起來是詞目的不算 */
export function adjacentWords(lexicon: Lexicon, sentences: readonly Sentence[]): Aligned[] {
  return sentences.flatMap((sentence, i) => {
    const found = aligned(sentence);
    if (!found) return [];
    const words = splitWords(found.chars, lexicon.scan.headword, () => true);
    const size = 2 + (i % 2);
    const first = (i * 7) % Math.max(1, words.length - size + 1);
    const some = words.slice(first, first + size);
    const [from, to] = [some[0]?.from ?? 0, some.at(-1)?.to ?? 0];
    const chars = found.chars.slice(from, to);
    if (some.length < size || some.some(({ key }) => key === null)) return [];
    return lexicon.byHan(chars.join('')).length > 0 ? [] : [{ chars, tls: found.tls.slice(from, to) }];
  });
}

/** 只給拼音（toned 為 false 時連聲調也拿掉），看以音找字切出來的字對不對 */
export function romanized(lexicon: Lexicon, sentences: readonly Aligned[], toned: boolean): Romanized {
  const total: Romanized = { sentences: 0, whole: 0, listed: 0, chars: 0, right: 0 };
  const written = (owner: number) => lexicon.written(owner);
  for (const { chars, tls } of sentences) {
    const query = toned
      ? tls
      : tls.map((tl) => (parseWord(tl, { acceptPoj: false }) ?? []).map(toneless).join('-'));
    const input = readSoundInput(lexicon, query.join(' '));
    if (!('syllables' in input) || !input.syllables) continue;
    const { segments, candidates } = soundMatch(lexicon, input, { limit: 5, hint: '', segment: true });
    const parts = segments ?? [{ syllables: chars.length, candidates }];
    let at = 0;
    let listed = true;
    let right = 0;
    for (const part of parts) {
      const want = chars.slice(at, at + part.syllables);
      const [first, ...others] = part.candidates.map(({ owner }) => written(owner));
      right += want.filter((char, i) => char === [...(first ?? '')][i]).length;
      listed &&= [first, ...others].includes(want.join(''));
      at += part.syllables;
    }
    total.sentences++;
    total.chars += chars.length;
    total.right += right;
    if (right === chars.length) total.whole++;
    if (listed) total.listed++;
  }
  return total;
}
