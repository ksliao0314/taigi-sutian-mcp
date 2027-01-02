/**
 * 辭典例句的佐證：華語翻譯裡有某個華語詞的例句，台語那一句用的是哪個詞條（docs/02-data.md 第 4 節）。
 * 「房子」的對應華語有房屋、厝，例句幾乎都用厝，所以先列厝。只數次數，不保存句子。
 */
import { LongestMatch } from '../../src/core/longest.ts';
import { isPlainer, simpler } from '../../src/core/mandarin.ts';
import { mandarinKey, mandarinText, searchKey, searchText } from '../../src/core/text.ts';
import type { ExampleRow, MoeData } from '../adapters/types.ts';
import { usedEntries } from './lexicon.ts';

export const USAGE = {
  /** 佐證至少是前一個的幾倍才往前移。差一兩句的不動，免得順序跟著幾個例句搖擺 */
  ahead: 2,
  /** 而且至少要有幾句：寫法和這個華語詞相同的（「建議」的建議）一句就夠，其他的要三句 */
  least: { same: 1, other: 3 },
  /** 辭典文字裡看得到這個華語詞的詞條（「給」→ 釋義是「給予」的予），要在幾個例句裡出現才補進來 */
  times: { word: 3, char: 10 },
  /** 辭典文字裡看不到的（「別」→ 釋義只寫「不要」的莫），要這麼多句 */
  unbacked: 20,
  /** 不然就要非常特別：這個比例是它平常出現機會的幾倍（「弟弟」→ 小弟），這樣幾句就夠 */
  rare: { least: 4, lift: 100 },
  /** 去掉程度副詞或語尾就是它的對應華語的（「很久」→ 久），幾句就夠 */
  plainer: 3,
  /** 而且這個華語詞還沒有連結解釋得了的例句裡，至少這個比例用的是它 */
  share: 0.5,
  /** 辭典文字裡看不到的，以及要越過對應華語的釋義，這個比例還要是它平常出現機會的幾倍 */
  lift: 10,
};

/** 否定的字。「不舒服」包含「舒服」，意思卻相反，這種不算辭典文字裡看得到 */
const NEGATION = /[不沒無非未別莫勿甭免毋袂]/u;

/** 接在旁邊也不改變意思的字：「忘了」還是「忘」 */
const PARTICLE = /[了的著過]/u;

export interface TermUsage {
  /** 詞條 → 幾個例句這樣用 */
  counts: Map<number, number>;
  /** 要補進來的詞條，佐證多的在前 */
  added: number[];
  /** 這個華語詞的例句特別常用的詞條：出現的比例是平常的 USAGE.lift 倍以上，不是到處都有的常用詞 */
  telling: ReadonlySet<number>;
}

/** 華語詞 → 有連結的詞條；gloss 表示這個華語詞就是它的對應華語，sense 是出現在第幾個釋義（0 是沒有） */
export type Links = ReadonlyMap<string, ReadonlyMap<number, { gloss: boolean; sense: number }>>;

/**
 * 一句華語翻譯，用來找裡面查得到的華語詞。異體字在兩個字以上的詞裡互通得比較寬（凶惡、兇惡），
 * 只有一個字的比較嚴（凶、兇意思不同，見 mandarinKey），所以一句有兩種比對形式。
 */
class Sentence {
  readonly #known: LongestMatch;
  readonly #chars: readonly string[];
  readonly #alone: readonly string[];

  constructor(text: string, known: LongestMatch) {
    this.#known = known;
    this.#chars = [...mandarinText(text)];
    this.#alone = [...searchText(text)].map(mandarinKey);
  }

  /** 從 at 開始的華語詞，長的在前 */
  #from(at: number): string[] {
    const longer = [...this.#known.lengths(this.#chars, at)].filter((length) => length > 1);
    const words = longer.map((length) => this.#chars.slice(at, at + length).join(''));
    return [...this.#known.lengths(this.#alone, at)].includes(1) ? [...words, this.#alone[at] ?? ''] : words;
  }

  /** 每一處查得到的，不只最長的 */
  *every(): Generator<string> {
    for (let at = 0; at < this.#chars.length; at++) yield* this.#from(at);
  }

  /** 依序斷開，最長的優先；連同前後各一個字 */
  *split(): Generator<[word: string, before: string, after: string]> {
    for (let at = 0; at < this.#chars.length; ) {
      const [word] = this.#from(at);
      const end = at + (word === undefined ? 1 : [...word].length);
      if (word !== undefined) yield [word, this.#chars[at - 1] ?? '', this.#chars[end] ?? ''];
      at = end;
    }
  }
}

/** 一句華語翻譯裡查得到的華語詞，最長的優先 */
export function mandarinWords(text: string, known: LongestMatch): Set<string> {
  return new Set([...new Sentence(text, known).split()].map(([word]) => word));
}

/**
 * 辭典文字裡看得到這個華語詞的詞條：對應華語或釋義的短語包含它（「給予」的予 → 給、「小孩子」的囡仔 → 小孩）。
 * 多出來的字有否定的不算；前面是「的」的也不算，那是在說它是哪一種
 * （粗糠的釋義「稻穀脫下來的外殼」不表示粗糠就是外殼）。
 */
function backedLinks(links: Links): Map<string, Set<number>> {
  const backed = new Map<string, Set<number>>();
  /** 比對形式 → 一個字的華語詞（凶 → 凶、兇） */
  const alone = new Map<string, string[]>();
  for (const term of links.keys()) {
    if (term.length > 1) continue;
    alone.set(mandarinText(term), [...(alone.get(mandarinText(term)) ?? []), term]);
  }
  for (const [term, entries] of links) {
    const stated = [...entries]
      .filter(([, link]) => link.gloss || link.sense > 0)
      .map(([entryId]) => entryId);
    if (stated.length === 0) continue;
    const chars = [...term];
    for (let from = 0; from < chars.length; from++) {
      for (let to = from + 1; to <= chars.length; to++) {
        if (to - from === chars.length) continue;
        const part = chars.slice(from, to).join('');
        const rest = chars.slice(0, from).join('') + chars.slice(to).join('');
        if (NEGATION.test(rest) || chars[from - 1] === '的') continue;
        for (const word of alone.get(part) ?? (links.has(part) ? [part] : [])) {
          const known = backed.get(word) ?? new Set<number>();
          backed.set(word, known);
          for (const entryId of stated) known.add(entryId);
        }
      }
    }
  }
  return backed;
}

/** 一個詞裡比它短的每一段 */
function parts(term: string): string[] {
  const chars = [...term];
  return chars
    .flatMap((_, from) => chars.slice(from).map((_, more) => chars.slice(from, from + more + 1).join('')))
    .filter((part) => part !== term);
}

/** 這個詞條的寫法或這個華語詞有沒有否定的字 */
const negative = (text: string) => NEGATION.test(text);

/** 一句華語翻譯裡查得到的華語詞（最長的優先），連同每一處前後各一個字 */
function wordsWithNeighbours(sentence: Sentence): Map<string, [string, string][]> {
  const words = new Map<string, [string, string][]>();
  for (const [word, before, after] of sentence.split()) {
    words.set(word, [...(words.get(word) ?? []), [before, after]]);
  }
  return words;
}

/** 最常出現的那一個字，沒有就是空字串 */
function commonest(chars: readonly string[]): string {
  const tally = new Map<string, number>();
  for (const char of chars) if (char !== '') tally.set(char, (tally.get(char) ?? 0) + 1);
  let best = '';
  for (const [char, count] of tally) if (count > (tally.get(best) ?? 0)) best = char;
  return best;
}

/**
 * 逐句數：這個華語詞的例句裡，每個詞條出現在幾句。詞條自己名下的例句不算，否則每個詞條都有幾句。
 * 還沒有連結的詞條要不要補進來，看「這個華語詞的連結都沒用上」的句子。同一句裡別的華語詞已經連到它的，
 * 分不出是在說哪一個，兩邊都不算（「一件事情」斷成「件事＋情」，那個「代誌」是「事情」，不是「情」）：
 * - 辭典文字裡看得到的（backedLinks），剩下的句子過半用它、而且夠多句（USAGE.times）就補；
 * - 辭典文字裡看不到的（「別」→ 莫，釋義只寫「不要」），句數要多得多（USAGE.unbacked），否定要一致，
 *   而且拿掉最常接在前面或後面的那個字以後仍然成立（「話說」→ 俗語其實是「俗話＋說」）。
 *   這個華語詞自己裡面的字連得到的不算（「個人」的人是「人」），只有一種例外：去掉程度副詞或語尾
 *   （搜尋「換一個說法」的同一套，src/core/mandarin.ts 的 simpler）就是那個字的，照這一種算
 *   （「很多」的濟是「多」，而「很多」就是「很」加上「多」）。去掉的字不會認錯的（isPlainer），幾句就夠（USAGE.plainer）。
 * 寫法只是某個已經連結的詞條多幾個字的，要比那個詞條更常用才補（見 compound）。
 * 詞類和這個華語詞原有的對應詞條都不一樣的，要比原有的每一個都常用才補（見 apart）。
 * 兩個以上寫法不同的詞條都過半，是要幾個台語詞一起說（「日本」＝日＋本），都不補。
 */
export function exampleUsage(
  moe: MoeData,
  links: Links,
  examples: readonly ExampleRow[] = moe.examples,
): Map<string, TermUsage> {
  const known = new LongestMatch(links);
  const backed = backedLinks(links);
  /** 華語詞 → 詞條 → 幾句；counts 是有連結的，any 是還沒有連結的 */
  const counts = new Map<string, Map<number, number>>();
  const any = new Map<string, Map<number, number>>();
  /**
   * 只數這個華語詞的連結都沒用上的句子：inside 是只有它自己裡面的字連得到的，
   * loose 是沒有別的華語詞連到的（去掉程度副詞或語尾的它自己不算別的）
   */
  const inside = new Map<string, Map<number, number>>();
  const loose = new Map<string, Map<number, number>>();
  /** 這些句子裡用到了、卻分不出是不是在說這個華語詞的：rival 是別的華語詞連得到的，taken 是 loose 以外的 */
  const rival = new Map<string, Map<number, number>>();
  const taken = new Map<string, Map<number, number>>();
  /** 華語詞 → 去掉程度副詞或語尾以後的說法 */
  const plain = new Map<string, ReadonlySet<string>>();
  const plainOf = (term: string) => {
    const forms = plain.get(term) ?? new Set(simpler(term));
    plain.set(term, forms);
    return forms;
  };
  /** 華語詞 → 它的連結都沒用上的每一句：是哪個詞條名下的、用了哪些詞條、這個華語詞前後的字 */
  const open = new Map<string, { owner: number; used: ReadonlySet<number>; around: [string, string][] }[]>();
  /** 詞條 → 出現在幾句（不算自己名下的）、名下有幾句 */
  const heard = new Map<number, number>();
  /** 華語詞 → 出現在幾句 */
  const said = new Map<string, number>();
  const owned = new Map<number, number>();
  let sentences = 0;
  const bump = <K>(tally: Map<K, number>, key: K) => tally.set(key, (tally.get(key) ?? 0) + 1);
  const add = (table: Map<string, Map<number, number>>, term: string, entryId: number) => {
    const tally = table.get(term) ?? new Map<number, number>();
    table.set(term, tally);
    bump(tally, entryId);
  };
  for (const [example, used] of usedEntries(moe, examples)) {
    sentences++;
    bump(owned, example.entryId);
    for (const entryId of used) if (entryId !== example.entryId) bump(heard, entryId);
    const sentence = new Sentence(example.mandarin, known);
    /** 這一句裡每一段查得到的華語詞（不只最長的）連到的詞條 */
    const claimed = new Map<number, string[]>();
    for (const part of sentence.every()) {
      for (const entryId of links.get(part)?.keys() ?? []) {
        claimed.set(entryId, [...(claimed.get(entryId) ?? []), part]);
      }
    }
    for (const [term, around] of wordsWithNeighbours(sentence)) {
      bump(said, term);
      const linked = links.get(term);
      let explained = false;
      for (const entryId of used) {
        if (!linked?.has(entryId)) continue;
        explained = true;
        if (entryId !== example.entryId) add(counts, term, entryId);
      }
      if (!explained) open.set(term, [...(open.get(term) ?? []), { owner: example.entryId, used, around }]);
      for (const entryId of used) {
        if (entryId === example.entryId || linked?.has(entryId)) continue;
        add(any, term, entryId);
        if (explained) continue;
        const by = claimed.get(entryId) ?? [];
        add(by.every((part) => term.includes(part)) ? inside : rival, term, entryId);
        const forms = by.length > 0 ? plainOf(term) : undefined;
        add(by.every((part) => forms?.has(part)) ? loose : taken, term, entryId);
      }
    }
  }

  const isMain = (entryId: number) => moe.entries.get(entryId)?.type === '主詞目';
  /** 詞條平常在幾成的例句裡出現（不算自己名下的） */
  const usual = (entryId: number) => (heard.get(entryId) ?? 0) / (sentences - (owned.get(entryId) ?? 0));
  const hanOf = (entryId: number) => searchKey(moe.entries.get(entryId)?.han ?? '');
  /** 詞條 → 各義項標的詞類 */
  const classes = new Map<number, Set<string>>();
  for (const { entryId, pos } of moe.senses) {
    if (pos === '') continue;
    classes.set(entryId, (classes.get(entryId) ?? new Set<string>()).add(pos));
  }
  const usage = new Map<string, TermUsage>();
  for (const term of new Set([...counts.keys(), ...inside.keys()])) {
    const times = [...term].length > 1 ? USAGE.times.word : USAGE.times.char;
    /** 這個華語詞的連結都沒用上的句子裡，不在這個詞條名下的 */
    const others = (entryId: number) => (open.get(term) ?? []).filter(({ owner }) => owner !== entryId);
    /**
     * 寫法只是某個已經連結的詞條多幾個字的（讀冊 ⊃ 冊、咱人 ⊃ 咱），例句裡要比那個詞條更常這樣用才補：
     * 「事」的例句用代誌的遠比單用代的多；「書」的例句多半單用冊，讀冊是「讀書」，不是「書」
     */
    const linked = [...(links.get(term)?.keys() ?? [])].map((entryId) => [hanOf(entryId), entryId] as const);
    const compound = (entryId: number) => {
      const han = hanOf(entryId);
      const times = any.get(term)?.get(entryId) ?? 0;
      return linked.some(
        ([known, id]) =>
          known !== '' && han !== known && han.includes(known) && (counts.get(term)?.get(id) ?? 0) >= times,
      );
    };
    /**
     * 詞類和這個華語詞原有的對應詞條（對應華語相同的）都不一樣的，例句裡要比原有的每一個都常用才補：
     * 落塗是動詞，釋義「掉在地上」不表示它就是「地上」（塗跤，名詞）；
     * 食老標的是名詞，「年老」原有的老倒勼是形容詞，例句卻幾乎都用食老。兩邊有一邊沒標詞類就不比
     */
    const own = [...(links.get(term) ?? [])].filter(([, link]) => link.gloss).map(([entryId]) => entryId);
    const apart = (entryId: number) => {
      const mine = classes.get(entryId);
      const theirs = own.flatMap((id) => [...(classes.get(id) ?? [])]);
      if (!mine || theirs.length === 0 || theirs.some((pos) => mine.has(pos))) return false;
      const times = any.get(term)?.get(entryId) ?? 0;
      return own.some((id) => (counts.get(term)?.get(id) ?? 0) >= times);
    };
    /** 拿掉最常接在前面或後面的那個字以後仍然這樣用：「孩」的例句多半是「女孩」，所以對到「查某囡仔」 */
    const steady = (entryId: number) => {
      const rows = others(entryId);
      const using = rows.filter(({ used }) => used.has(entryId));
      return [0, 1].every((side) => {
        const beside = commonest(
          using
            .flatMap(({ around }) => around.map((pair) => pair[side] ?? ''))
            .filter((c) => !PARTICLE.test(c)),
        );
        if (beside === '') return true;
        const rest = rows.filter(({ around }) => around.every((pair) => pair[side] !== beside));
        const still = rest.filter(({ used }) => used.has(entryId)).length;
        return rest.length >= USAGE.least.other && still / rest.length >= USAGE.share / 2;
      });
    };
    const stated = [...(inside.get(term) ?? [])].filter(([entryId, count]) => {
      if (!backed.get(term)?.has(entryId) || compound(entryId) || apart(entryId)) return false;
      const share = count / (others(entryId).length - (rival.get(term)?.get(entryId) ?? 0));
      const isRare = () =>
        count >= USAGE.rare.least &&
        share > USAGE.share &&
        share >= USAGE.rare.lift * usual(entryId) &&
        steady(entryId);
      return share >= USAGE.share && (count >= times || isRare());
    });
    /** 去掉「很」「的」之類不會認錯的字，就是這個詞條的對應華語或釋義 */
    const plainer = (entryId: number) =>
      [...plainOf(term)].some((form) => isPlainer(term, form) && links.get(form)?.has(entryId));
    /** 寫法只是這個華語詞裡的一部分：「路上」的路、「煮飯」的煮 */
    const partOf = (entryId: number) => hanOf(entryId) !== term && term.includes(hanOf(entryId));
    /**
     * 幾個台語詞合起來才是這個華語詞：用它的句子過半還用了另一個詞條，而且那個詞條就是這個華語詞裡某個字的說法
     * （「那天」→ 彼＋工、「考上」→ 考＋牢）
     */
    const inPhrase = (entryId: number) => {
      const using = others(entryId).filter(({ used }) => used.has(entryId));
      const beside = new Map<number, number>();
      for (const { used } of using) for (const other of used) bump(beside, other);
      return [...beside].some(([other, count]) => {
        const share = count / using.length;
        const isPart = () =>
          parts(term).some((part) => links.get(part)?.has(other) || backed.get(part)?.has(other));
        return (
          hanOf(other) !== hanOf(entryId) &&
          share > USAGE.share &&
          share >= USAGE.lift * usual(other) &&
          isPart()
        );
      });
    };
    const unstated = [...(loose.get(term) ?? [])].filter(([entryId, count]) => {
      const rows = others(entryId);
      if (backed.get(term)?.has(entryId) || count < USAGE.plainer) return false;
      const share = count / (rows.length - (taken.get(term)?.get(entryId) ?? 0));
      const isRare = () =>
        share > USAGE.share &&
        share >= USAGE.rare.lift * usual(entryId) &&
        !partOf(entryId) &&
        !inPhrase(entryId);
      const least = plainer(entryId)
        ? USAGE.plainer
        : count < USAGE.unbacked && isRare()
          ? USAGE.rare.least
          : USAGE.unbacked;
      if (count < least) return false;
      if (share < USAGE.share || share < USAGE.lift * usual(entryId)) return false;
      // 「曉得」的例句都是「不曉得」，所以對到「毋知」
      if (compound(entryId) || apart(entryId) || negative(term) !== negative(hanOf(entryId))) return false;
      return steady(entryId);
    });
    const picked = [...stated, ...unstated];
    const single = new Set(picked.map(([entryId]) => hanOf(entryId))).size === 1;
    const enough = (single ? picked : [])
      .map(([entryId]) => [entryId, any.get(term)?.get(entryId) ?? 0] as const)
      // 寫法相同的幾個分不出是哪一個（「輛」的台、臺），有釋義的主詞目先列
      .sort(([a, n], [b, m]) => Number(isMain(b)) - Number(isMain(a)) || m - n);
    const tally = counts.get(term) ?? new Map<number, number>();
    for (const [entryId, count] of enough) tally.set(entryId, count);
    const telling = [...tally].filter(
      ([entryId, count]) => count / (said.get(term) ?? 1) >= USAGE.lift * usual(entryId),
    );
    usage.set(term, {
      counts: tally,
      added: enough.map(([entryId]) => entryId),
      telling: new Set(telling.map(([entryId]) => entryId)),
    });
  }
  return usage;
}

/**
 * 照佐證調整順序：rows 已經照種類排好，只在同一組（group 相同）裡移動，
 * 佐證至少 least 句、而且是前一個的 USAGE.ahead 倍以上才超過它。
 */
export function orderByUsage<T extends { entryId: number }>(
  rows: readonly T[],
  counts: ReadonlyMap<number, number>,
  group: (row: T) => number,
  least: (row: T) => number = () => 1,
): T[] {
  const out: T[] = [];
  for (const row of rows) {
    const count = counts.get(row.entryId) ?? 0;
    const enough = count >= least(row);
    let at = out.length;
    while (at > 0) {
      const ahead = out[at - 1] as T;
      const better = group(row) - group(ahead);
      const passes = enough && count >= USAGE.ahead * (counts.get(ahead.entryId) ?? 0);
      if (better < 0 || (better === 0 && passes)) at--;
      else break;
    }
    out.splice(at, 0, row);
  }
  return out;
}

/**
 * 只有釋義這樣寫、例句卻幾乎都用它的詞條，改排在對應華語的前面（「努力」的對應華語是努力，例句 49 句都用拍拚）。
 * rows 已經排好，direct 是對應華語那一組。佐證要勝過那一組的每一個，而且是特別常用（telling），不是到處都有的常用詞。
 */
export function promoteByUsage<T extends { entryId: number }>(
  rows: readonly T[],
  { counts, telling }: TermUsage,
  direct: (row: T) => boolean,
  least: (row: T) => number,
  promoted: (row: T) => T | undefined,
): T[] {
  const count = (row: T) => counts.get(row.entryId) ?? 0;
  const most = Math.max(...rows.filter(direct).map(count));
  const ahead = rows.flatMap((row) => {
    const enough = count(row) >= least(row) && count(row) >= USAGE.ahead * most && telling.has(row.entryId);
    return (!direct(row) && enough && promoted(row)) || [];
  });
  const moved = new Set(ahead.map(({ entryId }) => entryId));
  return Number.isFinite(most) ? [...ahead, ...rows.filter(({ entryId }) => !moved.has(entryId))] : [...rows];
}
