/**
 * 正字檢查：找出借音字與其他非教育部推薦的寫法，只提建議。
 * 規格：docs/05-tools.md 第 4 節。對照表掃描的行為與 reference/check.py 一致。
 */
import { type BorrowedTarget, neighbour } from './borrowed.ts';
import type { Lexicon, Variant, VariantType } from './lexicon.ts';
import { LongestMatch } from './longest.ts';
import type { Register } from './reading.ts';
import { WordBoundaries } from './segment.ts';
import { SingleRuns } from './singles.ts';
import type { Confidence } from './sound.ts';
import { columnOf, type ParsedText, type TextLine } from './subtitle.ts';
import { searchText, stripHanMarks } from './text.ts';

export type Mode = 'scan' | 'taigi';
export type Category = 'custom' | VariantType | 'han_variant' | 'mandarin_word' | 'sound_guess';

export interface CustomTerm {
  from: string;
  to: string;
}

export interface CheckOptions {
  mode: Mode;
  minConfidence: Confidence;
  customTerms: readonly CustomTerm[];
}

export interface Suggestion {
  han: string;
  /** 由多個詞組成時每個成分一個；使用者自己的用字查不到辭典時是空的 */
  parts: SuggestionPart[];
}

export interface SuggestionPart {
  /** 詞條在詞表的位置 */
  owner: number;
  tl: string;
  register: Register;
}

export interface Occurrence {
  cue: number | null;
  line: number;
  column: number;
  context: string;
}

export interface Finding {
  found: string;
  category: Category;
  confidence: Confidence;
  alsoMandarin: boolean;
  suggestions: Suggestion[];
  note: string | null;
  /** 全部出現次數；occurrences 只列前幾處 */
  count: number;
  occurrences: Occurrence[];
}

/** 工具看不出是不是借音的地方：只說在哪裡，不說像哪個詞 */
export interface Unread {
  found: string;
  /** 聲音有多像某個詞，只用來排序 */
  score: number;
  /** 第一次出現的位置 */
  cue: number | null;
  line: number;
}

export interface CheckResult {
  /** 信心高的在前，同信心依第一次出現的位置 */
  findings: Finding[];
  /** 信心低於 minConfidence、沒有放進 findings 的處數 */
  belowMinimum: number;
  /** minConfidence 是 low 的 taigi 模式才有；越可能是借音的越前面，不重複 */
  unread: Unread[];
  /** 不同的片段太多，後面的沒有做聲音比對 */
  soundSkipped: boolean;
}

const RANK: Record<Confidence, number> = { low: 0, medium: 1, high: 2 };
/** 同一筆最多列幾處 */
export const MAX_OCCURRENCES = 20;
/** 前後文各取幾個字 */
const CONTEXT = 15;
/** 對照表以外的各層最多給幾個建議 */
const MAX_SUGGESTIONS = 3;
const SOUND_MAX_CHARS = 4;
const SOUND_MAX_DISTANCE = 0.35;
const SOUND_MEDIUM = 0.15;
/** 聲音比對較花時間，一次最多比對幾個不同的片段 */
const MAX_SOUND_FRAGMENTS = 50;
const IS_HEADWORD = '這個寫法本身也是辭典詞目，請看那句的意思';
const BORROWED_CHAR = '看前後的字，可能是下面這個字的借音或借義，請看那句的意思';
const BORROWED_WORD = '換掉借音或借義的字就是下面的詞，請看那句的意思';
const OFFICIAL_VARIANT = '教育部收錄的異用字';
const CROSSES_WORDS =
  '這幾個字可能分屬前後兩個詞，只是剛好連在一起（如「西安｜怎麼」裡的「安怎」），請讀整句';

const HAN = /[\p{Script=Han}\p{Co}]/u;

type Result = Omit<Finding, 'found' | 'count' | 'occurrences'>;

export function checkText(lexicon: Lexicon, { lines }: ParsedText, options: CheckOptions): CheckResult {
  const checker = new Checker(lexicon, options);
  for (const line of lines) checker.check(line);
  const { belowMinimum, soundSkipped } = checker;
  return {
    findings: checker.sorted(),
    belowMinimum,
    unread: [...checker.unread.values()].sort((a, b) => b.score - a.score),
    soundSkipped,
  };
}

class Checker {
  readonly #lexicon: Lexicon;
  readonly #taigi: boolean;
  readonly #floor: number;
  readonly #custom: ReadonlyMap<string, string>;
  readonly #customScan: LongestMatch;
  readonly #findings = new Map<string, Finding>();
  /** 片段 → 聲音比對的結果，同一個片段只算一次 */
  readonly #sounds = new Map<string, Result | null>();
  readonly #singles: SingleRuns;
  readonly #words = new WordBoundaries();
  #folded: { chars: readonly string[]; keys: readonly string[] } = { chars: [], keys: [] };
  #soundSkipped = false;
  belowMinimum = 0;
  readonly unread = new Map<string, Unread>();

  constructor(lexicon: Lexicon, { mode, minConfidence, customTerms }: CheckOptions) {
    this.#lexicon = lexicon;
    this.#taigi = mode === 'taigi';
    this.#floor = RANK[minConfidence];
    this.#custom = new Map(customTerms.map(({ from, to }) => [from, to]));
    this.#customScan = new LongestMatch(this.#custom);
    this.#singles = new SingleRuns(lexicon);
  }

  get soundSkipped(): boolean {
    return this.#soundSkipped || this.#singles.skipped;
  }

  check(line: TextLine): void {
    const { chars } = line;
    const custom = this.#scanCustom(line);
    if (this.#taigi) {
      this.#checkTaigi(line, custom);
      return;
    }
    const { variant } = this.#lexicon.scan;
    // 先收不跨詞的：「講話唬爛」是「講話＋唬爛」，不是「話唬爛」。跨詞的不丟掉，另外以低信心列出。
    for (const crossing of [false, true]) {
      for (let i = 0; i < chars.length; ) {
        const length = variant.at(
          chars,
          i,
          (end) => isSpelling(chars, custom, i, end) && this.#crossesWords(chars, i, end) === crossing,
        );
        if (length > 0) {
          this.#reportVariant(line, i, length, false);
          custom.add(i, i + length);
        }
        i += length || 1;
      }
    }
    this.#scanSpelled(line, custom);
  }

  /** 對照表以外的其他寫法：教育部的異用字「嘴齒」，或換掉一般用字就是詞目的「逗腳手」 */
  #scanSpelled(line: TextLine, taken: Taken): void {
    const folded = this.#keysOf(line.chars);
    for (let i = 0; i < folded.length; ) {
      const length = this.#lexicon.scan.spelled.at(
        folded,
        i,
        (end) => taken.free(i, end) && !this.#crossesWords(line.chars, i, end),
      );
      const row = this.#lexicon.spelled.get(folded.slice(i, i + length).join(''));
      if (row) {
        const owners = row.entryIds.flatMap((id) => this.#lexicon.indexOf(id) ?? []);
        this.#report(line, i, length, {
          category: row.type ?? 'han_variant',
          confidence: row.sure ? 'medium' : 'low',
          alsoMandarin: false,
          suggestions: this.#suggest(owners),
          note: row.type ? BORROWED_WORD : OFFICIAL_VARIANT,
        });
      }
      i += length || 1;
    }
  }

  /** 第 0 層：呼叫端自己的用字，優先於其他各層 */
  #scanCustom(line: TextLine): Taken {
    const taken = new Taken(line.chars.length);
    if (this.#custom.size === 0) return taken;
    for (let i = 0; i < line.chars.length; ) {
      const length = this.#customScan.at(line.chars, i);
      if (length === 0) {
        i++;
        continue;
      }
      taken.add(i, i + length);
      const from = line.chars.slice(i, i + length).join('');
      const to = this.#custom.get(from) ?? from;
      if (to !== from) {
        const parts = this.#suggest(this.#lexicon.byHan(to).slice(0, 1)).flatMap((s) => s.parts);
        this.#report(line, i, length, {
          category: 'custom',
          confidence: 'high',
          alsoMandarin: false,
          suggestions: [{ han: to, parts }],
          note: parts.length > 0 ? null : `教育部辭典查不到「${to}」`,
        });
      }
      i += length;
    }
    return taken;
  }

  /** 全台語的文字：先認出辭典詞目，剩下的才往下查 */
  #checkTaigi(line: TextLine, custom: Taken): void {
    const { chars } = line;
    const { borrowed } = this.#lexicon;
    const { headword, hanVariant, variant } = this.#lexicon.scan;
    const folded = this.#keysOf(chars);
    const written = this.#corrected(folded, chars, custom);
    const safeEnd = this.#safeSpans(chars, custom);
    // 詞目不可以把可安全掃描的俗寫從中間切斷：「阿母湯」是「阿＋母湯」
    const allowed = (from: number) => (end: number) => {
      for (let i = from + 1; i < end; i++) if ((safeEnd.get(i) ?? 0) > end) return false;
      return custom.free(from, end);
    };

    // 一串連續的單字：單字詞目，或辭典查不到的字
    let run: { from: number; known: boolean[] } = { from: 0, known: [] };
    const flush = () => {
      if (run.known.length > 0) this.#checkRun(line, folded, written, run.from, run.known);
      run = { from: 0, known: [] };
    };
    const extend = (at: number, known: boolean) => {
      if (run.known.length === 0) run.from = at;
      run.known.push(known);
    };
    for (let i = 0; i < chars.length; ) {
      // 對照表有幾個英文字母開頭的寫法（A賽）
      const readable =
        HAN.test(chars[i] ?? '') || borrowed.targets.has(chars[i] ?? '') || variant.at(chars, i) > 0;
      if (!custom.free(i) || !readable) {
        flush();
        i++;
        continue;
      }
      const known = headword.at(folded, i, allowed(i));
      // 整句都是台語時，拆成兩個詞目就讀得通的不算俗寫：「袂凍霜」是「袂＋凍霜」，不是「袂凍＋霜」
      const spelling = variant.at(
        chars,
        i,
        (end) => isSpelling(chars, custom, i, end) && !this.#splits(folded, i, end),
      );
      const official = hanVariant.at(folded, i, (end) => allowed(i)(end) && !this.#crossed(folded, i, end));
      const length = Math.max(known, spelling, official);
      // 華語詞常被單字詞目蓋住（「昨天」的「昨」「天」都是詞目），所以比已認出的詞長就算
      const mandarin = this.#lexicon.scan.mandarin.at(
        folded,
        i,
        (end) => end - i > Math.max(1, length) && allowed(i)(end) && !this.#crossed(folded, i, end),
      );
      // 換掉借音字之後是詞目：「返去」→「轉去」
      const word = borrowed.word(written, i, (end, first) => {
        // 「不是講」的「是講」也是詞目，但「不」單獨用不成話，所以仍然是「毋是＋講」
        return end - i > Math.max(1, length) && allowed(i)(end) && (first || !this.#crossed(folded, i, end));
      });
      if (word && word.length >= mandarin) {
        flush();
        const meaning = word.length === mandarin ? this.#mandarin(folded, i, mandarin) : [];
        this.#report(line, i, word.length, {
          category: word.type,
          confidence: 'low',
          alsoMandarin: false,
          suggestions: [
            ...this.#suggest(this.#lexicon.byHan(word.han)),
            ...meaning.filter(({ han }) => han !== word.han),
          ].slice(0, MAX_SUGGESTIONS),
          note: BORROWED_WORD,
        });
        i += word.length;
        continue;
      }
      if (mandarin > 0) {
        flush();
        this.#reportMandarin(line, folded, i, mandarin);
        i += mandarin;
        continue;
      }
      const ambiguous = borrowed.targets.has(folded[i] ?? '') || (known === 1 && spelling === 0);
      if (length === 0 || (length === 1 && ambiguous)) {
        extend(i++, known === 1);
        continue;
      }
      flush();
      if (spelling === length) this.#reportVariant(line, i, length, known === length);
      else if (known < length) this.#reportHanVariant(line, i, length);
      i += length;
    }
    flush();
  }

  /** 一串連續的單字：先看有沒有幾個字合起來像另一個詞，剩下查不到的字再往下查 */
  #checkRun(
    line: TextLine,
    folded: readonly string[],
    written: readonly string[],
    from: number,
    known: readonly boolean[],
  ): void {
    const to = from + known.length;
    const borrowed = this.#lexicon.borrowed.read(written, from, to);
    const rest = known.map((k) => !k);
    /** 已經回報過的字 */
    const told = [...rest];
    for (const { from: start, to: end, hits } of this.#singles.find(
      line.chars.slice(from, to),
      folded.slice(from, to),
      known,
      [neighbour(written, from - 1), neighbour(written, to)],
    )) {
      borrowed.fill(null, start, end);
      rest.fill(false, start, end);
      told.fill(true, start, end);
      this.#report(line, from + start, end - start, {
        category: 'sound_guess',
        confidence: 'low',
        alsoMandarin: false,
        suggestions: hits.map((hit) => this.#suggestSound(hit)),
        note: known.slice(start, end).includes(false)
          ? '這幾個字合起來的發音像下面的詞，請看那句的意思'
          : '每個字辭典都有，但合起來的發音像下面的詞，請看那句的意思',
      });
    }
    borrowed.forEach((reading, i) => {
      if (!reading) return;
      rest[i] = false;
      told[i] = true;
      this.#reportBorrowed(line, from + i, reading.targets);
    });
    if (this.#floor === RANK.low) this.#collectUnread(line, folded, from, told);
    for (let i = 0; i < rest.length; i++) {
      if (!rest[i]) continue;
      let end = i;
      while (rest[end]) end++;
      this.#checkUnknown(line, folded, from + i, from + end);
      i = end;
    }
  }

  /** 沒有回報的字裡，連在一起看不出是不是借音的；接連幾個字都是的合成一段 */
  #collectUnread(line: TextLine, folded: readonly string[], from: number, told: readonly boolean[]): void {
    const pair = (i: number) =>
      told[i] === false && told[i + 1] === false
        ? this.#singles.unread(folded[from + i] ?? '', folded[from + i + 1] ?? '')
        : null;
    for (let i = 0; i < told.length; i++) {
      let score = pair(i);
      if (score === null) continue;
      const start = i;
      for (let next = pair(i + 1); next !== null; next = pair(i + 1)) {
        score = Math.max(score, next);
        i++;
      }
      const found = line.chars.slice(from + start, from + i + 2).join('');
      if (!this.unread.has(found)) this.unread.set(found, { found, score, cue: line.cue, line: line.line });
    }
  }

  #reportBorrowed(line: TextLine, at: number, targets: readonly BorrowedTarget[]): void {
    this.#report(line, at, 1, {
      category: targets[0]?.type ?? 'homophone',
      confidence: 'low',
      alsoMandarin: false,
      suggestions: targets.map(({ han, entryId, tl }) => ({ han, parts: [this.#part(entryId, tl)] })),
      note: BORROWED_CHAR,
    });
  }

  /** 這幾個字可能分屬前後兩個詞：華語詞（「西安｜怎麼」），或台語詞（「袂｜凍霜」） */
  #crossesWords(chars: readonly string[], from: number, end: number): boolean {
    return this.#words.crosses(chars, from, end) || this.#splits(this.#keysOf(chars), from, end);
  }

  /** 整行的查詢鍵。同一行只算一次：一行可以有三十萬字，每碰到一個候選就重算會拖垮伺服器 */
  #keysOf(chars: readonly string[]): readonly string[] {
    if (this.#folded.chars !== chars) this.#folded = { chars, keys: chars.map(searchText) };
    return this.#folded.keys;
  }

  /**
   * 前面是詞目，後面另一個詞目跨過結尾，兩邊剛好接得起來。前面只有一個字時，那個字要常單獨使用：
   * 「袂凍霜」是「袂＋凍霜」；「作伙食飯」不是「作＋伙食」，因為「作」很少單獨用
   */
  #splits(folded: readonly string[], from: number, end: number): boolean {
    const { headword } = this.#lexicon.scan;
    for (let i = from + 1; i < end; i++) {
      if (headword.at(folded, from, (stop) => stop === i) === 0) continue;
      if (i === from + 1 && !this.#lexicon.singles.isCommon(folded[from] ?? '')) continue;
      if (headword.at(folded, i, (stop) => stop > end) > 0) return true;
    }
    return false;
  }

  /** 有詞目從這個範圍中間開始、跨過結尾：「袂凍霜」是「袂＋凍霜」，不是「袂凍＋霜」 */
  #crossed(folded: readonly string[], from: number, end: number): boolean {
    for (let i = from + 1; i < end; i++) {
      if (this.#lexicon.scan.headword.at(folded, i, (stop) => stop > end) > 0) return true;
    }
    return false;
  }

  /** 換掉俗寫對照表裡字數相同的寫法之後的這一行，只給判斷前後的字用 */
  #corrected(folded: readonly string[], chars: readonly string[], custom: Taken): readonly string[] {
    const { borrowed } = this.#lexicon;
    const written = [...folded];
    for (let i = 0; i < chars.length; ) {
      const length = this.#lexicon.scan.variant.at(chars, i, (end) => isSpelling(chars, custom, i, end));
      const row = this.#lexicon.variants.get(chars.slice(i, i + length).join(''));
      const target = [...(row?.targets.map(({ han }) => han).join('') ?? '')];
      if (target.length === length) {
        // 單字對照表也有的字留給單字借音那一層判斷
        target.forEach((han, k) => {
          if (!borrowed.targets.has(folded[i + k] ?? '')) written[i + k] = han;
        });
      }
      i += length || 1;
    }
    return written;
  }

  /** 對照表裡可安全掃描的寫法在這一行的位置：起點 → 終點 */
  #safeSpans(chars: readonly string[], custom: Taken): ReadonlyMap<number, number> {
    const spans = new Map<number, number>();
    for (let i = 0; i < chars.length; ) {
      const length = this.#lexicon.scan.variant.at(chars, i, (end) => isSpelling(chars, custom, i, end));
      const row = this.#lexicon.variants.get(chars.slice(i, i + length).join(''));
      if (row?.scanSafe) spans.set(i, i + length);
      i += length || 1;
    }
    return spans;
  }

  /** 第 1 層：俗寫對照表 */
  #reportVariant(line: TextLine, at: number, length: number, isHeadword: boolean): void {
    const row = this.#lexicon.variants.get(line.chars.slice(at, at + length).join(''));
    if (!row) return;
    const crosses = this.#crossesWords(line.chars, at, at + length);
    const notes = [row.note, isHeadword && IS_HEADWORD, crosses && CROSSES_WORDS].filter(Boolean);
    this.#report(line, at, length, {
      category: row.type,
      // 華語斷詞不適合台語句子，taigi 模式只加備註，不調信心
      confidence: isHeadword || (crosses && !this.#taigi) ? 'low' : confidenceOf(row),
      alsoMandarin: row.alsoMandarin,
      suggestions: [
        {
          han: row.targets.map((t) => t.han).join(''),
          parts: row.targets.map(({ entryId, tl }) => this.#part(entryId, tl)),
        },
      ],
      note: notes.join('；') || null,
    });
  }

  /** 第 2 層：教育部收錄的異用字 */
  #reportHanVariant(line: TextLine, at: number, length: number): void {
    const owners = this.#lexicon.byHanVariant(line.chars.slice(at, at + length).join(''));
    this.#report(line, at, length, {
      category: 'han_variant',
      confidence: length > 1 ? 'medium' : 'low',
      alsoMandarin: false,
      suggestions: this.#suggest(owners),
      note: OFFICIAL_VARIANT,
    });
  }

  /** 辭典詞目沒有覆蓋到的片段：先查有沒有單字的華語詞，再剩下的做聲音比對 */
  #checkUnknown(line: TextLine, folded: readonly string[], from: number, to: number): void {
    const { mandarin } = this.#lexicon.scan;
    let rest = from;
    const guess = (end: number) => {
      if (end > rest) this.#guess(line, rest, end - rest);
    };
    for (let i = from; i < to; ) {
      const length = mandarin.at(folded, i, (end) => end <= to);
      if (length === 0) {
        i++;
        continue;
      }
      guess(i);
      this.#reportMandarin(line, folded, i, length);
      i += length;
      rest = i;
    }
    guess(to);
  }

  /** 第 3 層：對應華語反查 */
  #reportMandarin(line: TextLine, folded: readonly string[], at: number, length: number): void {
    const suggestions = this.#mandarin(folded, at, length);
    const phrase = length > 1 ? this.#lexicon.borrowed.phrase(folded, at, at + length) : null;
    if (phrase && !suggestions.some(({ han }) => han === phrase.han)) {
      const parts = phrase.targets.map(({ entryId, tl }) => this.#part(entryId, tl));
      suggestions.unshift({ han: phrase.han, parts });
      suggestions.splice(MAX_SUGGESTIONS);
    }
    this.#report(line, at, length, {
      category: 'mandarin_word',
      confidence: 'low',
      alsoMandarin: true,
      suggestions,
      note: '這是華語詞，建議是意思相當的台語詞',
    });
  }

  #mandarin(folded: readonly string[], at: number, length: number): Suggestion[] {
    return this.#suggest(this.#lexicon.byMandarin(folded.slice(at, at + length).join('')));
  }

  /** 第 4 層：以音找字 */
  #guess(line: TextLine, at: number, length: number): void {
    if (length > SOUND_MAX_CHARS) return;
    const fragment = line.chars.slice(at, at + length);
    const key = fragment.join('');
    let result = this.#sounds.get(key);
    if (result === undefined) {
      if (this.#sounds.size >= MAX_SOUND_FRAGMENTS) {
        this.#soundSkipped = true;
        return;
      }
      result = this.#soundMatch(fragment);
      this.#sounds.set(key, result);
    }
    if (result) this.#report(line, at, length, result);
  }

  #soundMatch(fragment: readonly string[]): Result | null {
    const { hanzi, matcher } = this.#lexicon;
    const query = fragment.map((char) => hanzi.read(char));
    if (query.some((options) => options.length === 0)) return null;
    const hits = matcher.match(matcher.prepare(query, true), {
      limit: MAX_SUGGESTIONS,
      maxDistance: SOUND_MAX_DISTANCE,
      allowLengthDifference: false,
    });
    const [first] = hits;
    if (!first) return null;
    return {
      category: 'sound_guess',
      // 單一個字的同音字太多，再像也只是猜測
      confidence: fragment.length > 1 && first.distance <= SOUND_MEDIUM ? 'medium' : 'low',
      alsoMandarin: false,
      suggestions: hits.map((hit) => this.#suggestSound(hit)),
      note: '辭典查不到這個寫法，以下是發音相近的詞',
    };
  }

  #suggestSound({ owner, reading }: { owner: number; reading: number }): Suggestion {
    const { tl, register } = this.#lexicon.reading(owner, reading);
    return { han: this.#han(owner), parts: [{ owner, tl, register }] };
  }

  /** 對照表指定的詞條與讀音 */
  #part(entryId: number, tl: string): SuggestionPart {
    const owner = this.#lexicon.indexOf(entryId);
    if (owner === undefined) throw new Error('lexicon: no such entry');
    const { register } = this.#lexicon.reading(owner, this.#lexicon.readingOf(owner, tl));
    return { owner, tl, register };
  }

  #han(owner: number): string {
    return stripHanMarks(this.#lexicon.entry(owner).han);
  }

  #suggest(owners: readonly number[]): Suggestion[] {
    return owners.slice(0, MAX_SUGGESTIONS).map((owner) => {
      const [main] = this.#lexicon.entry(owner).readings;
      const { tl, register } = main ?? { tl: '', register: '' as const };
      return { han: this.#han(owner), parts: [{ owner, tl, register }] };
    });
  }

  #report(line: TextLine, at: number, length: number, result: Result): void {
    if (RANK[result.confidence] < this.#floor) {
      this.belowMinimum++;
      return;
    }
    const found = line.chars.slice(at, at + length).join('');
    // 備註不同的分開列：有的跨詞，有的沒有
    const key = [found, result.category, result.confidence, result.note].join('\n');
    let finding = this.#findings.get(key);
    if (!finding) {
      finding = { found, ...result, count: 0, occurrences: [] };
      this.#findings.set(key, finding);
    }
    finding.count++;
    if (finding.occurrences.length < MAX_OCCURRENCES) {
      const { cue, line: number } = line;
      const context = excerptAround(line.chars, at, at + length);
      finding.occurrences.push({ cue, line: number, column: columnOf(line, at), context });
    }
  }

  sorted(): Finding[] {
    // 找到的順序就是第一次出現的順序；同一行裡第 0 層先掃，所以再依位置排一次
    const position = ({ occurrences: [first] }: Finding) =>
      [first?.cue ?? 0, first?.line ?? 0, first?.column ?? 0] as const;
    return [...this.#findings.values()].sort((a, b) => {
      const [p, q] = [position(a), position(b)];
      return RANK[b.confidence] - RANK[a.confidence] || p[0] - q[0] || p[1] - q[1] || p[2] - q[2];
    });
  }
}

/** 對照表的寫法可以在這個位置 */
function isSpelling(chars: readonly string[], custom: Taken, from: number, end: number): boolean {
  return custom.free(from, end) && !isDiminutive(chars, from, end);
}

/** 「俗俗仔賣」的「俗仔」是疊字加「仔」（慢慢仔、寬寬仔），不是「術仔」的俗寫 */
function isDiminutive(chars: readonly string[], from: number, end: number): boolean {
  return end - from === 2 && chars[end - 1] === '仔' && chars[from - 1] === chars[from];
}

function confidenceOf(row: Variant): Confidence {
  if (!row.scanSafe) return 'low';
  return row.alsoMandarin ? 'medium' : 'high';
}

/** 已經被佔用的位置 */
class Taken {
  readonly #taken: Uint8Array;

  constructor(length: number) {
    this.#taken = new Uint8Array(length);
  }

  add(from: number, to: number): void {
    this.#taken.fill(1, from, to);
  }

  /** 這個範圍完全沒有被佔用 */
  free(from: number, to = from + 1): boolean {
    for (let i = from; i < to; i++) if (this.#taken[i] === 1) return false;
    return true;
  }
}

function excerptAround(chars: readonly string[], from: number, to: number): string {
  const start = Math.max(0, from - CONTEXT);
  const end = Math.min(chars.length, to + CONTEXT);
  const body = chars.slice(start, end).join('');
  return `${start > 0 ? '…' : ''}${body}${end < chars.length ? '…' : ''}`;
}
