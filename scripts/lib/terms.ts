/**
 * 「用華語找台語」的索引：一個華語詞對到哪些詞條、先列哪一個（docs/02-data.md 第 4 節）。
 * 來源有三種：對應華語、官方「詞彙比較」工作表，以及官方釋義裡獨立成句的短語（「拍拚」的釋義就是「努力。」）。
 */
import { LongestMatch } from '../../src/core/longest.ts';
import { COMMON_DIALECTS, closeness, phrases, surveyTerms } from '../../src/core/mandarin.ts';
import { mandarinKey, searchKey } from '../../src/core/text.ts';
import type { GlossData } from '../adapters/chhoetaigi-moe.ts';
import type { ExampleRow, MoeData } from '../adapters/types.ts';
import { usedEntries } from './lexicon.ts';
import { exampleUsage, mandarinWords, orderByUsage, promoteByUsage, USAGE } from './usage.ts';

/**
 * gloss 對應華語；common、local 只在「詞彙比較」裡，半數以上、不到半數的腔調這樣說；def 官方釋義；
 * char 對應華語，但詞條是「單字不成詞者」（「累」luí 只出現在「連累」裡）；
 * usage 辭典沒有把這個華語詞列成它的對應華語，但例句多半用它來說：對應華語只是包含這個詞（「小孩」→
 * 對應華語是「小孩子」的囡仔），或只有釋義這樣寫（「努力」→ 拍拚）
 */
export type TermKind = 'gloss' | 'common' | 'usage' | 'def' | 'local' | 'char';

/** 排列的順序 */
const RANK: Record<TermKind, number> = { gloss: 0, common: 0, usage: 0, def: 1, local: 2, char: 3 };

export interface MandarinTerm {
  key: string;
  /** 同一個華語詞之下的順序，從 1 起算 */
  seq: number;
  entryId: number;
  kind: TermKind;
  /** 十個腔調裡有幾個這樣說 */
  dialects: number;
  /** 這個華語詞的順序照例句調整過（不存進資料庫，給記憶體詞表用） */
  moved?: boolean;
}

/** 一個華語詞與一個詞條的關係 */
interface Link {
  gloss: boolean;
  /** 出現在第幾個釋義，0 是沒有 */
  sense: number;
  /** 十個腔調裡有幾個這樣說 */
  dialects: number;
}

/**
 * 對應華語與通行的說法在前，再來是釋義的、少數腔調的，不成詞的單字最後；同一種之內，主詞目、常用、意思專一的先列。
 * 沒有調查過的華語詞，再看辭典例句實際用哪個詞條來說（usage.ts）。examples 可以只給一部分，供驗證時留下沒看過的句子。
 */
export function buildMandarinTerms(
  moe: MoeData,
  gloss: GlossData | null,
  examples: readonly ExampleRow[] = moe.examples,
): MandarinTerm[] {
  /** 華語詞 → 詞條 → 關係 */
  const found = new Map<string, Map<number, Link>>();
  const link = (key: string, entryId: number): Link => {
    const entries = found.get(key) ?? new Map<number, Link>();
    found.set(key, entries);
    const known = entries.get(entryId) ?? { gloss: false, sense: 0, dialects: 0 };
    entries.set(entryId, known);
    return known;
  };
  for (const [entryId, terms] of gloss?.terms ?? []) {
    for (const term of terms) link(mandarinKey(term), entryId).gloss = true;
  }
  for (const { entryId, term, dialects } of moe.dialectTerms) {
    for (const key of surveyTerms(term)) {
      const known = link(key, entryId);
      known.dialects = Math.max(known.dialects, dialects);
    }
  }
  for (const { entryId, seq, definition } of moe.senses) {
    for (const phrase of phrases(definition)) {
      const known = link(mandarinKey(phrase), entryId);
      known.sense ||= seq;
    }
  }

  const kindOf = (entryId: number, { gloss: glossed, sense, dialects }: Link): TermKind => {
    const common = dialects >= COMMON_DIALECTS;
    if (glossed) {
      const bound = moe.entries.get(entryId)?.type === '單字不成詞者' && !common;
      return bound ? 'char' : 'gloss';
    }
    return common ? 'common' : sense > 0 ? 'def' : 'local';
  };
  /** 每個詞條有幾個對應華語、釋義裡另外有幾個短語。「詞彙比較」不算進來：查到的詞多，不代表意思不專一 */
  const count = { gloss: new Map<number, number>(), def: new Map<number, number>() };
  for (const entries of found.values()) {
    for (const [entryId, known] of entries) {
      if (!known.gloss && known.sense === 0) continue;
      const tally = known.gloss ? count.gloss : count.def;
      tally.set(entryId, (tally.get(entryId) ?? 0) + 1);
    }
  }

  const usage = exampleUsage(moe, found, examples);
  const out: MandarinTerm[] = [];
  for (const [key, entries] of found) {
    const ranked = [...entries].map(([entryId, known]) => {
      const entry = moe.entries.get(entryId);
      const kind = kindOf(entryId, known);
      const { sense, dialects } = known;
      const meanings = (kind === 'def' ? count.def : count.gloss).get(entryId) ?? 1;
      const { han = '', freq = 0, ord = 0, type } = entry ?? {};
      const score = closeness(key, { han, freq, meanings, sense, dialects });
      const main = type === '主詞目' || dialects >= COMMON_DIALECTS;
      return { entryId, kind, dialects, main, ord, score };
    });
    ranked.sort(
      (a, b) =>
        RANK[a.kind] - RANK[b.kind] || Number(b.main) - Number(a.main) || b.score - a.score || a.ord - b.ord,
    );
    // 調查過的照腔調數（P44），不看例句：十個腔調的調查比幾個例句可靠
    const used = [...entries.values()].some((known) => known.dialects > 0) ? undefined : usage.get(key);
    const added = (used?.added ?? []).map((entryId) => {
      const { ord = 0 } = moe.entries.get(entryId) ?? {};
      return { entryId, kind: 'usage' as const, dialects: 0, main: true, ord, score: 0 };
    });
    // 例句補進來的接在對應華語的主詞目後面、臺華共同詞前面，再依佐證移動
    const direct = ranked.filter(({ kind, main }) => RANK[kind] === 0 && main).length;
    const all = [...ranked.slice(0, direct), ...added, ...ranked.slice(direct)];
    /** 和這個華語詞寫法相同的，一句就算。要越過主詞目的共同詞本來就和華語同形，和其他的一樣要三句 */
    const least = ({ entryId, main, kind }: (typeof ranked)[number]) => {
      const same = searchKey(moe.entries.get(entryId)?.han ?? '') === key;
      return same && (main || kind === 'char') ? USAGE.least.same : USAGE.least.other;
    };
    const ordered = used
      ? promoteByUsage(
          orderByUsage(all, used.counts, (row) => RANK[row.kind], least),
          used,
          (row) => RANK[row.kind] === 0,
          least,
          (row) => (row.kind === 'def' ? { ...row, kind: 'usage' as const } : undefined),
        )
      : ranked;
    const moved = ordered.some((row, i) => row !== ranked[i]);
    ordered.forEach(({ entryId, kind, dialects }, i) => {
      out.push({ key, seq: i + 1, entryId, kind, dialects, ...(moved && { moved }) });
    });
  }
  return out;
}

/**
 * 照例句補進來、提前的連結（usage），辭典文字裡不一定看得到這個華語詞：各挑一句最短的例句當依據。
 * 值是例句的編號（在 moe.examples 裡的順序，從 1 起算，和資料庫的 example.id 相同）。
 */
export function usageExamples(moe: MoeData, terms: readonly MandarinTerm[]): Map<MandarinTerm, number> {
  const wanted = Map.groupBy(
    terms.filter(({ kind }) => kind === 'usage'),
    ({ key }) => key,
  );
  const known = new LongestMatch(new Set(terms.map(({ key }) => key)));
  const ids = new Map(moe.examples.map((example, i) => [example, i + 1]));
  const best = new Map<MandarinTerm, ExampleRow>();
  for (const [example, used] of usedEntries(moe)) {
    for (const word of mandarinWords(example.mandarin, known)) {
      for (const term of wanted.get(word) ?? []) {
        const shortest = best.get(term)?.mandarin.length ?? Number.POSITIVE_INFINITY;
        if (used.has(term.entryId) && example.mandarin.length < shortest) best.set(term, example);
      }
    }
  }
  return new Map([...best].map(([term, example]) => [term, ids.get(example) ?? 0]));
}

/** [第一名就是例句用的詞條, 共幾次] */
export type UsageScore = [hits: number, times: number];

/**
 * 考卷：例句分兩半，一半拿來統計，另一半看「查這個華語詞，第一名是不是那一句用的詞條」，兩半輪流（docs/12-optimization.md）。
 * 詞條自己名下的例句不考。plain 是不看例句時的成績，learned 是看了另一半例句之後的。
 */
export function usageExam(moe: MoeData, gloss: GlossData | null): { plain: UsageScore; learned: UsageScore } {
  const lists = (terms: readonly MandarinTerm[]) => {
    const byTerm = new Map<string, number[]>();
    for (const { key, entryId } of terms) {
      const list = byTerm.get(key) ?? [];
      byTerm.set(key, list);
      list.push(entryId);
    }
    return byTerm;
  };
  const plain = lists(buildMandarinTerms(moe, gloss, []));
  const known = new LongestMatch(plain);
  const score = { times: 0, plain: 0, learned: 0 };
  for (const half of [0, 1]) {
    const learned = lists(
      buildMandarinTerms(
        moe,
        gloss,
        moe.examples.filter((_, i) => i % 2 === half),
      ),
    );
    const unseen = moe.examples.filter((_, i) => i % 2 !== half);
    for (const [example, used] of usedEntries(moe, unseen)) {
      for (const term of mandarinWords(example.mandarin, known)) {
        const before = plain.get(term) ?? [];
        const after = learned.get(term) ?? before;
        if (before.includes(example.entryId) || after.includes(example.entryId)) continue;
        score.times++;
        score.plain += Number(used.has(before[0] ?? 0));
        score.learned += Number(used.has(after[0] ?? 0));
      }
    }
  }
  return { plain: [score.plain, score.times], learned: [score.learned, score.times] };
}
