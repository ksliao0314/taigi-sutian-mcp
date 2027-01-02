/**
 * 辭典沒有單一詞條可以對應的華語說法（「放在」「我們家」），例句的台語那一句多半怎麼寫（docs/02-data.md 第 4 節）。
 * 只從官方例句擷取連續的幾個詞，照錄原文，供搜尋時提示（P84、P99）。
 */
import { LongestMatch } from '../../src/core/longest.ts';
import { mandarinText, searchKey } from '../../src/core/text.ts';
import type { ExampleRow, MoeData } from '../adapters/types.ts';
import { usedEntries } from './lexicon.ts';
import type { MandarinTerm } from './terms.ts';

export const PHRASE = {
  /** 華語詞至少出現在幾句，其中至少這個比例的句子這樣寫 */
  sentences: 5,
  share: 0.6,
  /** 只寫成一個詞的要多幾句才算：句數少時，常只是每一句剛好都有那個詞（「很困苦」→ 生活） */
  single: 8,
  /** 這些句子至少分屬幾個詞條。同一個詞條的例句常是同一句話換個說法，不能當成通例 */
  owners: 4,
  /** 出現的比例至少是平常的幾倍 */
  lift: 20,
  /** 用得上對應詞條的句子超過這個比例，就是有合適的詞條，不必提示 */
  explained: 0.3,
  /** 連續幾個詞 */
  words: [1, 2, 3, 4],
  /** 華語說法幾個字 */
  chars: [2, 3, 4, 5, 6],
  /** 多一個字的說法句數有它的這個比例，它就只是切下來的一段（「家說」幾乎都是「人家說」） */
  fragment: 0.7,
  /**
   * 少幾個字的說法出現在它的幾倍句子裡、也這樣寫，台語說的就只是那一部分（「要買」→ 買，說的是「買」）。
   * 辭典本來就拿這個詞對應那一部分的，標準放寬到 linked
   */
  partial: { times: 3, share: 0.8, linked: 0.4 },
  /** 這個寫法出現的句子裡，至少這個比例的華語說法是它。「佮」到處都有，不會是「爭執」的意思 */
  specific: 0.04,
} as const;

/** 後面一定還有話的字，停在這裡的片段不完整：「看袂」清楚、「舞甲」…… */
const UNFINISHED = /^[甲的]|[甲袂]$/u;

export interface ExamplePhrase {
  key: string;
  han: string;
  /** 幾句這樣寫 */
  times: number;
  /** 華語詞出現在幾句 */
  sentences: number;
  /** 依序是哪幾個詞條：每個詞在這些句子裡最常用的那一個。對不到詞條的字略過 */
  parts: number[];
  /** 寫法剛好是一個詞目 */
  isEntry: boolean;
  /** 佐證的例句裡最短的一句（第幾句，從 1 起算） */
  example: number;
}

/** 一句例句裡連續的幾個詞；標點隔開的不算連續 */
function runs(han: string, headwords: LongestMatch): Set<string> {
  const out = new Set<string>();
  for (const part of han.split(/[\p{P}\p{S}\p{Z}\s]+/u)) {
    const chars = [...part];
    const keys = chars.map(searchKey);
    const ends: number[] = [];
    for (let at = 0; at < chars.length; ) {
      ends.push(at);
      at += headwords.at(keys, at) || 1;
    }
    ends.push(chars.length);
    for (let from = 0; from < ends.length; from++) {
      for (const n of PHRASE.words) {
        if (from + n < ends.length) out.add(chars.slice(ends[from], ends[from + n]).join(''));
      }
    }
  }
  return out;
}

/** 一句華語翻譯裡連續的幾個字；標點隔開的不算連續 */
function says(mandarin: string): Set<string> {
  const out = new Set<string>();
  const longest = Math.max(...PHRASE.chars) + 1;
  for (const part of mandarinText(mandarin).split(/[^\p{Script=Han}]+/u)) {
    const chars = [...part];
    for (let from = 0; from < chars.length; from++) {
      for (let to = from + 1; to <= Math.min(chars.length, from + longest); to++) {
        out.add(chars.slice(from, to).join(''));
      }
    }
  }
  return out;
}

/** 一個說法裡比它短的每一段 */
function* shorter(key: string): Generator<string> {
  const chars = [...key];
  for (let n = chars.length - 1; n >= 1; n--) {
    for (let from = 0; from + n <= chars.length; from++) yield chars.slice(from, from + n).join('');
  }
}

/** examples 可以只給一部分，供驗證時留下沒看過的句子 */
export function examplePhrases(
  moe: MoeData,
  terms: readonly MandarinTerm[],
  examples: readonly ExampleRow[] = moe.examples,
): ExamplePhrase[] {
  const headwords = new LongestMatch(new Set([...moe.entries.values()].map((e) => searchKey(e.han))));
  const byTerm = Map.groupBy(terms, (t) => t.key);
  const usedIn = new Map(usedEntries(moe, examples));
  const rows = examples.map((example) => ({
    example,
    owner: example.entryId,
    used: usedIn.get(example) ?? new Set<number>(),
    written: runs(example.han, headwords),
    said: says(example.mandarin),
  }));
  /** 華語說法出現在哪幾句；台語寫法出現在幾句 */
  const at = new Map<string, number[]>();
  const usual = new Map<string, number>();
  rows.forEach(({ written, said }, i) => {
    for (const phrase of written) usual.set(phrase, (usual.get(phrase) ?? 0) + 1);
    for (const key of said) {
      const places = at.get(key);
      if (places) places.push(i);
      else at.set(key, [i]);
    }
  });
  /** 華語說法 → 多一個字的說法裡最常見的有幾句 */
  const longer = new Map<string, number>();
  for (const [key, places] of at) {
    const chars = [...key];
    for (const part of [chars.slice(1).join(''), chars.slice(0, -1).join('')]) {
      longer.set(part, Math.max(longer.get(part) ?? 0, places.length));
    }
  }
  const share = (key: string, han: string) => {
    const places = at.get(key) ?? [];
    return places.filter((i) => rows[i]?.written.has(han)).length / places.length;
  };
  const isLinked = (part: string, han: string) =>
    byTerm.get(part)?.some((t) => searchKey(moe.entries.get(t.entryId)?.han ?? '') === searchKey(han));
  const isPartial = (key: string, han: string, own: number) =>
    [...shorter(key)].some(
      (part) =>
        (at.get(part)?.length ?? 0) >= PHRASE.partial.times * (at.get(key)?.length ?? 0) &&
        share(part, han) >= (isLinked(part, han) ? PHRASE.partial.linked : PHRASE.partial.share) * own,
    );

  const order = new Map(moe.examples.map((example, i) => [example, i + 1]));
  const hanOf = (id: number) => searchKey(moe.entries.get(id)?.han ?? '');
  const describe = (han: string, places: readonly number[]) => {
    const keys = [...han].map(searchKey);
    const mostUsed = (word: string) => {
      const uses = new Map<number, number>();
      for (const i of places) {
        for (const id of rows[i]?.used ?? []) if (hanOf(id) === word) uses.set(id, (uses.get(id) ?? 0) + 1);
      }
      return [...uses].sort(([a, x], [b, y]) => y - x || a - b)[0]?.[0];
    };
    const parts: number[] = [];
    let words = 0;
    for (let from = 0; from < keys.length; words++) {
      let step = 1;
      // 最長的那個詞目在這些句子裡沒有用到的，換短一點的（「做代誌」是「做＋代誌」）
      for (const length of headwords.lengths(keys, from)) {
        const id = mostUsed(keys.slice(from, from + length).join(''));
        if (id === undefined) continue;
        if (!parts.includes(id)) parts.push(id);
        step = length;
        break;
      }
      from += step;
    }
    const isEntry = words === 1 && parts.length === 1;
    const written = places.flatMap((i) => {
      const { example, written, used } = rows[i] ?? {};
      return example && written?.has(han) && (!isEntry || used?.has(parts[0] ?? 0)) ? [example] : [];
    });
    const shortest = written.reduce((a, b) => (b.mandarin.length < a.mandarin.length ? b : a));
    return { parts, isEntry, example: order.get(shortest) ?? 0 };
  };

  const out: ExamplePhrase[] = [];
  for (const [key, places] of at) {
    const total = places.length;
    const size = [...key].length;
    if (total < PHRASE.sentences || size < Math.min(...PHRASE.chars) || size > Math.max(...PHRASE.chars))
      continue;
    const known = byTerm.get(key) ?? [];
    if (known.some((t) => t.dialects > 0 || t.kind === 'usage')) continue;
    // 辭典有對應詞條的說法照樣提示；沒有的，切下來的一段不算
    if (known.length === 0 && (longer.get(key) ?? 0) >= PHRASE.fragment * total) continue;
    const direct = known.filter((t) => t.kind !== 'def');
    const explained = places.filter((i) => direct.some((t) => rows[i]?.used.has(t.entryId))).length;
    if (explained >= PHRASE.explained * total) continue;
    const owners = new Map<string, number[]>();
    for (const i of places) {
      const { written = [], owner = 0 } = rows[i] ?? {};
      for (const phrase of written) owners.set(phrase, [...(owners.get(phrase) ?? []), owner]);
    }
    const ranked = [...owners].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1));
    // 說得最完整的：「這件事」幾乎都有「這」，但多半寫的是「這件代誌」
    const [best] = ranked
      .filter(([phrase, from]) => {
        const own = from.length / total;
        if (total < PHRASE.single && headwords.at([...phrase].map(searchKey), 0) === [...phrase].length)
          return false;
        const everywhere = usual.get(phrase) ?? 0;
        if (own < PHRASE.share || own < (PHRASE.lift * everywhere) / rows.length) return false;
        if (from.length < PHRASE.specific * everywhere) return false;
        // 查的詞自己就以「的」開頭的除外
        if (UNFINISHED.test(phrase) && !key.startsWith('的')) return false;
        return new Set(from).size >= PHRASE.owners && !isPartial(key, phrase, own);
      })
      .sort(([a], [b]) => [...b].length - [...a].length);
    if (!best) continue;
    const [han, from] = best;
    out.push({ key, han, times: from.length, sentences: total, ...describe(han, places) });
  }
  // 這樣寫的句子多半是在說長一點的說法：「這件」不是「代誌」，「這件事」才是「這件代誌」
  const times = new Map<string, number>();
  for (const phrase of out) {
    for (const part of shorter(phrase.key)) {
      times.set(part, Math.max(times.get(part) ?? 0, phrase.times));
    }
  }
  return out
    .filter((phrase) => (times.get(phrase.key) ?? 0) < PHRASE.fragment * phrase.times)
    .sort((a, b) => (a.key < b.key ? -1 : 1));
}
