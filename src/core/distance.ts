/**
 * 音節距離與代價表。規格：docs/04-matching.md 第 2 節；常數以 reference/match.py 為準。
 */
import type { Syllable, Tone } from './tl.ts';

/** 查詢端的一個音節讀法 */
export interface QuerySyllable {
  readonly initial: string;
  readonly vowel: string;
  readonly nasal: boolean;
  readonly coda: string;
  /** null 表示使用者沒有標調 */
  readonly tone: Tone | null;
  /** 備選讀法的小加價 */
  readonly penalty: number;
  /** 照華語唸這個字的讀法才有，每個字只放在第一個讀法：哪個字、華語的聲調（輕聲是 0） */
  readonly heard?: { readonly char: string; readonly tone: number };
}

type CostTable = ReadonlyMap<string, ReadonlyMap<string, number>>;

function symmetric(pairs: readonly (readonly [string, string, number])[], base?: CostTable): CostTable {
  const table = new Map([...(base ?? [])].map(([a, row]) => [a, new Map(row)]));
  const set = (a: string, b: string, cost: number) => {
    const row = table.get(a) ?? new Map<string, number>();
    table.set(a, row.set(b, cost));
  };
  for (const [a, b, cost] of pairs) {
    set(a, b, cost);
    set(b, a, cost);
  }
  return table;
}

const INITIAL_COST = symmetric([
  ['p', 'ph', 0.3],
  ['t', 'th', 0.3],
  ['k', 'kh', 0.3],
  ['ts', 'tsh', 0.3],
  ['p', 'b', 0.4],
  ['k', 'g', 0.4],
  ['ph', 'b', 0.6],
  ['kh', 'g', 0.6],
  ['b', 'm', 0.25],
  ['l', 'n', 0.25],
  ['g', 'ng', 0.25],
  ['j', 'l', 0.25],
  ['j', 'g', 0.5],
  ['j', 'ts', 0.6],
  ['j', 's', 0.7],
  ['j', '', 0.6],
  ['ts', 's', 0.5],
  ['tsh', 's', 0.5],
  ['l', 't', 0.6],
  ['h', '', 0.5],
  ['g', '', 0.5],
  ['ng', '', 0.5],
  ['b', '', 0.6],
  ['h', 'kh', 0.6],
  ['h', 'k', 0.8],
  ['h', 'p', 0.7],
  ['h', 'ph', 0.7],
  ['ts', 'k', 0.7],
  ['tsh', 'kh', 0.7],
  ['s', 'h', 0.7],
]);
/** 諧音字模式：華語沒有濁音 b、g，也沒有 ng 聲母，放寬這幾組 */
const INITIAL_COST_MANDARIN = symmetric(
  [
    ['b', 'm', 0.15],
    ['g', '', 0.2],
    ['ng', '', 0.2],
    ['b', '', 0.35],
    ['j', 'l', 0.2],
    ['j', '', 0.4],
  ],
  INITIAL_COST,
);

const VOWEL_COST = symmetric([
  ['o', 'oo', 0.15],
  ['u', 'oo', 0.3],
  ['o', 'u', 0.45],
  ['e', 'ue', 0.35],
  ['ue', 'ui', 0.35],
  ['e', 'i', 0.45],
  ['a', 'ia', 0.45],
  ['a', 'ua', 0.45],
  ['ai', 'e', 0.5],
  ['au', 'o', 0.5],
  ['au', 'oo', 0.45],
  ['io', 'iu', 0.4],
  ['io', 'iau', 0.45],
  ['io', 'o', 0.45],
  ['iu', 'u', 0.45],
  ['ui', 'u', 0.45],
  ['ui', 'i', 0.5],
  ['ua', 'o', 0.5],
  ['i', 'u', 0.5],
  ['ia', 'e', 0.45],
  ['ua', 'ue', 0.5],
  ['uai', 'ue', 0.5],
  ['uai', 'ai', 0.4],
  ['iau', 'au', 0.4],
  ['ia', 'i', 0.5],
  ['ua', 'u', 0.5],
  ['ue', 'u', 0.5],
  ['io', 'oo', 0.5],
  ['ai', 'a', 0.5],
  ['au', 'a', 0.5],
  ['e', 'a', 0.7],
  ['o', 'a', 0.7],
  ['oo', 'a', 0.7],
]);

const isStop = (coda: string) => coda === 'p' || coda === 't' || coda === 'k' || coda === 'h';
const isNasalCoda = (coda: string) => coda === 'm' || coda === 'n' || coda === 'ng';

function vowelCost(a: string, b: string): number {
  if (a === b) return 0;
  return VOWEL_COST.get(a)?.get(b) ?? ([...a].some((letter) => b.includes(letter)) ? 0.6 : 1);
}

function codaCost(q: string, t: string, mandarin: boolean): number {
  if (q === t) return 0;
  if (isStop(q) && isStop(t)) return 0.25;
  if (isNasalCoda(q) && isNasalCoda(t)) return mandarin && q !== 'ng' && t !== 'ng' ? 0.1 : 0.25;
  if (q === '' || t === '') {
    const other = q || t;
    if (!isStop(other)) return 0.6;
    // 華語沒有入聲尾，無從表示
    if (mandarin) return 0.1;
    return other === 'h' ? 0.15 : 0.35;
  }
  return 0.8;
}

/** 聲母的代價 */
export function initialDistance(q: string, t: string, mandarin: boolean): number {
  if (q === t) return 0;
  return (mandarin ? INITIAL_COST_MANDARIN : INITIAL_COST).get(q)?.get(t) ?? 1;
}

/** m̄ ≈ 母 mu：韻母這樣對上、詞又沒有聲母時，聲母不算 */
export function initialDropped(q: QuerySyllable, t: Rime & Pick<Syllable, 'initial'>): boolean {
  return (
    t.vowel === 'm' &&
    t.initial === '' &&
    (q.initial === 'm' || q.initial === 'b') &&
    (q.vowel === 'u' || q.vowel === 'oo' || q.vowel === 'o') &&
    q.coda === ''
  );
}

type Rime = Pick<Syllable, 'vowel' | 'nasal' | 'coda'>;

/** 韻母的代價，只看母音、鼻化與韻尾 */
export function rimeDistance(q: QuerySyllable, t: Rime, mandarin: boolean): number {
  if (t.vowel === 'm' || t.vowel === 'ng') {
    if (q.vowel === t.vowel && q.coda === t.coda) return 0;
    // thng ≈ 湯 tang、疼 teng
    if (t.vowel === 'ng' && (q.coda === 'ng' || q.coda === 'n')) return 0.3;
    // m̄ ≈ 母 mu
    if (t.vowel === 'm' && (q.vowel === 'u' || q.vowel === 'oo' || q.vowel === 'o') && q.coda === '') {
      return 0.3;
    }
    return 1.2;
  }
  if (q.vowel === 'm' || q.vowel === 'ng') return 1.2;
  let rime = vowelCost(q.vowel, t.vowel);
  const nasalWrittenAsCoda =
    (t.nasal && !q.nasal && isNasalCoda(q.coda) && t.coda === '') ||
    (q.nasal && !t.nasal && isNasalCoda(t.coda) && q.coda === '');
  if (nasalWrittenAsCoda) rime += 0.25;
  else {
    if (q.nasal !== t.nasal) rime += mandarin ? 0.1 : 0.15;
    rime += codaCost(q.coda, t.coda, mandarin);
  }
  return rime;
}

/**
 * 不含聲調的距離。完全相同為 0，完全不像約 2。
 * 聲母與韻母分開算再相加，所以整張音節表可以各算一次就好（match.ts 的 prepare）。
 */
export function baseDistance(q: QuerySyllable, t: Syllable, mandarin: boolean): number {
  const initial = initialDropped(q, t) ? 0 : initialDistance(q.initial, t.initial, mandarin);
  return initial + rimeDistance(q, t, mandarin) + q.penalty;
}

/** 本調 → 連讀變調後可能的調（docs/03-romanization.md 第 9 節） */
function sandhiOf(t: Syllable): readonly Tone[] {
  switch (t.tone) {
    case 1:
      return [7];
    case 2:
      return [1];
    case 3:
      return [2];
    case 4:
      return t.coda === 'h' ? [2] : [8];
    case 5:
      return [7, 3];
    case 7:
      return [3];
    case 8:
      return t.coda === 'h' ? [3] : [4];
    default:
      return [];
  }
}

/** 聲調的代價。final：t 是詞的最後一個音節，不會變調。 */
export function toneDistance(tone: Tone | null, t: Syllable, final: boolean): number {
  if (tone === null || tone === t.tone) return 0;
  return !final && sandhiOf(t).includes(tone) ? 0.05 : 0.12;
}
