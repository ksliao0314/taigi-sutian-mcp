/**
 * 借音字挑哪個字，除了聲音接近，還有三個規律。只影響候選的順序，不算進聲音的距離。
 * 規格：docs/04-matching.md 第 4 節；常數以 reference/match.py 為準，行為與它一致。
 */
import type { QuerySyllable } from './distance.ts';
import type { Syllable, Tone } from './tl.ts';

/** 對照表裡，華語的聲母、韻母各對到台語的哪些聲母、韻母幾次。由 scripts/lib/lexicon.ts 產生 */
export type SoundCounts = Readonly<Record<string, Readonly<Record<string, number>>>>;
export interface SoundsFile {
  initials: SoundCounts;
  rimes: SoundCounts;
}

/** 對照表裡常見的對應：對數機率乘上這個數 */
const USUAL_SOUND = 0.0175;
/** 華語的聲調和變調後的台語聲調聽起來相同 */
const SAME_TONE = 0.023;
/** 同一個位置就是同一個字 */
export const SAME_CHAR = 0.035;
/** 字數和音節數不同時沒有位置可以比，一律扣這麼多 */
export const OTHER_LENGTH = 0.07;

/** 本調 → 後面還有字時的調 */
const SANDHI: Readonly<Partial<Record<Tone, Tone>>> = { 1: 7, 2: 1, 3: 2, 4: 8, 5: 7, 7: 3, 8: 4 };
/** 台語的調 → 調值最接近的華語聲調：高平、降、低、低、升、中、高（短） */
const HEARD_AS: Readonly<Partial<Record<Tone, readonly number[]>>> = {
  1: [1],
  2: [4],
  3: [3],
  4: [3],
  5: [2],
  7: [3],
  8: [1, 4],
};

export const queryRime = ({ vowel, coda }: Pick<QuerySyllable, 'vowel' | 'coda'>) => vowel + coda;
export const wordRime = ({ vowel, nasal, coda }: Syllable) => vowel + (nasal ? 'nn' : '') + coda;

/** 不重複的值，和每個音節是第幾個值 */
function numbered(values: readonly string[]): { list: string[]; indexes: Uint16Array } {
  const known = new Map<string, number>();
  const indexes = Uint16Array.from(values, (value) => {
    const index = known.get(value) ?? known.size;
    known.set(value, index);
    return index;
  });
  return { list: [...known.keys()], indexes };
}

/** 對到每一個聲母或韻母的對數機率；沒看過的給很低、但不是零的機率 */
function chances(counts: SoundCounts, from: string, list: readonly string[]): Float64Array {
  const row = counts[from] ?? {};
  const total = Object.values(row).reduce((a, b) => a + b, 0);
  return Float64Array.from(list, (to) => Math.log(((row[to] ?? 0) + 0.1) / (total + 2)));
}

export class Likeness {
  readonly #sounds: SoundsFile;
  readonly #initials: ReturnType<typeof numbered>;
  readonly #rimes: ReturnType<typeof numbered>;
  /** 每個音節在詞中（變調）、在詞尾的調 */
  readonly #tones: { inner: Uint8Array; final: Uint8Array };

  constructor(sounds: SoundsFile, syllables: readonly Syllable[]) {
    this.#sounds = sounds;
    this.#initials = numbered(syllables.map((s) => s.initial));
    this.#rimes = numbered(syllables.map(wordRime));
    this.#tones = {
      inner: Uint8Array.from(syllables, ({ tone }) => SANDHI[tone] ?? tone),
      final: Uint8Array.from(syllables, ({ tone }) => tone),
    };
  }

  /** 照華語唸的一個字，與音節總表每個音節有多合乎規律，越大越像 */
  tables(read: QuerySyllable, tone: number): { inner: Float64Array; final: Float64Array } {
    const initial = chances(this.#sounds.initials, read.initial, this.#initials.list);
    const rime = chances(this.#sounds.rimes, queryRime(read), this.#rimes.list);
    const same = Float64Array.from({ length: 10 }, (_, spoken) =>
      HEARD_AS[spoken as Tone]?.includes(tone) ? SAME_TONE : 0,
    );
    const table = (tones: Uint8Array) => {
      const out = new Float64Array(tones.length);
      for (let i = 0; i < out.length; i++) {
        const sound =
          (initial[this.#initials.indexes[i] ?? 0] ?? 0) + (rime[this.#rimes.indexes[i] ?? 0] ?? 0);
        out[i] = USUAL_SOUND * sound + (same[tones[i] ?? 0] ?? 0);
      }
      return out;
    };
    return { inner: table(this.#tones.inner), final: table(this.#tones.final) };
  }
}
