/**
 * 以音找字：整詞比對與多詞切分。
 * 規格：docs/04-matching.md 第 4、5 節；行為與 reference/match.py 一致。
 */
import { baseDistance, type QuerySyllable, toneDistance } from './distance.ts';
import { type Likeness, OTHER_LENGTH, SAME_CHAR } from './likeness.ts';
import { type Syllable, toneless } from './tl.ts';

/** 一個詞的一個讀法 */
export interface Word {
  /** 詞在 owners 裡的位置 */
  owner: number;
  /** 是這個詞的第幾個讀法 */
  reading: number;
  /** 音節總表的序號 */
  syllables: readonly number[];
}

export interface Hit {
  owner: number;
  reading: number;
  /** 每音節的平均距離，不含常用度加分 */
  distance: number;
  /** 排序用，越小越前面 */
  score: number;
}

/** near() 的結果 */
export interface Near {
  owner: number;
  reading: number;
  /** 各音節距離的總和 */
  distance: number;
  /** 音節總表的序號 */
  syllables: ArrayLike<number>;
}

interface Bucket {
  length: number;
  owners: Int32Array;
  readings: Uint8Array;
  /** 每個讀法的音節序號接續排列 */
  syllables: Uint16Array;
  /** 第一個音節 → 以它開頭的讀法；第一次用到 near 時才建 */
  byFirst?: ReadonlyMap<number, readonly number[]>;
  /** 每個音節是哪個字；第一次比對借音字時才建 */
  chars?: Uint32Array;
}

export interface MatchOptions {
  limit: number;
  maxDistance?: number;
  /** 是否也比對音節數差一的詞 */
  allowLengthDifference?: boolean;
  /** 額外加分，例如意思與提示相符 */
  bonus?: ((owner: number) => number) | undefined;
  /** 是否看借音的規律（likeness.ts）。切分時不看：切得越碎，單字越容易剛好合乎規律 */
  useLikeness?: boolean;
  /** 只有 segment 看：一定要切開，不可以整串當成一個詞 */
  mustSplit?: boolean;
}

export const MAX_DISTANCE = 0.6;
const GAP = 1;
const MAX_CHUNK = 4;
const CHUNK_PENALTY = 0.2;

const round = (x: number) => Math.round(x * 1e4) / 1e4;

/** 常用度加分與詞目類型的微調；加進距離就是排序分數 */
export function prior(freq: number, rank: number): number {
  return 0.01 * rank - Math.min(0.3, 0.04 * Math.log2(1 + freq));
}

/** 查詢的每個音節與音節總表的距離，先算好供整詞比對查表 */
export interface PreparedQuery {
  /** 該位置對上詞中的音節、對上詞尾的音節 */
  positions: Position[];
}

interface Tables {
  inner: Float64Array;
  final: Float64Array;
}
interface Position extends Tables {
  /** 照華語唸的字，和它有多合乎借音的規律；拼音、注音沒有 */
  heard: ({ char: string } & Tables) | null;
}

/** 借音字的規律，和每個詞的漢字；只影響順序 */
export interface Preference {
  likeness: Likeness;
  /** 詞的漢字，沒有註記 */
  han(owner: number): string;
}

export class Matcher {
  readonly #syllables: readonly Syllable[];
  readonly #buckets = new Map<number, Bucket>();
  readonly #priors: Float64Array;
  /** 帶調音節的序號 → 去調音節的序號 */
  readonly #tonelessOf: Uint16Array;
  readonly #tonelessForms: Syllable[] = [];
  /** table() 的快取 */
  readonly #tables = new Map<string, Float64Array>();
  readonly #preference: Preference | null;

  constructor(
    syllables: readonly Syllable[],
    words: Iterable<Word>,
    priors: Float64Array,
    preference: Preference | null = null,
  ) {
    this.#preference = preference;
    this.#syllables = syllables;
    this.#priors = priors;

    const known = new Map<string, number>();
    this.#tonelessOf = Uint16Array.from(syllables, (s) => {
      const form = toneless(s);
      const index = known.get(form) ?? this.#tonelessForms.push(s) - 1;
      known.set(form, index);
      return index;
    });

    // 先抄成一欄一個陣列，知道各種音節數有幾個之後再分組：不必為每個讀法留一個物件
    const owners: number[] = [];
    const readings: number[] = [];
    const lengths: number[] = [];
    const sounds: number[] = [];
    const counts = new Map<number, number>();
    for (const { owner, reading, syllables: ids } of words) {
      owners.push(owner);
      readings.push(reading);
      lengths.push(ids.length);
      for (const id of ids) sounds.push(id);
      counts.set(ids.length, (counts.get(ids.length) ?? 0) + 1);
    }
    for (const [length, count] of counts) {
      this.#buckets.set(length, {
        length,
        owners: new Int32Array(count),
        readings: new Uint8Array(count),
        syllables: new Uint16Array(count * length),
      });
      counts.set(length, 0);
    }
    let at = 0;
    lengths.forEach((length, i) => {
      const w = counts.get(length) ?? 0;
      const bucket = this.#buckets.get(length);
      if (!bucket) return;
      bucket.owners[w] = owners[i] ?? 0;
      bucket.readings[w] = readings[i] ?? 0;
      for (let k = 0; k < length; k++) bucket.syllables[w * length + k] = sounds[at + k] ?? 0;
      at += length;
      counts.set(length, w + 1);
    });
  }

  /** query：每個音節一組可能的讀法。mandarin：是否為華語諧音字。 */
  prepare(query: readonly (readonly QuerySyllable[])[], mandarin: boolean): PreparedQuery {
    const positions = query.map((options) => {
      const base = options.map((q) => this.#tonelessForms.map((t) => baseDistance(q, t, mandarin)));
      const table = (final: boolean) =>
        Float64Array.from(this.#syllables, (t, i) => {
          let best = Number.POSITIVE_INFINITY;
          options.forEach((q, k) => {
            const d = (base[k]?.[this.#tonelessOf[i] ?? 0] ?? 0) + toneDistance(q.tone, t, final);
            if (d < best) best = d;
          });
          return best;
        });
      const final = table(true);
      const [first] = options;
      const heard =
        first?.heard && this.#preference
          ? { char: first.heard.char, ...this.#preference.likeness.tables(first, first.heard.tone) }
          : null;
      return { heard, final, inner: options.some((q) => q.tone !== null) ? table(false) : final };
    });
    return { positions };
  }

  /** 把 [from, to) 的音節當成一個詞去比對。 */
  match(query: PreparedQuery, options: MatchOptions, from = 0, to = query.positions.length): Hit[] {
    const {
      limit,
      maxDistance = MAX_DISTANCE,
      allowLengthDifference = true,
      useLikeness = true,
      bonus,
    } = options;
    const best = new Map<number, Hit>();
    const positions = query.positions.slice(from, to);
    const n = positions.length;
    const preference = useLikeness && positions.some((p) => p.heard) ? this.#preference : null;
    const lengths = allowLengthDifference && n >= 2 ? [n, n - 1, n + 1] : [n];
    for (const length of lengths) {
      const bucket = this.#buckets.get(length);
      if (!bucket) continue;
      const total = length === n ? sameLength(positions, bucket) : aligned(positions, bucket);
      const divisor = Math.max(n, length);
      const usual = preference && length === n ? usualness(positions, bucket, preference.han) : null;
      for (let w = 0; w < total.length; w++) {
        const distance = (total[w] ?? 0) / divisor;
        if (distance > maxDistance) continue;
        const owner = bucket.owners[w] ?? 0;
        let score = distance + (this.#priors[owner] ?? 0) - (bonus?.(owner) ?? 0);
        if (usual) score -= (usual[w] ?? 0) / n;
        else if (preference) score += OTHER_LENGTH;
        const earlier = best.get(owner);
        if (!earlier || score < earlier.score) {
          best.set(owner, { owner, reading: bucket.readings[w] ?? 0, distance, score });
        }
      }
    }
    return [...best.values()]
      .map((h) => ({ ...h, distance: round(h.distance), score: round(h.score) }))
      .sort((a, b) => a.score - b.score || a.owner - b.owner)
      .slice(0, limit);
  }

  /** 一個漢字讀音（沒有聲調）與音節總表每個音節的距離。讀音只有幾百種，算過的留著。 */
  table(reading: QuerySyllable): Float64Array {
    const { initial, vowel, nasal, coda, penalty } = reading;
    const key = [initial, vowel, nasal, coda, penalty].join();
    let table = this.#tables.get(key);
    if (!table) {
      const base = this.#tonelessForms.map((form) => baseDistance({ ...reading, tone: null }, form, true));
      table = Float64Array.from(this.#tonelessOf, (form) => base[form] ?? 0);
      this.#tables.set(key, table);
    }
    return table;
  }

  /**
   * 音節數相同、距離總和不超過 limit 的全部讀法，不排序。
   * 先看第一個音節再往下比，適合大量的短查詢。tables：每個位置與音節總表的距離，來自 table。
   */
  near(tables: readonly Float64Array[], limit: number): Near[] {
    const length = tables.length;
    const bucket = this.#buckets.get(length);
    const [head] = tables;
    if (!bucket || !head) return [];
    const out: Near[] = [];
    bucket.byFirst ??= groupByFirst(bucket);
    for (const [first, words] of bucket.byFirst) {
      const start = head[first] ?? Number.POSITIVE_INFINITY;
      if (start > limit) continue;
      for (const w of words) {
        const at = w * length;
        let distance = start;
        for (let i = 1; i < length && distance <= limit; i++) {
          distance += tables[i]?.[bucket.syllables[at + i] ?? 0] ?? 0;
        }
        if (distance > limit) continue;
        const syllables = bucket.syllables.subarray(at, at + length);
        out.push({ owner: bucket.owners[w] ?? 0, reading: bucket.readings[w] ?? 0, distance, syllables });
      }
    }
    return out;
  }

  /** 把整串音節切成數個詞，使總代價最小；每段回多個候選。切不出來回 null。 */
  segment(query: PreparedQuery, options: MatchOptions): { syllables: number; hits: Hit[] }[] | null {
    const n = query.positions.length;
    const cost = [0, ...Array<number>(n).fill(Number.POSITIVE_INFINITY)];
    const back: { from: number; hits: Hit[] }[] = [];
    for (let from = 0; from < n; from++) {
      const sofar = cost[from] ?? Number.POSITIVE_INFINITY;
      if (sofar === Number.POSITIVE_INFINITY) continue;
      for (let to = from + 1; to <= Math.min(n, from + MAX_CHUNK); to++) {
        if (options.mustSplit && to - from === n) continue;
        const hits = this.match(
          query,
          { ...options, allowLengthDifference: false, useLikeness: false },
          from,
          to,
        );
        const [first] = hits;
        if (!first) continue;
        const total = sofar + first.score * (to - from) + CHUNK_PENALTY;
        if (total < (cost[to] ?? 0)) {
          cost[to] = total;
          back[to] = { from, hits };
        }
      }
    }
    const chunks: { syllables: number; hits: Hit[] }[] = [];
    for (let to = n; to > 0; ) {
      const step = back[to];
      if (!step) return null;
      chunks.unshift({ syllables: to - step.from, hits: step.hits });
      to = step.from;
    }
    return chunks;
  }
}

function groupByFirst({ length, owners, syllables }: Bucket): Map<number, number[]> {
  const groups = new Map<number, number[]>();
  for (let w = 0; w < owners.length; w++) {
    const first = syllables[w * length] ?? 0;
    const group = groups.get(first);
    if (group) group.push(w);
    else groups.set(first, [w]);
  }
  return groups;
}

/** 每個讀法的各個位置是哪個字；字數和音節數不同時是 0 */
function charCodes({ length, owners }: Bucket, han: (owner: number) => string): Uint32Array {
  const codes = new Uint32Array(owners.length * length);
  owners.forEach((owner, w) => {
    const chars = [...han(owner)];
    if (chars.length !== length) return;
    chars.forEach((char, i) => {
      codes[w * length + i] = char.codePointAt(0) ?? 0;
    });
  });
  return codes;
}

/** 音節數相同的每個讀法有多合乎借音的規律：各位置查表相加，同一個字再加分 */
function usualness(positions: readonly Position[], bucket: Bucket, han: Preference['han']): Float64Array {
  const total = sameLength(
    positions.map((p) => p.heard),
    bucket,
  );
  bucket.chars ??= charCodes(bucket, han);
  const { length, chars } = bucket;
  positions.forEach(({ heard }, i) => {
    if (!heard) return;
    const code = heard.char.codePointAt(0);
    for (let w = 0, at = i; w < total.length; w++, at += length) {
      if (chars[at] === code) total[w] = (total[w] ?? 0) + SAME_CHAR;
    }
  });
  return total;
}

/** 音節數相同：逐音節查表相加；沒有表的位置不算 */
function sameLength(
  positions: readonly (Tables | null)[],
  { length, owners, syllables }: Bucket,
): Float64Array {
  const total = new Float64Array(owners.length);
  positions.forEach((tables, i) => {
    if (!tables) return;
    const table = i === length - 1 ? tables.final : tables.inner;
    for (let w = 0, at = i; w < total.length; w++, at += length) {
      total[w] = (total[w] ?? 0) + (table[syllables[at] ?? 0] ?? 0);
    }
  });
  return total;
}

/** 音節數不同：編輯距離，插入或刪除一個音節的代價是 1 */
function aligned(positions: readonly Tables[], { length, owners, syllables }: Bucket): Float64Array {
  const total = new Float64Array(owners.length);
  let previous = new Float64Array(length + 1);
  let current = new Float64Array(length + 1);
  for (let w = 0; w < total.length; w++) {
    for (let j = 0; j <= length; j++) previous[j] = j * GAP;
    positions.forEach(({ inner, final }, i) => {
      current[0] = (i + 1) * GAP;
      for (let j = 1; j <= length; j++) {
        const table = j === length ? final : inner;
        const same = (previous[j - 1] ?? 0) + (table[syllables[w * length + j - 1] ?? 0] ?? 0);
        current[j] = Math.min(same, (previous[j] ?? 0) + GAP, (current[j - 1] ?? 0) + GAP);
      }
      [previous, current] = [current, previous];
    });
    total[w] = previous[length] ?? 0;
  }
  return total;
}
