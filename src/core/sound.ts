/**
 * 以音找字：判斷輸入、查俗寫對照表、整詞比對、切分。
 * 規格：docs/04-matching.md、docs/05-tools.md 第 3 節。
 */
import type { QuerySyllable } from './distance.ts';
import type { ExtEntry, ExtendedLexicon } from './extended.ts';
import type { Lexicon, Variant } from './lexicon.ts';
import type { Hit } from './match.ts';
import { hasHan, searchText } from './text.ts';
import { hasToneInfo, parseWord, toneless, toTl } from './tl.ts';

/** 意思與提示相符時，排序分數減去的量 */
const HINT_BONUS = 0.25;
/** 整詞比對的最佳距離大於這個數字才嘗試切分 */
const SEGMENT_ABOVE = 0.25;
const SEGMENT_MIN_SYLLABLES = 3;
export const MAX_SYLLABLES = 12;
/** 距離在這以內算有把握 */
const CLOSE = 0.15;
/** 擴充詞庫最多列幾個；有意思提示時可以放寬距離 */
const MAX_EXTENDED = 2;
const EXTENDED_HINTED_DISTANCE = 0.25;

export interface ReadableInput {
  type: 'hanzi' | 'romanization';
  /** 每個音節一組可能的讀法；有音節讀不出來時是 null */
  syllables: QuerySyllable[][] | null;
  count: number;
  toned: boolean;
  /** 去掉標點與空白的輸入 */
  text: string;
  /** 把輸入理解成什麼音 */
  interpretedAs: string;
}
/** mixed：漢字與其他文字混在一起；unreadable：不是漢字也不是台語拼音 */
export type SoundInput = ReadableInput | { type: 'mixed' } | { type: 'unreadable' };

/** 去掉標點與空白 */
export function bareText(query: string): string {
  return query.normalize('NFC').replace(/[\p{P}\p{S}\p{Z}\s]+/gu, '');
}

export function readSoundInput(lexicon: Lexicon, query: string): SoundInput {
  const text = bareText(query);
  if (hasHan(text)) {
    // \p{Co} 是官方檔用到的造字區
    if (!/^[\p{Script=Han}\p{Co}]+$/u.test(text)) return { type: 'mixed' };
    const options = [...text].map((char) => lexicon.hanzi.read(char));
    return {
      type: 'hanzi',
      syllables: options.every((o) => o.length > 0) ? options : null,
      count: options.length,
      toned: false,
      text,
      interpretedAs: options.map(([first]) => (first ? toneless(first) : '？')).join('-'),
    };
  }
  const syllables = parseWord(query, { acceptPoj: true });
  if (!syllables) return { type: 'unreadable' };
  const toned = hasToneInfo(query);
  return {
    type: 'romanization',
    syllables: syllables.map((s) => [{ ...s, tone: toned ? s.tone : null, penalty: 0 }]),
    count: syllables.length,
    toned,
    text,
    interpretedAs: syllables.map(toned ? toTl : toneless).join('-'),
  };
}

export type Confidence = 'high' | 'medium' | 'low';

export interface SoundCandidate {
  owner: number;
  via: 'table' | 'sound';
  /** 命中的是第幾個讀法 */
  reading: number;
  distance: number;
  confidence: Confidence;
}

export interface SoundResult {
  /** 整串剛好是俗寫對照表的一列 */
  variant: Variant | null;
  candidates: SoundCandidate[];
  /** 切成多個詞的結果；沒有做切分時是 null */
  segments: { syllables: number; candidates: SoundCandidate[] }[] | null;
  /** 是否還有更多候選沒有列出 */
  more: boolean;
}

export interface SoundOptions {
  limit: number;
  hint: string;
  segment: boolean;
}

export interface ExtendedCandidate extends Omit<SoundCandidate, 'owner'> {
  entry: ExtEntry;
}

/**
 * 擴充詞庫（非教育部用字）的候選。教育部詞表已經有把握時不列，免得把別的寫法混進來。
 * 有提示時，只列意思相符的；沒有提示時，只列聲音幾乎相同的。
 */
export function extendedMatch(
  { lexicon, extended }: { lexicon: Lexicon; extended: ExtendedLexicon | null },
  input: ReadableInput,
  hint: string,
  official: SoundResult,
): ExtendedCandidate[] {
  if (!extended || !input.syllables || official.variant) return [];
  const terms = hintTerms(hint);
  const sure = official.candidates.some(
    ({ owner, distance }) =>
      distance <= CLOSE && (terms.length === 0 || terms.some((t) => lexicon.means(owner, t))),
  );
  if (sure) return [];
  const means = (owner: number) => terms.some((t) => extended.means(owner, t));
  const { matcher } = extended;
  return matcher
    .match(matcher.prepare(input.syllables, input.type === 'hanzi'), {
      limit: MAX_EXTENDED,
      maxDistance: terms.length > 0 ? EXTENDED_HINTED_DISTANCE : CLOSE,
      allowLengthDifference: false,
      bonus: (owner) => (means(owner) ? HINT_BONUS : 0),
    })
    .filter(({ owner }) => terms.length === 0 || means(owner))
    .map(({ owner, reading, distance }) => ({
      entry: extended.entry(owner),
      via: 'sound',
      reading,
      distance,
      // 不是教育部用字，再像也不給「高」
      confidence: distance <= CLOSE ? 'medium' : 'low',
    }));
}

/** 擴充詞庫的詞在教育部辭典裡可能的寫法：帶調讀音完全相同，或聲音相近而且華語意思相同。回傳詞條位置 */
export function officialMatches(lexicon: Lexicon, { readings, mandarin }: ExtEntry): number[] {
  const meanings = mandarin.map(searchText);
  const owners = readings.flatMap(({ tl }) => {
    const input = readSoundInput(lexicon, tl);
    if (!('syllables' in input) || input.count > MAX_SYLLABLES) return [];
    const options = { limit: 5, hint: mandarin.join('、'), segment: false };
    return soundMatch(lexicon, input, options).candidates.filter(
      ({ owner, distance, confidence }) =>
        confidence === 'high' ||
        (distance <= EXTENDED_HINTED_DISTANCE && meanings.some((m) => lexicon.means(owner, m))),
    );
  });
  return [...new Set(owners.map((c) => c.owner))];
}

/** 提示可以寫好幾個意思，任何一個相符就算 */
function hintTerms(hint: string): string[] {
  return searchText(hint)
    .split(/[\p{P}\p{S}\p{Z}\s]+/u)
    .filter(Boolean);
}

export function soundMatch(
  lexicon: Lexicon,
  input: ReadableInput,
  { limit, hint, segment }: SoundOptions,
): SoundResult {
  const variant = (input.type === 'hanzi' && lexicon.variants.get(input.text)) || null;
  const fromTable = (variant?.targets ?? []).map((target): SoundCandidate => {
    const owner = lexicon.indexOf(target.entryId) ?? -1;
    return {
      owner,
      via: 'table',
      reading: lexicon.readingOf(owner, target.tl),
      distance: 0,
      confidence: 'high',
    };
  });
  if (!input.syllables) return { variant, candidates: fromTable, segments: null, more: false };

  const { matcher } = lexicon;
  const terms = hintTerms(hint);
  const means = (owner: number) => (terms.some((t) => lexicon.means(owner, t)) ? HINT_BONUS : 0);
  // 提示說的是整串的意思，切開後每一段只是其中一部分，所以反過來也算：「真歹勢」的提示含有「歹勢」的意思
  const meansPart = (owner: number) =>
    terms.some((t) => lexicon.isPartOf(owner, t)) ? HINT_BONUS : means(owner);

  const candidate = ({ owner, reading, distance }: Hit): SoundCandidate => ({
    owner,
    via: 'sound',
    reading,
    distance,
    confidence: input.toned && distance === 0 ? 'high' : distance <= CLOSE ? 'medium' : 'low',
  });
  const query = matcher.prepare(input.syllables, input.type === 'hanzi');
  const hits = matcher.match(query, {
    limit: limit + 1 + fromTable.length,
    ...(terms.length > 0 && { bonus: means }),
  });
  const sounds = hits.map(candidate);

  // 對照表的正字由多個詞組成時，每個成分就是一段
  if (fromTable.length > 1) {
    const segments = fromTable.map((c) => ({
      syllables: lexicon.syllableCount(c.owner, c.reading),
      candidates: [c],
    }));
    return { variant, candidates: sounds.slice(0, limit), segments, more: sounds.length > limit };
  }

  const all = [...fromTable, ...sounds.filter((s) => s.owner !== fromTable[0]?.owner)];
  const best = Math.min(...all.map((c) => c.distance));
  const cut =
    segment && input.count >= SEGMENT_MIN_SYLLABLES && best > SEGMENT_ABOVE
      ? matcher.segment(query, { limit, ...(terms.length > 0 && { bonus: meansPart }) })
      : null;
  return {
    variant,
    candidates: all.slice(0, limit),
    segments:
      cut && cut.length > 1
        ? cut.map((s) => ({ syllables: s.syllables, candidates: s.hits.map(candidate) }))
        : null,
    more: all.length > limit,
  };
}
