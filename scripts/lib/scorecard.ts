/**
 * 成績單的量測（docs/12-optimization.md 第 3 節）。只算數字，資料由呼叫端給；印表與比較在 scripts/scorecard.ts。
 * 評分方式與 tests/integration 的 sound-golden、unseen-golden、check-golden 相同。
 */
import { splitWords } from '../../src/core/annotate.ts';
import { checkText, type Finding, type Mode } from '../../src/core/check.ts';
import type { PinyinFile } from '../../src/core/hanzi.ts';
import { Lexicon, type LexiconFile, type Variant } from '../../src/core/lexicon.ts';
import { MAX_DISTANCE } from '../../src/core/match.ts';
import { readSoundInput, soundMatch } from '../../src/core/sound.ts';
import { parseText } from '../../src/core/subtitle.ts';
import { mandarinKey, searchText, stripHanMarks } from '../../src/core/text.ts';
import { type Expected, rankOf, readGolden, romanized } from '../../tests/support/golden.ts';
import { ceilings, type Signals } from './ceilings.ts';

type HanziCase = { q: string; expect: Expected[] };
type TlCase = { q: string; kind: string; expect: Expected };

/** 名次在前 1、5、10 名的題數 */
export type Tops = [first: number, five: number, ten: number, total: number];
/** 沒有進到前十名 */
const MISSED = 0;

/** docs/12-optimization.md 第 3 節的失敗原因 */
export const REASONS = {
  sound: '1 這個字的讀音表裡沒有接近的音',
  behind: '2 正解在候選裡，但排在後面',
  distance: '3 正解的距離超過上限',
  word: '4 寫法本身是詞目或華語詞',
  cut: '5 切分錯',
  shape: '6 音節數、詞序不同，或是借義，只能靠對照表',
  score: '7 聲音夠近，但聲音猜測的分數不夠',
} as const;
export type Reason = keyof typeof REASONS;

export interface Failure {
  q: string;
  want: string;
  reason: Reason;
  detail: string;
}

/** 多詞：切點正確、各段首選全對、各段前五名都有正解 */
export type Cuts = [boundaries: number, first: number, five: number, total: number];
/** 整段檢查：建議正確、有標出來但建議不同、完全沒標 */
export type Checks = [correct: number, different: number, silent: number];
export type Counts = Record<'high' | 'medium' | 'low', number>;

export interface Material {
  file: LexiconFile;
  pinyin: PinyinFile;
  /** 辭典例句的漢字 */
  examples: readonly string[];
  /** 例句的華語翻譯與義項解說 */
  mandarin: readonly string[];
  signals: Signals;
  /** 擴充詞庫把華語寫法（searchText）對到哪些教育部詞條，見 src/mcp/linked.ts */
  linked: ReadonlyMap<string, readonly number[]>;
}

const tops = (ranks: readonly number[]): Tops => {
  const within = (k: number) => ranks.filter((r) => r !== MISSED && r <= k).length;
  return [within(1), within(5), within(10), ranks.length];
};
const finite = (rank: number) => (Number.isFinite(rank) ? rank : MISSED);
const syllablesOf = (tl: string) => tl.split(/-+/).length;

/** 固定的一段運算：查表相加，和比對做的事同一類 */
function machineWork(): number {
  const table = Float64Array.from({ length: 2048 }, (_, i) => (i % 97) / 97);
  const ids = Uint16Array.from({ length: 1 << 16 }, (_, i) => (i * 40503) % 2048);
  let sum = 0;
  for (let round = 0; round < 2000; round++) {
    for (let i = 0; i < ids.length; i++) sum += table[ids[i] ?? 0] ?? 0;
  }
  return sum;
}

export class Scorecard {
  readonly #lexicon: Lexicon;
  /** 拿掉整張對照表，只量聲音比對 */
  readonly #withoutTable: Lexicon;
  readonly #material: Material;

  constructor(material: Material) {
    this.#material = material;
    this.#lexicon = new Lexicon(material.file, material.pinyin);
    this.#withoutTable = new Lexicon({ ...material.file, variants: [] }, material.pinyin);
  }

  /** 一個調校用題庫。ranks 是每一題的名次（0 是前十名沒有），供前後比較 */
  bank(name: string) {
    const lexicon = this.#lexicon;
    const { matcher, hanzi } = lexicon;
    const cases = readGolden<HanziCase>(`${name}.hanzi.jsonl`);
    const read = (q: string) =>
      matcher.prepare(
        [...q].map((char) => hanzi.read(char)),
        true,
      );
    const ranks: Record<string, number> = {};
    const tool: number[] = [];
    const failures: Failure[] = [];
    const cuts: Cuts = [0, 0, 0, 0];
    for (const { q, expect } of cases) {
      const [only, ...rest] = expect;
      if (!only) continue;
      if (rest.length === 0) {
        const query = read(q);
        const rank = finite(rankOf(lexicon, matcher.match(query, { limit: 10 }), only));
        ranks[q] = rank;
        tool.push(this.#toolRank(this.#withoutTable, q, '', only));
        if (rank !== 1) failures.push(this.#whyBehind(q, only, rank));
        continue;
      }
      const chunks = matcher.segment(read(q), { limit: 5 }) ?? [];
      const placed = expect.map((word, i) => rankOf(lexicon, chunks[i]?.hits ?? [], word));
      cuts[3]++;
      if (!sameCuts(chunks, expect)) {
        const got = chunks.map((c) => c.syllables).join('+');
        failures.push({ q, want: hanOf(expect), reason: 'cut', detail: `切成 ${got}` });
        continue;
      }
      cuts[0]++;
      if (placed.every((r) => r === 1)) cuts[1]++;
      if (placed.every((r) => r <= 5)) cuts[2]++;
      else failures.push({ q, want: hanOf(expect), reason: 'behind', detail: '切點對，有一段前五名沒有' });
    }
    const tl: Record<string, Tops> = {};
    for (const [kind, list] of Map.groupBy(readGolden<TlCase>(`${name}.tl.jsonl`), (c) => c.kind)) {
      tl[kind] = tops(
        list.map(({ q, expect }) =>
          finite(rankOf(lexicon, matcher.match(matcher.prepare(romanized(q), false), { limit: 10 }), expect)),
        ),
      );
    }
    return { single: tops(Object.values(ranks)), tool: tops(tool), cuts, tl, ranks, failures };
  }

  /** 原題庫有意思提示時（只量聲音比對） */
  hinted() {
    const hints = hintsOf('sound_match');
    const cases = readGolden<HanziCase>('sound_match.hanzi.jsonl');
    return {
      single: tops(
        cases.flatMap(({ q, expect: [only, ...rest] }) =>
          only && rest.length === 0 ? [this.#toolRank(this.#withoutTable, q, hints.get(q) ?? '', only)] : [],
        ),
      ),
      cuts: this.#toolCuts(this.#withoutTable, cases, hints),
    };
  }

  /** 逐列拿掉：一次把對照表的一列當成不存在，看其他幾層還抓不抓得到 */
  leaveOneOut() {
    const { variants } = this.#lexicon;
    // LongestMatch 查的就是這份 Map，刪掉一列就等於那一列不存在。
    // 它的索引（開頭的字有哪些長度、第二個字有哪些）要在整張表都在的時候建好：多記的只是多查一次，少記的就找不到了
    const table = variants as Map<string, Variant>;
    void this.#lexicon.scan.variant;
    const words = this.#material.examples.map((han) => splitExample(this.#lexicon, han));
    const fixed: Checks = [0, 0, 0];
    const inExample: Checks = [0, 0, 0];
    const outcomes: Record<string, string> = {};
    /** 建議不同的裡面，把每一處換成第一個建議，剛好就是正字的列數：「麥走」標了「麥 → 莫」 */
    let piecewise = 0;
    /** B 的關卡：正解在聲音候選的前三個裡（距離不超過 0.35），卻沒有整個列出來 */
    const reachable = { word: 0, run: 0, behind: 0, looser: 0 };
    const failures: Failure[] = [];
    for (const [key, row] of [...variants]) {
      const { variant, targets } = row;
      const want = targets.map((t) => t.han).join('');
      table.delete(key);
      if (this.#lexicon.variantOf(variant)) throw new Error(`「${variant}」拿不掉：詞表另外還有一份索引`);
      const first = this.#judge('伊講', variant, '', want);
      fixed[first.outcome]++;
      if (first.outcome !== 0) {
        const failure = this.#whyNot(row, want, first.findings);
        failures.push(failure);
        if (first.outcome === 1 && replaced(`伊講${variant}`, first.findings) === `伊講${want}`) piecewise++;
        else if (this.#guessable(variant, want)) {
          if (first.findings.some((f) => f.found === variant)) reachable.behind++;
          else if (failure.reason === 'word') reachable.word++;
          else reachable.run++;
        } else if (this.#guessable(variant, want, 8, 0.5)) reachable.looser++;
      }
      const at = findWord(words, want);
      let second: number | null = null;
      if (at) {
        second = this.#judge(at.before, variant, at.after, want).outcome;
        inExample[second as 0 | 1 | 2]++;
      }
      outcomes[variant] = `${first.outcome}${second ?? '-'}`;
      table.set(key, row);
    }
    return { fixed, inExample, piecewise, reachable, outcomes, failures };
  }

  /** 以音找字各個假設的上限，題目是調校用三個題庫的單一詞 */
  ceilings(names: readonly string[]) {
    const questions = names.flatMap((name) =>
      readGolden<HanziCase>(`${name}.hanzi.jsonl`).flatMap(({ q, expect: [want, ...rest] }) =>
        want && rest.length === 0 ? [{ q, want }] : [],
      ),
    );
    return ceilings(this.#lexicon, this.#material.file, this.#material.signals, questions);
  }

  /** 整個寫法拿去做聲音猜測（和 check.ts 第 4 層相同的條件），前三個有沒有正解 */
  #guessable(written: string, want: string, length = 4, maxDistance = 0.35): boolean {
    const { matcher, hanzi } = this.#lexicon;
    const chars = [...written];
    if (chars.length < 2 || chars.length > length) return false;
    const query = matcher.prepare(
      chars.map((char) => hanzi.read(char)),
      true,
    );
    const hits = matcher.match(query, { limit: 3, maxDistance, allowLengthDifference: false });
    return hits.some(({ owner }) => stripHanMarks(this.#lexicon.entry(owner).han) === want);
  }

  /** 驗收用：只回總數，不可以逐題看（docs/12-optimization.md 第 2 節） */
  unseen() {
    const lexicon = this.#lexicon;
    const cases = readGolden<HanziCase>('sound_match_unseen.hanzi.jsonl');
    const hints = hintsOf('sound_match_unseen');
    const single = cases.filter((c) => c.expect.length === 1);
    const ranks = (hinted: boolean) =>
      single.flatMap(({ q, expect: [only] }) =>
        only ? [this.#toolRank(lexicon, q, hinted ? (hints.get(q) ?? '') : '', only)] : [],
      );
    const check: Checks = [0, 0, 0];
    for (const { q, expect } of cases) {
      const inside = this.#check(`伊講${q}`, 'taigi').filter((f) => q.includes(f.found));
      const right = inside.some((f) => f.found === q && f.suggestions.some((s) => s.han === hanOf(expect)));
      check[right ? 0 : inside.length > 0 ? 1 : 2]++;
    }
    return {
      single: tops(ranks(false)),
      hinted: tops(ranks(true)),
      cuts: this.#toolCuts(lexicon, cases, hints),
      check,
    };
  }

  /** 防護用：本來就沒有錯的文字回報了幾處 */
  guard(): Record<'mandarinScan' | 'examplesScan' | 'examplesTaigi', Counts> {
    const tally = (texts: readonly string[], mode: Mode) => {
      const counts: Counts = { high: 0, medium: 0, low: 0 };
      for (const text of texts) for (const f of this.#check(text, mode)) counts[f.confidence] += f.count;
      return counts;
    };
    const { mandarin, examples } = this.#material;
    return {
      mandarinScan: tally(mandarin, 'scan'),
      examplesScan: tally(examples, 'scan'),
      examplesTaigi: tally(examples, 'taigi'),
    };
  }

  /**
   * 本機的運算時間（毫秒），取幾次之中最快的。只用來比較前後。
   * machine 是一段固定的運算，量這台機器現在多快：同一份程式隔一陣子再量會差到一成，
   * 和開始前比較時用它換算掉。三樣輪流量，免得機器中途變慢只算在其中一樣上。
   */
  timing() {
    const queries = ['sound_match', 'sound_match_more'].flatMap((name) =>
      readGolden<HanziCase>(`${name}.hanzi.jsonl`).map((c) => c.q),
    );
    const text = this.#material.examples.slice(0, 5000).join('\n');
    const runs = {
      machine: machineWork,
      sound: () => queries.reduce((n, q) => n + this.#sound(this.#withoutTable, q, '').candidates.length, 0),
      check: () => this.#check(text, 'taigi').length,
    };
    const fastest = {
      machine: Number.POSITIVE_INFINITY,
      sound: Number.POSITIVE_INFINITY,
      check: Number.POSITIVE_INFINITY,
    };
    for (let round = 0; round < 5; round++) {
      for (const key of ['machine', 'sound', 'check'] as const) {
        const start = performance.now();
        // 結果要用到，整段運算才不會被省略
        if (!Number.isFinite(runs[key]())) throw new Error(`timing: ${key} 沒有算出數字`);
        fastest[key] = Math.min(fastest[key], performance.now() - start);
      }
    }
    return {
      sound: Math.round(fastest.sound),
      check: Math.round(fastest.check),
      machine: Math.round(fastest.machine),
    };
  }

  #check(text: string, mode: Mode): Finding[] {
    return checkText(this.#lexicon, parseText(text, 'plain'), { mode, minConfidence: 'low', customTerms: [] })
      .findings;
  }

  #sound(lexicon: Lexicon, q: string, hint: string) {
    const input = readSoundInput(this.#lexicon, q);
    if (!('text' in input)) throw new Error(q);
    // 和以音找字的工具一樣：辭典沒有的寫法，帶入擴充詞庫的對應
    const ids = lexicon.byHan(q).length > 0 ? [] : (this.#material.linked.get(mandarinKey(q)) ?? []);
    const linked = ids.flatMap((id) => lexicon.indexOf(id) ?? []);
    return soundMatch(lexicon, input, { limit: 10, hint, segment: true, linked });
  }

  #toolRank(lexicon: Lexicon, q: string, hint: string, want: Expected): number {
    return finite(rankOf(lexicon, this.#sound(lexicon, q, hint).candidates, want));
  }

  #toolCuts(lexicon: Lexicon, cases: readonly HanziCase[], hints: ReadonlyMap<string, string>): Cuts {
    const cuts: Cuts = [0, 0, 0, 0];
    for (const { q, expect } of cases) {
      if (expect.length < 2) continue;
      cuts[3]++;
      const chunks = this.#sound(lexicon, q, hints.get(q) ?? '').segments ?? [];
      if (!sameCuts(chunks, expect)) continue;
      cuts[0]++;
      const placed = expect.map((word, i) => rankOf(lexicon, chunks[i]?.candidates ?? [], word));
      if (placed.every((r) => r === 1)) cuts[1]++;
      if (placed.every((r) => r <= 5)) cuts[2]++;
    }
    return cuts;
  }

  /** 句子裡 written 那幾個字：0 建議正確、1 有標出來但建議不同、2 完全沒標 */
  #judge(before: string, written: string, after: string, want: string) {
    const from = [...before].length;
    const to = from + [...written].length;
    const findings = this.#check(before + written + after, 'taigi').filter((f) =>
      f.occurrences.some(({ column }) => column - 1 < to && column - 1 + [...f.found].length > from),
    );
    const right = findings.some((f) => f.found === written && f.suggestions.some((s) => s.han === want));
    const outcome: 0 | 1 | 2 = right ? 0 : findings.length > 0 ? 1 : 2;
    return { outcome, findings };
  }

  /** 正解每個音節的距離（取最接近的讀音）；音節數不同時是 null。另回重新排列後的最小平均 */
  #distances(q: string, want: Pick<Expected, 'id' | 'tl'>): { each: number[]; reordered: number } | null {
    const { matcher, hanzi } = this.#lexicon;
    const chars = [...q];
    const { positions } = matcher.prepare(
      chars.map((char) => hanzi.read(char)),
      true,
    );
    const owner = this.#lexicon.indexOf(Number(want.id)) ?? -1;
    const at = (syllables: readonly number[]) =>
      positions.map(({ final }, i) => final[syllables[i] ?? -1] ?? 2);
    const sum = (list: readonly number[]) => list.reduce((a, b) => a + b, 0);
    const all = (this.#material.file.entries[owner]?.[5] ?? [])
      .map(([, , , , syllables]) => syllables)
      .filter((syllables) => syllables.length === chars.length);
    const [each] = all.map(at).sort((a, b) => sum(a) - sum(b));
    if (!each) return null;
    const reordered = Math.min(...all.flatMap((s) => permutations(s).map((p) => sum(at(p)))));
    return { each, reordered: reordered / chars.length };
  }

  /** 聲音對不起來的原因；聲音夠近時是 null */
  #whyFar(
    q: string,
    want: Pick<Expected, 'id' | 'tl'>,
    limit: number,
  ): Pick<Failure, 'reason' | 'detail'> | null {
    const found = this.#distances(q, want);
    if (!found) return { reason: 'shape', detail: '音節數不同' };
    const { each, reordered } = found;
    const average = each.reduce((a, b) => a + b, 0) / each.length;
    const detail = `各音節 ${each.map((d) => (Number.isFinite(d) ? d.toFixed(2) : '沒有讀音')).join('、')}`;
    if (average > 0.35 && reordered < average - 0.2) return { reason: 'shape', detail: '詞序不同' };
    if (Math.max(...each) >= 0.6) return { reason: 'sound', detail };
    if (average > limit) return { reason: 'distance', detail };
    return null;
  }

  #whyBehind(q: string, want: Expected, rank: number): Failure {
    const { matcher, hanzi } = this.#lexicon;
    const far = rank === MISSED ? this.#whyFar(q, want, MAX_DISTANCE) : null;
    if (far) return { q, want: want.han, ...far };
    const query = matcher.prepare(
      [...q].map((char) => hanzi.read(char)),
      true,
    );
    const hits = matcher.match(query, { limit: 100_000 });
    const [top] = hits;
    const place = finite(rankOf(this.#lexicon, hits, want));
    const mine = hits[place - 1];
    if (!top || !mine) return { q, want: want.han, reason: 'distance', detail: '不在候選裡' };
    const lost = mine.distance > top.distance ? '距離' : '常用度';
    const winner = this.#lexicon.entry(top.owner).han;
    const detail = `第 ${place} 名，輸給「${winner}」，差在${lost}（${mine.distance} 對 ${top.distance}）`;
    return { q, want: want.han, reason: 'behind', detail };
  }

  #whyNot({ variant, type, targets }: Variant, want: string, findings: readonly Finding[]): Failure {
    const why = (reason: Reason, detail: string): Failure => ({ q: variant, want, reason, detail });
    const got = findings.map((f) => `${f.found}→${f.suggestions[0]?.han ?? ''}`).join('、') || '沒標';
    if (type === 'semantic') return why('shape', `借義；${got}`);
    const [only, ...rest] = targets;
    if (only && rest.length === 0) {
      const far = this.#whyFar(variant, { id: String(only.entryId), tl: only.tl }, 0.35);
      if (far) return why(far.reason, `${far.detail}；${got}`);
    }
    if (this.#lexicon.byHan(variant).length > 0 || this.#lexicon.byMandarin(variant).length > 0) {
      return why('word', got);
    }
    if (findings.some((f) => f.found === variant)) return why('behind', got);
    const parts = splitExample(this.#lexicon, `伊講${variant}`).words;
    if (rest.length > 0 || parts.some(({ to, from }) => to > 2 && to - from > 1)) return why('cut', got);
    return why('score', got);
  }
}

/** 每一處都換成第一個建議之後的句子；句子只有一行，每一處只換一次 */
function replaced(text: string, findings: readonly Finding[]): string {
  const chars = [...text];
  for (const { found, suggestions, occurrences } of findings) {
    for (const { column } of occurrences) {
      chars.fill('', column - 1, column - 1 + [...found].length);
      chars[column - 1] = suggestions[0]?.han ?? found;
    }
  }
  return chars.join('');
}

const hanOf = (words: readonly { han: string }[]) => words.map((w) => w.han).join('');

const hintsOf = (name: string) =>
  new Map(readGolden<{ q: string; hint: string }>(`${name}.hints.jsonl`).map((h) => [h.q, h.hint]));

const sameCuts = (chunks: readonly { syllables: number }[], words: readonly Expected[]) =>
  chunks.length === words.length && words.every((w, i) => chunks[i]?.syllables === syllablesOf(w.tl));

function permutations<T>(list: readonly T[]): T[][] {
  if (list.length < 2) return [[...list]];
  return list.flatMap((x, i) => permutations(list.filter((_, k) => k !== i)).map((rest) => [x, ...rest]));
}

function splitExample(lexicon: Lexicon, han: string) {
  const chars = [...han];
  const words = splitWords(chars.map(searchText), lexicon.scan.headword, () => true);
  return { chars, words };
}

/** 第一個含有這個正字的例句，頭尾都要落在詞的邊界；拆成前後兩段 */
function findWord(examples: readonly ReturnType<typeof splitExample>[], want: string) {
  const length = [...want].length;
  for (const { chars, words } of examples) {
    const text = chars.join('');
    if (!text.includes(want)) continue;
    const starts = new Set([...words.map((w) => w.from), chars.length]);
    for (const from of starts) {
      if (!starts.has(from + length) || chars.slice(from, from + length).join('') !== want) continue;
      return { before: chars.slice(0, from).join(''), after: chars.slice(from + length).join('') };
    }
  }
  return null;
}
