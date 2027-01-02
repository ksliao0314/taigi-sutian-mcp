/**
 * 以音找字：整詞比對與多詞切分。
 * 規格：docs/04-matching.md 第 4、5 節；行為與 reference/match.py 一致。
 */
import {
  initialDistance,
  initialDropped,
  type QuerySyllable,
  rimeDistance,
  toneDistance,
} from './distance.ts';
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
  /** 依第一個音節分組的讀法；第一次用到 near 時才建 */
  byFirst?: Groups;
  /** 每個音節是哪個字；第一次比對借音字時才建 */
  chars?: Uint32Array;
}

/**
 * 第 g 組的讀法是 words[starts[g]] 到 words[starts[g + 1] - 1]，第一個音節相同。
 * near 不看聲調，所以這裡記的都是去調音節的序號：firsts[g] 是那一組的第一個音節，forms 是每個讀法的每個音節
 */
interface Groups {
  firsts: Uint16Array;
  starts: Uint32Array;
  words: Uint32Array;
  forms: Uint16Array;
}

export interface MatchOptions {
  limit: number;
  maxDistance?: number;
  /** 是否也比對音節數差一的詞 */
  allowLengthDifference?: boolean;
  /** 額外加分，例如意思與提示相符。from：這一段從第幾個音節開始 */
  bonus?: ((owner: number, from: number) => number) | undefined;
  /** 是否看借音的規律（likeness.ts）。切分時不看：切得越碎，單字越容易剛好合乎規律 */
  useLikeness?: boolean;
  /** 只有 segment 看：一定要切開，不可以整串當成一個詞 */
  mustSplit?: boolean;
  /** 只有 segment 看：切開的詞排在一起像不像一句話。沒有給就只看聲音 */
  wording?: Wording;
}

/** 一串詞像不像一句話，都是機率的對數 */
export interface Wording {
  /** 這個詞有多少見：常用的小，少見的大 */
  rarity(owner: number): number;
  /** 左右兩個詞接在一起，比照巧合多幾倍 */
  joined(left: number, right: number): number;
}

export const MAX_DISTANCE = 0.6;
/** near()：夠近的組不到全部的幾分之一才記下來 */
const OPENINGS_WORTH_KEEPING = 4;
/** 成音節的 m，沒有聲母：用來問一個讀法會不會遇到聲母不算的情形 */
const SYLLABIC_M = { initial: '', vowel: 'm', nasal: false, coda: '' } as const;
const GAP = 1;
/** 切分時一段最多幾個音節 */
export const MAX_CHUNK = 4;
const CHUNK_PENALTY = 0.2;
/** 看詞的常用程度與相鄰的詞時（docs/04-matching.md 第 5 節）：每段留幾個候選來搭配，聲音、切一段、相鄰、意思相符各算幾分 */
const WORDING = { hits: 10, distance: 30, chunk: 1.5, joined: 1.2, bonus: 20 };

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

/** 切分時的一段：某一個候選，和最好的前一段 */
interface Piece {
  from: number;
  hit: Hit;
  /** 這一段自己的代價 */
  own: number;
  /** 從頭到這一段的總代價 */
  cost: number;
  previous: Piece | null;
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
  /** 去調音節的聲母、韻母各是第幾種；距離分開算，每種只算一次 */
  readonly #initials: { list: string[]; of: Uint16Array };
  readonly #rimes: { list: Syllable[]; of: Uint16Array };
  /** table() 的快取：一個讀音與每個去調音節的距離 */
  readonly #tables = new Map<string, Float64Array>();
  /** near() 的快取：一張距離表當第一個字時，各種音節數裡第一個音節夠近的組。表沒人用了就跟著消失 */
  readonly #openings = new WeakMap<Float64Array, Map<number, { limit: number; groups: Uint16Array }>>();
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

    const initials = new Map<string, number>();
    const rimes = new Map<string, number>();
    const rimeList: Syllable[] = [];
    this.#initials = {
      list: [],
      of: Uint16Array.from(this.#tonelessForms, ({ initial }) => {
        const index = initials.get(initial) ?? initials.size;
        initials.set(initial, index);
        return index;
      }),
    };
    this.#initials.list = [...initials.keys()];
    this.#rimes = {
      list: rimeList,
      of: Uint16Array.from(this.#tonelessForms, (form) => {
        const key = `${form.vowel} ${form.nasal} ${form.coda}`;
        const index = rimes.get(key) ?? rimeList.push(form) - 1;
        rimes.set(key, index);
        return index;
      }),
    };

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

  /** 一個讀法（不看聲調）與每個去調音節的距離。算式與 distance.ts 的 baseDistance 相同 */
  #base(q: QuerySyllable, mandarin: boolean): Float64Array {
    const forms = this.#tonelessForms;
    const initials = this.#initials.list.map((t) => initialDistance(q.initial, t, mandarin));
    const rimes = this.#rimes.list.map((t) => rimeDistance(q, t, mandarin));
    const out = new Float64Array(forms.length);
    for (let f = 0; f < out.length; f++) {
      out[f] = (initials[this.#initials.of[f] ?? 0] ?? 0) + (rimes[this.#rimes.of[f] ?? 0] ?? 0) + q.penalty;
    }
    // 聲母不算的情形很少（「母」對 m̄），查詢這一邊符合才逐個音節看
    if (initialDropped(q, SYLLABIC_M)) {
      forms.forEach((form, f) => {
        if (initialDropped(q, form)) out[f] = (rimes[this.#rimes.of[f] ?? 0] ?? 0) + q.penalty;
      });
    }
    return out;
  }

  /** 每個去調音節取幾個讀法之中最近的。只有一個讀法時就是它本身，不另外複製，拿到的人不可以改 */
  #merge(bases: readonly Float64Array[]): Float64Array | null {
    const [first, ...others] = bases;
    if (!first || others.length === 0) return first ?? null;
    const nearest = first.slice();
    for (const other of others) {
      for (let f = 0; f < nearest.length; f++) {
        const d = other[f] ?? Number.POSITIVE_INFINITY;
        if (d < (nearest[f] ?? 0)) nearest[f] = d;
      }
    }
    return nearest;
  }

  /** 每個去調音節取幾個讀法之中最近的，再照音節總表排開 */
  #nearest(bases: readonly Float64Array[]): Float64Array {
    const forms = this.#tonelessOf;
    const table = new Float64Array(forms.length);
    const nearest = this.#merge(bases);
    if (!nearest) return table.fill(Number.POSITIVE_INFINITY);
    for (let i = 0; i < table.length; i++) table[i] = nearest[forms[i] ?? 0] ?? 0;
    return table;
  }

  /** query：每個音節一組可能的讀法。mandarin：是否為華語諧音字。 */
  prepare(query: readonly (readonly QuerySyllable[])[], mandarin: boolean): PreparedQuery {
    const syllables = this.#syllables;
    const tonelessOf = this.#tonelessOf;
    const positions = query.map((options) => {
      const base = options.map((q) => this.#base(q, mandarin));
      const toned = options.some((q) => q.tone !== null);
      const table = (final: boolean) => {
        const out = new Float64Array(syllables.length);
        for (let i = 0; i < out.length; i++) {
          const form = tonelessOf[i] ?? 0;
          let best = Number.POSITIVE_INFINITY;
          for (let k = 0; k < options.length; k++) {
            let d = base[k]?.[form] ?? 0;
            const tone = options[k]?.tone ?? null;
            if (tone !== null) d += toneDistance(tone, syllables[i] as Syllable, final);
            if (d < best) best = d;
          }
          out[i] = best;
        }
        return out;
      };
      // 都沒有標調（照華語唸的字都是）就不必看聲調，詞中與詞尾是同一張表
      const final = toned ? table(true) : this.#nearest(base);
      const [first] = options;
      const heard =
        first?.heard && this.#preference
          ? { char: first.heard.char, ...this.#preference.likeness.tables(first, first.heard.tone) }
          : null;
      return { heard, final, inner: toned ? table(false) : final };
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
      const divisor = Math.max(n, length);
      // 總和超過這條線的一定超過 maxDistance，不必算完。線放寬一點點，剛好在門檻上的仍照下面的算式判斷
      const giveUp = maxDistance * divisor * (1 + 1e-9);
      const total = length === n ? sameLength(positions, bucket, giveUp) : aligned(positions, bucket, giveUp);
      const usual = preference && length === n ? usualness(positions, bucket, preference.han) : null;
      for (let w = 0; w < total.length; w++) {
        const sum = total[w] ?? 0;
        if (sum > giveUp) continue;
        const distance = sum / divisor;
        if (distance > maxDistance) continue;
        const owner = bucket.owners[w] ?? 0;
        let score = distance + (this.#priors[owner] ?? 0) - (bonus?.(owner, from) ?? 0);
        if (usual) score -= usual(w) / n;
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

  /**
   * 一個漢字的幾個讀音（沒有聲調）與每個去調音節的距離，每個音節取最近的那個讀音。沒有讀音時是 null。
   * 讀音只有幾百種，各自的距離算過就留著；只有一個讀音的字直接用留著的那一份，所以回傳的表不可以改。
   */
  table(readings: readonly QuerySyllable[]): Float64Array | null {
    return this.#merge(
      readings.map((reading) => {
        const { initial, vowel, nasal, coda, penalty } = reading;
        const key = `${initial},${vowel},${nasal},${coda},${penalty}`;
        let base = this.#tables.get(key);
        if (!base) {
          base = this.#base({ ...reading, tone: null }, true);
          this.#tables.set(key, base);
        }
        return base;
      }),
    );
  }

  /**
   * 音節數相同、距離總和不超過 limit 的全部讀法，不排序。
   * 先看第一個音節再往下比，適合大量的短查詢。tables：每個位置與每個去調音節的距離，來自 table。
   */
  near(tables: readonly Float64Array[], limit: number): Near[] {
    const length = tables.length;
    const bucket = this.#buckets.get(length);
    const [head, second] = tables;
    if (!bucket || !head) return [];
    const out: Near[] = [];
    bucket.byFirst ??= groupByFirst(bucket, this.#tonelessOf);
    const { firsts, starts, words, forms } = bucket.byFirst;
    for (const g of this.#opening(head, bucket.byFirst, length, limit)) {
      const start = head[firsts[g] ?? 0] ?? Number.POSITIVE_INFINITY;
      if (start > limit) continue;
      for (let x = starts[g] ?? 0, end = starts[g + 1] ?? 0; x < end; x++) {
        const w = words[x] ?? 0;
        const at = w * length;
        // 絕大部分在第二個音節就太遠了，先看它，不進迴圈
        let distance = start + (second?.[forms[at + 1] ?? 0] ?? 0);
        if (distance > limit) continue;
        for (let i = 2; i < length && distance <= limit; i++) {
          distance += tables[i]?.[forms[at + i] ?? 0] ?? 0;
        }
        if (distance > limit) continue;
        const syllables = bucket.syllables.subarray(at, at + length);
        out.push({ owner: bucket.owners[w] ?? 0, reading: bucket.readings[w] ?? 0, distance, syllables });
      }
    }
    return out;
  }

  /**
   * 第一個音節的距離不超過 limit 的組，照原本的順序。同一個字會拿來比很多次，每次只有少數幾組夠近，
   * 所以記下來；記的是到目前為止最寬的 limit，比它嚴的直接用（呼叫端再濾一次），比它寬的重算。
   */
  #opening(head: Float64Array, { firsts }: Groups, length: number, limit: number): Uint16Array {
    let known = this.#openings.get(head);
    const cached = known?.get(length);
    if (cached && limit <= cached.limit) return cached.groups;
    const close: number[] = [];
    for (let g = 0; g < firsts.length; g++) {
      if ((head[firsts[g] ?? 0] ?? Number.POSITIVE_INFINITY) <= limit) close.push(g);
    }
    const groups = Uint16Array.from(close);
    // limit 寬到大部分的組都算近時，記下來也省不了多少，還佔記憶體
    if (groups.length * OPENINGS_WORTH_KEEPING <= firsts.length) {
      if (!known) {
        known = new Map();
        this.#openings.set(head, known);
      }
      known.set(length, { limit, groups });
    }
    return groups;
  }

  /** 把整串音節切成數個詞，使總代價最小；每段回多個候選。切不出來回 null。 */
  segment(query: PreparedQuery, options: MatchOptions): { syllables: number; hits: Hit[] }[] | null {
    if (options.wording) return this.#segmentWording(query, options, options.wording);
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

  /**
   * 切分時也看詞有多常用、相鄰的兩個詞接不接得起來：光看聲音，每一串都切得成同音的單字（「足感心」切成「就＋敢＋心」）。
   * 每一段留幾個候選互相搭配，取總代價最小的一條；各段的候選再照「換成它以後的代價」排。
   */
  #segmentWording(
    query: PreparedQuery,
    { limit, mustSplit = false, ...options }: MatchOptions,
    { rarity, joined }: Wording,
  ): { syllables: number; hits: Hit[] }[] | null {
    const n = query.positions.length;
    const joins = (left: number, right: number) => WORDING.joined * joined(left, right);
    const endingAt: Piece[][] = Array.from({ length: n + 1 }, () => []);
    for (let to = 1; to <= n; to++) {
      for (let from = Math.max(0, to - MAX_CHUNK); from < to; from++) {
        if ((mustSplit && to - from === n) || (from > 0 && endingAt[from]?.length === 0)) continue;
        const wanted = { ...options, limit: Math.max(limit, WORDING.hits) };
        const only = { ...wanted, allowLengthDifference: false, useLikeness: false };
        for (const hit of this.match(query, only, from, to)) {
          const sound =
            WORDING.distance * hit.distance - WORDING.bonus * (options.bonus?.(hit.owner, from) ?? 0);
          const own = sound * (to - from) + rarity(hit.owner) + WORDING.chunk;
          const piece: Piece = { from, hit, own, cost: own, previous: null };
          for (const before of endingAt[from] ?? []) {
            const cost = before.cost + own - joins(before.hit.owner, hit.owner);
            if (piece.previous === null || cost < piece.cost)
              Object.assign(piece, { cost, previous: before });
          }
          endingAt[to]?.push(piece);
        }
      }
    }
    const last = lowest(endingAt[n] ?? [], (piece) => piece.cost)[0];
    if (!last) return null;
    const path: Piece[] = [];
    for (let piece: Piece | null = last; piece; piece = piece.previous) path.unshift(piece);
    return path.map(({ from }, i) => {
      const [left, right] = [path[i - 1]?.hit.owner, path[i + 1]?.hit.owner];
      const to = path[i + 1]?.from ?? n;
      const same = (endingAt[to] ?? []).filter((piece) => piece.from === from);
      const fits = lowest(same, ({ hit: { owner }, own }) => {
        const before = left === undefined ? 0 : joins(left, owner);
        return own - before - (right === undefined ? 0 : joins(owner, right));
      });
      return { syllables: to - from, hits: fits.slice(0, limit).map(({ hit }) => hit) };
    });
  }
}

/** 照代價由小到大排；相同的照原本的順序 */
function lowest(pieces: readonly Piece[], costOf: (piece: Piece) => number): Piece[] {
  return pieces
    .map((piece) => ({ piece, cost: costOf(piece) }))
    .sort((a, b) => a.cost - b.cost)
    .map(({ piece }) => piece);
}

/** 組的順序是第一個音節第一次出現的順序，組內照讀法的順序：near 的結果順序靠它 */
function groupByFirst({ length, owners, syllables }: Bucket, tonelessOf: Uint16Array): Groups {
  const groups = new Map<number, number[]>();
  for (let w = 0; w < owners.length; w++) {
    const first = syllables[w * length] ?? 0;
    const group = groups.get(first);
    if (group) group.push(w);
    else groups.set(first, [w]);
  }
  const starts = new Uint32Array(groups.size + 1);
  const words = new Uint32Array(owners.length);
  let g = 0;
  let at = 0;
  for (const group of groups.values()) {
    words.set(group, at);
    at += group.length;
    starts[++g] = at;
  }
  // 分組仍然照帶調的第一個音節，結果的順序才和逐一比對時一樣
  const form = (syllable: number) => tonelessOf[syllable] ?? 0;
  return { firsts: Uint16Array.from(groups.keys(), form), starts, words, forms: syllables.map(form) };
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

/**
 * 音節數相同的讀法有多合乎借音的規律：各位置查表相加，同一個字再加分。
 * 只有距離夠近的讀法用得到，所以回傳一個函式，問到哪個算哪個。
 */
function usualness(
  positions: readonly Position[],
  bucket: Bucket,
  han: Preference['han'],
): (w: number) => number {
  bucket.chars ??= charCodes(bucket, han);
  const { length, chars, syllables } = bucket;
  const heard = positions.flatMap(({ heard: tables }, i) =>
    tables
      ? [
          {
            at: i,
            table: i === length - 1 ? tables.final : tables.inner,
            code: tables.char.codePointAt(0) ?? -1,
          },
        ]
      : [],
  );
  return (w) => {
    const start = w * length;
    let total = 0;
    for (const { at, table } of heard) total += table[syllables[start + at] ?? 0] ?? 0;
    for (const { at, code } of heard) if (chars[start + at] === code) total += SAME_CHAR;
    return total;
  };
}

/**
 * 音節數相同：逐音節查表相加。加到一半就超過 giveUp 的不再往下加，留下的數字只保證大於 giveUp。
 * 能這樣做是因為表裡的距離都不是負數（音節距離、聲調距離、讀音的扣分都是 0 以上），只會越加越多。
 */
function sameLength(
  positions: readonly Tables[],
  { length, owners, syllables }: Bucket,
  giveUp: number,
): Float64Array {
  const total = new Float64Array(owners.length);
  const tables = positions.map((tables, i) => (i === length - 1 ? tables.final : tables.inner));
  const [first] = tables;
  if (!first) return total;
  for (let w = 0, at = 0; w < total.length; w++, at += length) {
    let sum = first[syllables[at] ?? 0] ?? 0;
    for (let i = 1; i < length && sum <= giveUp; i++) sum += tables[i]?.[syllables[at + i] ?? 0] ?? 0;
    total[w] = sum;
  }
  return total;
}

/**
 * 音節數差一：編輯距離，插入或刪除一個音節的代價是 1。
 * 距離一定超過 giveUp 的不算，留下的數字只保證大於 giveUp。
 */
function aligned(
  positions: readonly Tables[],
  { length, owners, syllables }: Bucket,
  giveUp: number,
): Float64Array {
  const n = positions.length;
  const total = new Float64Array(owners.length);
  const inner = positions.map((tables) => tables.inner);
  const final = positions.map((tables) => tables.final);
  /** 查詢的第 i 個音節對上詞的第 j 個音節（都從 0 起算）用哪一張表 */
  const tableOf = (i: number, j: number) => (j === length - 1 ? final[i] : inner[i]);
  // 只差一個音節時，空一格的對法之外至少要空三格（代價 3）。門檻低於 3 的時候，
  // 只有空一格的對法過得了：每個位置只可能對上同一格或隔壁那一格，取小的相加就是下限
  const shorter = Math.min(n, length);
  const bound = Math.abs(n - length) === 1 && giveUp < 3 * GAP;
  const straight = Array.from({ length: shorter }, (_, k) => tableOf(k, k));
  const shifted = Array.from({ length: shorter }, (_, k) =>
    length > n ? tableOf(k, k + 1) : tableOf(k + 1, k),
  );
  const step = length > n ? 1 : 0;
  let previous = new Float64Array(length + 1);
  let current = new Float64Array(length + 1);
  for (let w = 0, at = 0; w < total.length; w++, at += length) {
    if (bound) {
      let least = GAP;
      for (let k = 0; k < shorter && least <= giveUp; k++) {
        const here = straight[k]?.[syllables[at + k] ?? 0] ?? 0;
        const there = shifted[k]?.[syllables[at + k + step] ?? 0] ?? 0;
        least += Math.min(here, there);
      }
      if (least > giveUp) {
        total[w] = least;
        continue;
      }
    }
    for (let j = 0; j <= length; j++) previous[j] = j * GAP;
    for (let i = 0; i < n; i++) {
      const within = inner[i];
      const last = final[i];
      current[0] = (i + 1) * GAP;
      for (let j = 1; j <= length; j++) {
        const table = j === length ? last : within;
        const same = (previous[j - 1] ?? 0) + (table?.[syllables[at + j - 1] ?? 0] ?? 0);
        current[j] = Math.min(same, (previous[j] ?? 0) + GAP, (current[j - 1] ?? 0) + GAP);
      }
      const swap = previous;
      previous = current;
      current = swap;
    }
    total[w] = previous[length] ?? 0;
  }
  return total;
}
