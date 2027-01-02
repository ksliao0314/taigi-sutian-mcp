/**
 * 以音找字：判斷輸入、查俗寫對照表、整詞比對、切分。
 * 規格：docs/04-matching.md、docs/05-tools.md 第 3 節。
 */
import type { QuerySyllable } from './distance.ts';
import type { ExtEntry, ExtendedLexicon } from './extended.ts';
import { readHanLo } from './hanlo.ts';
import type { Lexicon, Variant } from './lexicon.ts';
import { HAS_BOPOMOFO, readBopomofo, readInline, readLoose } from './loose.ts';
import { type Hit, MAX_CHUNK, type Wording } from './match.ts';
import { type Edges, edgesOf, joined } from './singles.ts';
import { hasHan, mandarinText } from './text.ts';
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
  /** 裡面有常用來借音的單字（卡、呷、麥） */
  borrowed: boolean;
  /** 去掉標點與空白的輸入 */
  text: string;
  /** 把輸入理解成什麼音 */
  interpretedAs: string;
  /** 漢羅混寫時，每個音節打出來的漢字；寫羅馬字的是空字串。其他輸入沒有 */
  han?: readonly string[];
}
/** unreadable：不是漢字、注音，也拼不出台語的音 */
export type SoundInput = ReadableInput | { type: 'unreadable' };

/** 去掉標點與空白 */
export function bareText(query: string): string {
  return query.normalize('NFC').replace(/[\p{P}\p{S}\p{Z}\p{Cf}\s]+/gu, '');
}

/** 漢字（\p{Co} 是官方檔用到的造字區）、注音（含聲調符號）、字母各自成段 */
const PIECE = /[\p{Script=Han}\p{Co}]|[\p{Script=Bopomofo}ˊˇˋ˙˪˫]+|[A-Za-z]+/gu;

export function readSoundInput(lexicon: Lexicon, query: string): SoundInput {
  const text = bareText(query);
  if (hasHan(text) || HAS_BOPOMOFO.test(text)) {
    return readMixedScript(lexicon, query, text) ?? readMixed(lexicon, query, text);
  }
  const syllables = parseWord(query, { acceptPoj: true });
  if (syllables && hasToneInfo(query)) {
    return {
      type: 'romanization',
      borrowed: false,
      syllables: syllables.map((s) => [{ ...s, penalty: 0 }]),
      count: syllables.length,
      toned: true,
      text,
      interpretedAs: syllables.map(toTl).join('-'),
    };
  }
  // 沒有標調的，可能是臺羅，也可能是照英文或漢語拼音隨手拼的。兩種都試，取找得到最接近的詞的那一種
  const strict = syllables?.map((s) => [{ ...s, tone: null, penalty: 0 }]);
  const ways = [
    ...(strict ? [strict] : []),
    ...(/^[\p{Script=Latin}\p{M}\p{P}\p{Z}\s]+$/u.test(query) ? readLoose(query) : []),
  ];
  const best = closest(
    lexicon,
    ways.filter((way) => way.length <= MAX_SYLLABLES),
  );
  const chosen = best ?? ways[0];
  if (!chosen) return { type: 'unreadable' };
  return {
    type: 'romanization',
    borrowed: false,
    syllables: chosen,
    count: chosen.length,
    toned: false,
    text,
    interpretedAs: chosen.map(([first]) => (first ? toneless(first) : '？')).join('-'),
  };
}

/**
 * 漢羅（m̄通、我 beh 去）。不一定是的（母tang），整串照漢羅讀、每一段都找得到聲音和漢字都相同的詞才算。
 * 不是就回 null
 */
function readMixedScript(lexicon: Lexicon, query: string, text: string): ReadableInput | null {
  const mixed = readHanLo(lexicon, query);
  if (!mixed) return null;
  const { syllables, toned, han, sure } = mixed;
  const input: ReadableInput = {
    type: 'romanization',
    borrowed: false,
    syllables,
    count: syllables.length,
    toned,
    text,
    interpretedAs: syllables.map(([first]) => (first ? toneless(first) : '？')).join('-'),
    han,
  };
  return sure || (input.count <= MAX_SYLLABLES && mixedParts(lexicon, input)) ? input : null;
}

/** 漢羅的每一段是哪個詞：整串是一個詞就是那一個，不然依序拆開。有一段聲音對不上、或缺了打出來的漢字，就是 null */
export function mixedParts(lexicon: Lexicon, input: ReadableInput): SoundCandidate[] | null {
  const { han = [] } = input;
  const { candidates, segments } = soundMatch(lexicon, input, { limit: 1, hint: '', segment: true });
  const covers = (parts: readonly (SoundCandidate | undefined)[]) => {
    const written = [...parts.map((part) => (part ? lexicon.written(part.owner) : '')).join('')];
    return (
      parts.every((part) => part?.distance === 0) && han.every((char, i) => !char || written[i] === char)
    );
  };
  const cut = (segments ?? []).map((segment) => segment.candidates[0]);
  const ways = [candidates.slice(0, 1), cut].filter((way) => way.length > 0 && covers(way));
  return (ways[0] as SoundCandidate[] | undefined) ?? null;
}

/** 漢字，可以夾注音或字母（A賽、ㄍㄧㄥ著） */
function readMixed(lexicon: Lexicon, query: string, text: string): SoundInput {
  const pieces = query.normalize('NFC').match(PIECE) ?? [];
  if (pieces.join('') !== query.normalize('NFC').replace(/(?![ˊˇˋ˙˪˫])[\p{P}\p{S}\p{Z}\s]+/gu, '')) {
    return { type: 'unreadable' };
  }
  const options: QuerySyllable[][] = [];
  let borrowed = false;
  for (const piece of pieces) {
    if (/[A-Za-z]/.test(piece) || /[\p{Script=Bopomofo}ˊˇˋ˙˪˫]/u.test(piece)) {
      const read = /[A-Za-z]/.test(piece)
        ? readInline(piece)
        : readBopomofo(piece, (pinyin, tone) => lexicon.hanzi.readPinyin(pinyin, tone));
      if (!read) return { type: 'unreadable' };
      options.push(...read);
    } else {
      const usual = lexicon.usualReadings(piece);
      borrowed ||= usual.length > 0;
      options.push([...lexicon.hanzi.read(piece), ...usual]);
    }
  }
  return {
    type: 'hanzi',
    borrowed,
    syllables: options.every((o) => o.length > 0) ? options : null,
    count: options.length,
    toned: false,
    text,
    interpretedAs: options.map(([first]) => (first ? toneless(first) : '？')).join('-'),
  };
}

/** 幾種讀法之中，找得到最接近的詞的那一種；一樣近時取排在前面的 */
function closest(lexicon: Lexicon, ways: readonly QuerySyllable[][][]): QuerySyllable[][] | undefined {
  const { matcher } = lexicon;
  let best: { way: QuerySyllable[][]; distance: number } | undefined;
  for (const way of ways) {
    const [hit] = matcher.match(matcher.prepare(way, false), { limit: 1 });
    // 比整串的差距，不比平均：不然切得越碎越佔便宜，「zui」會讀成 zu-i（注意），不是 zui（水）
    const distance = (hit?.distance ?? 1) * way.length;
    if (!best || distance < best.distance) best = { way, distance };
  }
  return best?.way;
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
  /** 詞表以外的依據說是這幾個詞條（擴充詞庫把「剉冰」對到「礤冰」）：當成意思相符 */
  linked?: readonly number[];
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
  if (sure) {
    // 字面就和詞庫收的一樣（睏飽），不是借音：教育部詞表有聲音更像的詞也照列
    const [owner] =
      input.type === 'hanzi' && lexicon.byHan(input.text).length === 0 ? extended.byHan(input.text) : [];
    if (owner === undefined) return [];
    return [{ entry: extended.entry(owner), via: 'sound', reading: 0, distance: 0, confidence: 'medium' }];
  }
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
      // 不在辭典的詞表裡（擴充詞庫不是教育部用字，學科術語不是辭典詞目），再像也不給「高」
      confidence: distance <= CLOSE ? 'medium' : 'low',
    }));
}

/** 擴充詞庫的詞在教育部辭典裡可能的寫法：帶調讀音完全相同，或聲音相近而且華語意思相同。回傳詞條位置 */
export function officialMatches(lexicon: Lexicon, { readings, mandarin }: ExtEntry): number[] {
  const meanings = mandarin.map(mandarinText);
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
  return mandarinText(hint)
    .split(/[\p{P}\p{S}\p{Z}\s]+/u)
    .filter(Boolean);
}

/**
 * 辭典自己就寫明這個寫法是哪個詞：教育部收錄的異用字（土虱 → 塗虱），或對應華語就是這幾個字（腰酸背痛 → 腰痠背疼）。
 * 聲音也像的，才會因此排到前面。本身就是詞目的（金價）不算。
 */
function named(lexicon: Lexicon, text: string): readonly number[] {
  if (lexicon.byHan(text).length > 0) return [];
  return [...lexicon.byHanVariant(text), ...lexicon.byMandarin(text)];
}

/** 切分時看詞在例句裡多常用、相鄰的兩個詞接不接在一起。同一個詞會和很多個詞搭配，頭尾只查一次 */
function wordingOf(lexicon: Lexicon): Wording {
  const { singles } = lexicon;
  const known = new Map<number, Edges>();
  const edges = (owner: number) => {
    let found = known.get(owner);
    if (!found) {
      found = edgesOf(lexicon.written(owner), singles, (char) => lexicon.borrowed.share(char));
      known.set(owner, found);
    }
    return found;
  };
  return {
    rarity: (owner) => -singles.word(lexicon.frequency(owner)),
    joined: (left, right) => joined(edges(left), edges(right)),
  };
}

export function soundMatch(
  lexicon: Lexicon,
  input: ReadableInput,
  { limit, hint, segment, linked: others = [] }: SoundOptions,
): SoundResult {
  const variant = (input.type === 'hanzi' && lexicon.variantOf(input.text)) || null;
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
  const linked = input.type === 'hanzi' && !variant ? [...others, ...named(lexicon, input.text)] : others;
  // 漢羅：打出來的漢字佔這一段幾成。除以長度，切成幾段加起來都一樣，不會偏向長的詞
  const { han: typed = [] } = input;
  const sameHan = (owner: number, from: number) => {
    const written = typed.length > 0 ? [...lexicon.written(owner)] : [];
    return written.filter((char, i) => char === typed[from + i]).length / (written.length || 1);
  };
  // 整串當一個詞比時，也會比到長短差一的詞，字的位置對不起來，不加分
  const sameWhole = (owner: number) =>
    [...lexicon.written(owner)].length === typed.length ? sameHan(owner, 0) : 0;
  const means = (owner: number) =>
    linked.includes(owner) || terms.some((t) => lexicon.means(owner, t)) ? HINT_BONUS : 0;
  // 提示說的是整串的意思，切開後每一段只是其中一部分，所以反過來也算：「真歹勢」的提示含有「歹勢」的意思
  const meansPart = (owner: number, from: number) =>
    (terms.some((t) => lexicon.isPartOf(owner, t)) ? HINT_BONUS : means(owner)) + sameHan(owner, from);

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
    ...((terms.length > 0 || linked.length > 0 || typed.length > 0) && {
      bonus: (owner: number) => means(owner) + sameWhole(owner),
    }),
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
  // 有提示、卻沒有一個夠近的候選是那個意思：多半是兩個詞連在一起（「卡緊」是「較＋緊」）
  const missed =
    !variant && terms.length > 0 && !all.some((c) => c.distance <= SEGMENT_ABOVE && means(c.owner) > 0);
  const worthCutting =
    missed ||
    (input.borrowed && !variant) ||
    best > (input.count >= SEGMENT_MIN_SYLLABLES ? SEGMENT_ABOVE : CLOSE);
  // 整串有夠像的詞，也可能剛好是兩個詞：「kuí huè」聲音像「桂花」，其實是「幾＋歲」。整串當一個詞和切開來，用同一把尺比
  const maybe = !variant && input.type === 'romanization' && input.count <= MAX_CHUNK;
  const cut =
    segment && input.count >= 2 && (worthCutting || maybe)
      ? matcher.segment(query, {
          limit,
          mustSplit: worthCutting,
          wording: wordingOf(lexicon),
          ...((terms.length > 0 || typed.length > 0) && { bonus: meansPart }),
        })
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
