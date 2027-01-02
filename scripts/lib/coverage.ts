/** 用法總考的共用部分：計分、抽題，和「不看例句」的每一種用法（docs/14-coverage.md） */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { annotateHan } from '../../src/core/annotate.ts';
import { convert, type Notation } from '../../src/core/convert.ts';
import type { LexiconFile } from '../../src/core/lexicon.ts';
import { properName } from '../../src/core/names.ts';
import { searchKey, stripHanMarks } from '../../src/core/text.ts';
import { wholeWords } from '../../src/core/whole.ts';
import type { ToolContext } from '../../src/mcp/tool.ts';
import { lookupTool } from '../../src/mcp/tools/lookup.ts';
import { searchTool } from '../../src/mcp/tools/search.ts';
import { soundMatchTool } from '../../src/mcp/tools/sound-match.ts';
import type { EntryRow, MoeData } from '../adapters/types.ts';
import { spokenWords } from './official.ts';
import { zhuyinOf } from './zhuyin.ts';

/** 用法 → 各項指標的 [對幾次, 共幾次] */
export type Scores = Record<string, Record<string, [right: number, total: number]>>;
/** 用法 → 錯的題目與次數 */
export type Misses = Record<string, [what: string, times: number][]>;

export function sumInto(
  scores: Scores,
  usage: string,
  metric: string,
  [right, times]: readonly [number, number],
): void {
  const metrics = scores[usage] ?? {};
  const [known, total] = metrics[metric] ?? [0, 0];
  metrics[metric] = [known + right, total + times];
  scores[usage] = metrics;
}

export class Tally {
  readonly scores: Scores = {};
  readonly misses: Misses = {};
  /** 每一個沒中的地方：查什麼、列了什麼、那一句怎麼寫。抽樣看是真的錯，還是答案不只一個 */
  readonly places: Record<string, string[]> = {};

  add(usage: string, metric: string, right: number, total: number): void {
    sumInto(this.scores, usage, metric, [right, total]);
  }

  /** 一題一分的；錯了順便記下題目 */
  one(usage: string, metric: string, right: boolean, what?: string): void {
    this.add(usage, metric, Number(right), 1);
    if (!right && what) this.miss(usage, what, 1);
  }

  place(usage: string, what: string): void {
    this.places[usage] = [...(this.places[usage] ?? []), what];
  }

  miss(usage: string, what: string, times: number): void {
    if (times > 0) this.misses[usage] = [...(this.misses[usage] ?? []), [what, times]];
  }
}

/** 從整份考題裡等距抽出固定的題數 */
export function sample<T>(items: readonly T[], size: number): T[] {
  if (items.length <= size) return [...items];
  const step = items.length / size;
  return Array.from({ length: size }, (_, i) => items[Math.floor(i * step)] as T);
}

const lookup = async (context: ToolContext, query: string) =>
  (await lookupTool.run(lookupTool.input.parse({ query, limit: 10 }), context)).structured;

const NO_TONE = /[\u0300-\u036f]/g;
/** 每一種拼音寫法 */
const SPELLINGS: [name: string, write: (tl: string) => string][] = [
  ['臺羅', (tl) => tl],
  ['白話字', (tl) => rewrite(tl, 'poj')],
  ['數字調', (tl) => rewrite(tl, 'tl-numeric')],
  ['不標調', (tl) => tl.normalize('NFD').replace(NO_TONE, '').normalize('NFC')],
];
const rewrite = (tl: string, to: Notation) => convert(tl, to).text;

/** 查詞：詞目、異用字、四種拼音寫法，回傳裡有沒有那個詞條 */
export async function lookupEntries(context: ToolContext, { entries }: MoeData, tally: Tally) {
  const all = [...entries.values()].filter((e) => e.type === '主詞目');
  const has = async (query: string, { id }: EntryRow) =>
    (await lookup(context, query)).results.some((r) => r.id === id);
  for (const entry of sample(all, 400)) {
    const han = stripHanMarks(entry.han);
    tally.one('查詞：詞目', '回傳裡有', await has(han, entry), han);
    const [reading] = entry.readings;
    if (!reading) continue;
    for (const query of [`${han}（${reading.tl}）`, `${reading.tl} ${han}`, `${han}怎麼唸？`]) {
      if (!/^\p{Script=Han}+$/u.test(han)) break;
      tally.one('查詞：附上拼音，或寫成問句', '回傳裡有', await has(query, entry), query);
    }
    const mixed = mixedScript(han, reading.tl, 2);
    for (const [name, write] of mixed ? SPELLINGS : []) {
      const query = mixed?.map((part) => (HAN.test(part) ? part : write(part))).join('') ?? '';
      const id = name === '不標調' ? '不標調' : '標調';
      tally.one('查詞：漢羅', id, await has(query, entry), `${query}（${han}）`);
    }
    for (const [name, write] of SPELLINGS) {
      const query = write(reading.tl);
      tally.one('查詞：拼音', name, await has(query, entry), `${query}（${han}）`);
      const joined = query.replace(/[-\s]+/g, '');
      if (joined === query || name === '數字調') continue;
      tally.one('查詞：拼音連著寫', name, await has(joined, entry), `${joined}（${han}）`);
    }
  }
  const spelled = all.flatMap((entry) => entry.hanVariants.map((han) => ({ entry, han })));
  for (const { entry, han } of sample(spelled, 400)) {
    const { results, suggestions } = await lookup(context, han);
    const found = [...results, ...suggestions].some(({ id }) => id === entry.id);
    tally.one('查詞：異用字', '回傳裡有', found, `${han}（${entry.han}）`);
  }
}

const HAN = /^\p{Script=Han}$/u;

/** 每 every 個字把一個改寫成拼音，第一個改的是第幾個字看總字數。字和音節對不齊、只有一個字的是 null */
function mixedScript(han: string, tl: string, every: number): string[] | null {
  const chars = [...han];
  const sounds = tl.split(/[\s-]+/).filter(Boolean);
  if (chars.length < 2 || chars.length !== sounds.length || !chars.every((char) => HAN.test(char)))
    return null;
  return chars.map((char, i) => (i % every === chars.length % every ? (sounds[i] ?? char) : char));
}

/** 漢羅的整句（每三個字有一個寫拼音）：各段第一個候選接起來，和原句一字不差 */
export async function mixedSentences(
  context: ToolContext,
  sentences: readonly { han: string; tl: string }[],
  tally: Tally,
) {
  const usage = '以音找字：漢羅的整句';
  for (const { han, tl } of sentences) {
    const bare = han.replace(/[\p{P}\p{S}\s]/gu, '');
    const parts = mixedScript(bare, tl.replace(/[^\p{L}\p{M}\s-]/gu, ' '), 3);
    if (!parts || parts.length < 4 || parts.length > 12) continue;
    for (const [name, write] of SPELLINGS.filter(([name]) => name === '臺羅' || name === '不標調')) {
      const query = parts.map((part) => (HAN.test(part) ? part : ` ${write(part)} `)).join('');
      const { structured } = await soundMatchTool.run(soundMatchTool.input.parse({ query }), context);
      const { candidates, segmentation = [{ syllables: 0, candidates }] } = structured;
      const joined = segmentation.map((part) => stripHanMarks(part.candidates[0]?.han ?? '？')).join('');
      tally.one(usage, name, searchKey(joined) === searchKey(bare), `${query} → ${joined}（${bare}）`);
    }
  }
}

/** 用華語問台語怎麼說的幾種問法 */
const ASKED: Readonly<Record<string, (word: string) => string>> = {
  放在前面: (word) => `${word}台語怎麼說`,
  加引號: (word) => `台語的「${word}」怎麼說？`,
  放在後面: (word) => `台語怎麼說${word}`,
  客氣的: (word) => `請問${word}用台語怎麼說`,
  這個詞: (word) => `「${word}」這個詞台語怎麼說`,
};
const SIMPLE_ASKED: Readonly<Record<string, string>> = {
  麼: '么',
  語: '语',
  說: '说',
  請: '请',
  問: '问',
  個: '个',
  詞: '词',
};

/** 簡體字：和用繁體字查的結果相同。繁簡對照是另外準備的，不跟著程式的表變 */
export async function simplified(context: ToolContext, words: readonly string[], tally: Tally) {
  const usage = '搜尋：簡體字的華語詞';
  const file = new URL('../../tests/golden/simplified.txt', import.meta.url);
  const pairs = new Map(
    readFileSync(fileURLToPath(file), 'utf8')
      .split(/\s+/)
      .filter((pair) => pair !== '')
      .map((pair) => [...pair] as [string, string]),
  );
  const first = async (query: string) => {
    const input = searchTool.input.parse({ query, scope: 'mandarin', limit: 3 });
    return (await searchTool.run(input, context)).structured.results.map(({ id }) => id).join();
  };
  const asked = words.flatMap((word) => {
    const simple = [...word].map((char) => pairs.get(char) ?? char).join('');
    return simple === word ? [] : [[word, simple] as const];
  });
  for (const [word, simple] of sample(asked, 400)) {
    tally.one(
      usage,
      '前三名和繁體相同',
      (await first(simple)) === (await first(word)),
      `${simple}（${word}）`,
    );
  }
  for (const [word, simple] of sample(asked, 100)) {
    const wanted = await first(word);
    for (const [name, ask] of Object.entries(ASKED)) {
      for (const [written, query] of [
        ['繁體', ask(word)],
        ['簡體', ask(simple).replace(/[麼語說請問個詞]/g, (char) => SIMPLE_ASKED[char] ?? char)],
      ] as const) {
        tally.one('搜尋：問句', written, (await first(query)) === wanted, `${query}（${name}）`);
      }
    }
  }
}

/** 搜尋例句：例句裡連續的六個字，找不找得到那一句的詞條 */
export async function exampleText({ store }: ToolContext, { examples }: MoeData, tally: Tally) {
  for (const { han, entryId } of sample(examples, 400)) {
    const clause = /\p{Script=Han}{6}/u.exec(han)?.[0];
    if (!clause) continue;
    const options = { scope: 'example', limit: 50, offset: 0, includeExtended: false } as const;
    const { hits } = await store.search({ query: clause, ...options });
    tally.one(
      '搜尋：例句裡的一段話',
      '找得到',
      hits.some(({ id }) => id === entryId),
      clause,
    );
  }
}

type Target = readonly [entryId: number, han: string, tl: string];
type VariantRow = LexiconFile['variants'][number];

/**
 * 以音找字，經過完整的工具。對照表每次拿掉要考的那一列，量沒看過的寫法：
 * 一個詞（有、沒有提示），和好幾個詞連在一起的
 */
export async function soundMatches(
  without: (rows: ReadonlySet<string>) => ToolContext,
  variants: readonly VariantRow[],
  { entries }: MoeData,
  tally: Tally,
) {
  const rows = variants.flatMap(([variant, type, , , , targets]) =>
    type === 'homophone' ? [{ variant, targets: targets as readonly Target[] }] : [],
  );
  const single = rows.filter((row) => row.targets.length === 1);
  const several = rows.filter((row) => row.targets.length > 1);
  const ask = async (context: ToolContext, query: string, hint: string) =>
    (await soundMatchTool.run(soundMatchTool.input.parse({ query, hint }), context)).structured;
  const blank = without(new Set(single.map((row) => row.variant)));
  for (const { variant, targets } of single) {
    const [[id, han] = [0, '']] = targets;
    const meaning = blank.lexicon.entry(blank.lexicon.indexOf(id) ?? 0).mandarin[0] ?? '';
    for (const [usage, hint] of [
      ['以音找字：沒看過的借音字', ''],
      ['以音找字：沒看過的借音字，有提示', meaning],
    ] as const) {
      if (usage.endsWith('有提示') && hint === '') continue;
      const { candidates } = await ask(blank, variant, hint);
      const rank = candidates.findIndex((c) => c.id === id);
      tally.one(usage, '第一名', rank === 0);
      const shown = candidates.slice(0, 3).map((c) => c.han);
      tally.one(usage, '前五名', rank >= 0 && rank < 5, `${variant} → ${shown.join('、')}（${han}）`);
    }
  }
  // 同一批借音字打成注音。讀華語第一個讀音，有一個字沒有讀音的不算
  for (const { variant, targets } of single) {
    const [[id, han] = [0, '']] = targets;
    const written = [...variant].map((char) => zhuyinOf(blank.lexicon.hanzi.firstOf(char) ?? ''));
    if (written.includes(null)) continue;
    const query = written.join('');
    const usage = '以音找字：借音字打成注音';
    const { candidates } = await ask(blank, query, '').catch(() => ({ candidates: [] }));
    const rank = candidates.findIndex((c) => c.id === id);
    tally.one(usage, '第一名', rank === 0);
    tally.one(usage, '前五名', rank >= 0 && rank < 5, `${variant} ${query}（${han}）`);
  }
  // 一次送兩個：分開比的結果要和一個一個查相同
  for (let i = 0; i + 1 < single.length; i += 2) {
    const pair = single.slice(i, i + 2);
    const query = pair.map(({ variant }) => variant).join('、');
    const { segmentation: parts = [] } = await ask(blank, query, '');
    const alone = await Promise.all(pair.map(({ variant }) => ask(blank, variant, '')));
    const same = alone.every(({ candidates }, k) => {
      const [first] = parts[k]?.candidates ?? [];
      return parts.length === 2 && first?.id === candidates[0]?.id;
    });
    tally.one('以音找字：一次送兩個借音字', '和分開查相同', same, query);
  }
  const unseen = without(new Set(several.map((row) => row.variant)));
  for (const { variant, targets } of several) {
    const usage = '以音找字：好幾個詞連在一起';
    const { segmentation: parts = [] } = await ask(unseen, variant, '');
    const cut = parts.length === targets.length;
    const at = (n: number) =>
      cut && targets.every(([id], i) => parts[i]?.candidates.slice(0, n).some((c) => c.id === id));
    const shown = parts.map((part) => part.candidates[0]?.han ?? '？').join('＋');
    const want = targets.map(([, han]) => han).join('＋');
    tally.one(usage, '每一段的第一名都對', at(1), `${variant} → ${shown}（${want}）`);
    tally.one(usage, '每一段的前五名都有', at(5));
  }
  const spoken = sample(
    [...entries.values()].filter((e) => e.type === '主詞目' && [...stripHanMarks(e.han)].length >= 2),
    400,
  );
  for (const entry of spoken) {
    const query = entry.readings[0]?.tl.normalize('NFD').replace(NO_TONE, '').replace(/-+/g, ' ') ?? '';
    const { candidates } = await ask(blank, query, '').catch(() => ({ candidates: [] }));
    const rank = candidates.findIndex((c) => c.id === entry.id);
    tally.one('以音找字：大概的拼音', '第一名', rank === 0);
    tally.one('以音找字：大概的拼音', '前五名', rank >= 0 && rank < 5, `${query}（${entry.han}）`);
  }
}

/** 拼音裡大寫開頭、單獨一個音節、漢字是辭典附錄的姓，後面接著大寫開頭的一兩個音節：官方文字裡的人名 */
function peopleIn(rows: readonly { han: string; tl: string }[], surnames: ReadonlySet<string>) {
  const people = new Map<string, string>();
  for (const { han, tl } of rows) {
    const words = spokenWords(han, tl);
    words.forEach(([surname, spoken], i) => {
      const [given = '', name = ''] = words[i + 1] ?? [];
      if (!surnames.has(surname) || !/^\p{Lu}/u.test(spoken) || !/^\p{Lu}/u.test(name)) return;
      if (/^\p{Script=Han}{1,2}$/u.test(given)) people.set(surname + given, `${spoken} ${name}`);
    });
  }
  return people;
}

/**
 * 標音：辭典沒收的名稱。without 是拿掉附錄名稱（姓氏、諺語留著）的環境，考題是教育部自己寫過讀音的：
 * 例句與術語裡的人名、附錄的廟名與縣市鄉鎮、學科術語
 */
export function properNames(
  { lexicon }: ToolContext,
  { entries, examples }: MoeData,
  terms: readonly { han: string; tls: string[] }[],
  tally: Tally,
) {
  const appendix = [...entries.values()].filter((e) => e.type === '附錄');
  const surnames = new Set(
    appendix.filter((e) => /^全部,(?!首字).+畫$/.test(e.categories)).map((e) => e.han),
  );
  const written = [...examples, ...terms.flatMap(({ han, tls }) => tls.map((tl) => ({ han, tl })))];
  const named = (pattern: RegExp) =>
    appendix
      .filter((e) => pattern.test(e.categories))
      .map((e) => ({ han: stripHanMarks(e.han), tls: e.readings.map(({ tl }) => tl) }));
  const sound = (tl: string) =>
    tl
      .toLowerCase()
      .split(/[\s-]+/)
      .filter(Boolean);
  const questions = {
    人名: [...peopleIn(written, surnames)].map(([han, tl]) => ({ han, tls: [tl] })),
    廟名: named(/廟宇/),
    縣市鄉鎮: named(/^..[縣市]$/),
    學科術語: terms,
  };
  for (const [name, rows] of Object.entries(questions)) {
    const usage = `標音：辭典沒收的${name}`;
    for (const { han, tls } of rows) {
      const count = [...han].length;
      if (!/^\p{Script=Han}{2,}$/u.test(han) || lexicon.byHan(han).length > 0) continue;
      const wanted = tls.map(sound).filter((syllables) => syllables.length === count);
      const words = annotateHan(lexicon, han).lines[0] ?? [];
      const plain = words.flatMap((word) => (typeof word === 'string' ? [] : sound(word.reading.tl)));
      if (wanted.length === 0 || plain.length !== count) continue;
      const proper = properName(lexicon, words)?.parts.flatMap(({ tl }) => sound(tl)) ?? plain;
      const right = (read: readonly string[]) =>
        wanted.some((w) => w.every((syllable, i) => read[i]?.split('／').includes(syllable)));
      tally.one(usage, '標音整個對', right(plain));
      tally.one(usage, '標音或文讀的提示有一個對', right(plain) || right(proper), `${han} ${tls[0]}`);
    }
  }
}

/**
 * 標音：辭典沒收、可是資料裡有整個詞讀音的。標音逐段標的對不對，加上「整個詞怎麼唸」的說明之後對不對。
 * 詞表就是從這些資料來的，所以這一項量的是有沒有用上，不是沒看過的詞猜不猜得到（那是 properNames）
 */
export function wholeNames(
  { lexicon }: ToolContext,
  { examples }: MoeData,
  listed: Readonly<Record<string, readonly { han: string; tls: string[] }[]>>,
  tally: Tally,
): void {
  const idioms = new Map(
    examples
      .flatMap(({ han, tl }) => spokenWords(han, tl))
      .filter(([han]) => /^\p{Script=Han}{4}$/u.test(han))
      .map(([han, tl]) => [searchKey(han), { han, tls: [tl] }]),
  );
  const sound = (tl: string) =>
    tl
      .toLowerCase()
      .split(/[\s-]+/)
      .filter(Boolean)
      .join(' ');
  for (const [name, rows] of Object.entries({ ...listed, 例句裡寫成一個詞的四個字: [...idioms.values()] })) {
    const usage = `標音：辭典沒收、別處有讀音的${name}`;
    for (const { han, tls } of rows) {
      const count = [...han].length;
      if (!/^\p{Script=Han}{2,10}$/u.test(han) || lexicon.byHan(han).length > 0) continue;
      const wanted = tls.map(sound).filter((tl) => tl.split(' ').length === count);
      if (wanted.length === 0) continue;
      const annotation = annotateHan(lexicon, han);
      const plain = (annotation.lines[0] ?? []).map((w) => (typeof w === 'string' ? w : sound(w.reading.tl)));
      const told = wholeWords(lexicon, han, annotation).words.some(
        (word) => word.han === han && wanted.includes(sound(word.tl)),
      );
      const right = wanted.includes(plain.join(' '));
      tally.one(usage, '標音整個對', right);
      tally.one(usage, '標音或說明有給', right || told, `${han} ${tls[0]}`);
    }
  }
}

/** 轉寫：臺羅換成白話字、數字調再換回來，要和原來相同 */
export function conversions({ entries }: MoeData, tally: Tally): void {
  const same = (tl: string) => tl.normalize('NFC').toLowerCase();
  for (const { readings } of entries.values()) {
    for (const { tl } of readings) {
      for (const [name, to] of [
        ['白話字', 'poj'],
        ['數字調', 'tl-numeric'],
      ] as const) {
        tally.one('轉寫：換過去再換回來', name, same(rewrite(rewrite(tl, to), 'tl')) === same(tl), tl);
      }
    }
  }
}
