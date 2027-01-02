/**
 * 用法總考：五個工具的每一種用法各有一份考卷，一次量完（docs/14-coverage.md）。
 *   npm run exam:coverage                 約一分鐘
 *   npm run exam:coverage -- --list 30    另外列出每一種用法最常錯的 30 個
 *   npm run exam:coverage -- --sample 60  另外抽 60 個沒中的地方，連同例句列出來，看是真的錯還是答案不只一個
 *   npm run exam:coverage -- --check      有一項比基線退步就失敗（持續整合用）
 *   npm run exam:coverage -- --save       存成基線，之後比較前後
 * 考題都從辭典自己的資料產生，結果固定。要看例句佐證的，用一半例句建資料庫、拿另一半來考，兩半輪流。
 */
import { execFile } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { parseArgs, promisify } from 'node:util';
import { annotateHan } from '../src/core/annotate.ts';
import { checkText } from '../src/core/check.ts';
import { ExtendedLexicon } from '../src/core/extended.ts';
import { Lexicon, type LexiconFile } from '../src/core/lexicon.ts';
import { LongestMatch } from '../src/core/longest.ts';
import { parseText } from '../src/core/subtitle.ts';
import { searchKey, searchText, stripHanMarks } from '../src/core/text.ts';
import { DEFAULT_ENTRY_URL } from '../src/mcp/server.ts';
import type { ToolContext } from '../src/mcp/tool.ts';
import { lookupTool } from '../src/mcp/tools/lookup.ts';
import { openSqliteStore } from '../src/store/sqlite.ts';
import type { ExampleRow } from './adapters/types.ts';
import { build, loadDictionary } from './build-data.ts';
import {
  conversions,
  exampleText,
  lookupEntries,
  mixedSentences,
  properNames,
  type Scores,
  sample,
  simplified,
  soundMatches,
  sumInto,
  Tally,
  wholeNames,
} from './lib/coverage.ts';
import { usedEntries } from './lib/lexicon.ts';
import { mandarinWords } from './lib/usage.ts';

const BASELINE = fileURLToPath(new URL('../tests/golden/coverage.json', import.meta.url));
const HAN = /^\p{Script=Han}{2,6}$/u;
/** 每一種用法、每一半最多考幾題 */
const QUESTIONS = { words: 1200, sentences: 1000, phrases: 600 };

type Used = { example: ExampleRow; used: ReadonlySet<number> };

/** 用華語詞去查：那一句實際用的詞條（或擴充詞庫的同一個寫法）在不在前幾名；例句佐證寫的和那一句相不相同 */
async function mandarinWord(
  usage: string,
  context: ToolContext,
  words: readonly [string, Used[]][],
  tally: Tally,
): Promise<void> {
  for (const [word, places] of words) {
    const { hits, phrase } = await context.store.search({
      query: word,
      scope: 'mandarin',
      limit: 20,
      offset: 0,
      includeExtended: true,
    });
    const top = (n: number) =>
      places.filter(({ example, used }) => {
        const taigi = searchText(example.han);
        return hits
          .slice(0, n)
          .some(({ id, extended }) =>
            id === null
              ? extended !== null && taigi.includes(searchText(extended.han))
              : id !== example.entryId && used.has(id),
          );
      });
    const said = phrase ? places.filter(({ example }) => example.han.includes(phrase.han)) : [];
    const helped = new Set([...top(3), ...said]);
    tally.add(usage, '第一名', top(1).length, places.length);
    tally.add(usage, '前三名', top(3).length, places.length);
    tally.add(usage, '前三名或例句佐證', helped.size, places.length);
    tally.add(usage, '前二十名（只差排序）', top(20).length, places.length);
    if (phrase) tally.add(usage, '佐證和那一句相同', said.length, places.length);
    const shown = hits.slice(0, 3).flatMap(({ id, extended }) => {
      if (extended) return [`${extended.han}*`];
      const owner = id === null ? undefined : context.lexicon.indexOf(id);
      return owner === undefined ? [] : [context.lexicon.entry(owner).han];
    });
    tally.miss(usage, `${word} → ${shown.join('、')}`, places.length - helped.size);
    for (const place of places) {
      if (helped.has(place)) continue;
      tally.place(usage, `${word} → ${shown.join('、')}　${place.example.mandarin} ${place.example.han}`);
    }
  }
}

/** 查詞時輸入華語詞：建議裡有沒有那一句實際用的詞條 */
async function lookupMandarin(
  usage: string,
  context: ToolContext,
  words: readonly [string, Used[]][],
  tally: Tally,
): Promise<void> {
  for (const [word, places] of words) {
    const { structured } = await lookupTool.run({ query: word, detail: 'brief', limit: 5 }, context);
    // 華語也這樣寫的詞目直接查得到，不算這一種
    if (structured.results.some((r) => r.is_moe)) continue;
    const ids = structured.suggestions.map(({ id }) => id);
    const helped = places.filter(({ example, used }) =>
      ids.some((id) => id !== null && id !== example.entryId && used.has(id)),
    );
    const said = /有 \d+ 句寫「([^」]+)」/u.exec(structured.meta.notice)?.[1];
    // 台語也這樣寫的（看起來），直接說可以這樣寫
    const same = structured.meta.notice.includes('例句就這樣寫');
    const written = places.filter(
      (p) =>
        helped.includes(p) ||
        (said && p.example.han.includes(said)) ||
        (same && p.example.han.includes(word)),
    );
    tally.add(usage, '建議裡有', helped.length, places.length);
    tally.add(usage, '建議、佐證或說可以這樣寫', written.length, places.length);
    const shown = structured.suggestions.slice(0, 3).map(({ han }) => han);
    tally.miss(usage, `${word} → ${shown.join('、')}`, places.length - written.length);
  }
}

/** 查好幾個詞連在一起的正確寫法：不能說是借音字、也不能換成別的詞 */
async function lookupPhrase(context: ToolContext, rows: readonly Used[], tally: Tally): Promise<void> {
  const usage = '查詞：正確但不是詞目的短語';
  const phrases = new Set<string>();
  for (const { example } of rows) {
    for (const line of annotateHan(context.lexicon, example.han).lines) {
      for (let at = 0; at + 1 < line.length; at++) {
        const [a, b] = [line[at], line[at + 1]];
        if (typeof a !== 'object' || typeof b !== 'object') continue;
        const han = a.han + b.han;
        if (HAN.test(han) && context.lexicon.byHan(han).length === 0) phrases.add(han);
      }
    }
  }
  for (const phrase of sample([...phrases], QUESTIONS.phrases)) {
    const { structured } = await lookupTool.run({ query: phrase, detail: 'brief', limit: 5 }, context);
    const wrong =
      structured.results.length === 0 &&
      /可能是照聲音寫的借音字：請看|查不到這個寫法/.test(structured.meta.notice);
    tally.add(usage, '沒有說成借音字或查不到', Number(!wrong), 1);
    const sure =
      structured.results.length > 0 || /例句就這樣寫|意思相符就可以這樣寫/.test(structured.meta.notice);
    tally.add(usage, '明確說可以這樣寫', Number(sure), 1);
    if (wrong)
      tally.miss(
        usage,
        `${phrase} → ${structured.suggestions
          .slice(0, 3)
          .map(({ han }) => han)
          .join('、')}`,
        1,
      );
  }
}

/** 台語句子裡夾一個華語詞（伊足高興）：整段檢查有沒有標出來、第一個建議是不是原來的詞 */
function checkMandarin(context: ToolContext, rows: readonly Used[], tally: Tally): void {
  const usage = '整段檢查：台語句子裡夾華語詞';
  const { lexicon } = context;
  const questions = rows.flatMap(({ example }) => {
    const places: { before: string; word: string; want: string; after: string }[] = [];
    let before = '';
    const pieces = annotateHan(lexicon, example.han).lines.flat();
    pieces.forEach((piece, i) => {
      const han = typeof piece === 'string' ? piece : piece.han;
      const after = pieces
        .slice(i + 1)
        .map((p) => (typeof p === 'string' ? p : p.han))
        .join('');
      for (const owner of typeof piece === 'string' ? [] : lexicon.byHan(han)) {
        const entry = lexicon.entry(owner);
        for (const word of entry.mandarin) {
          // 華語詞本身就是詞目的（歡喜）不必改
          if (!HAN.test(word) || lexicon.byHan(word).length > 0 || example.mandarin.indexOf(word) < 0)
            continue;
          places.push({ before, word, want: stripHanMarks(entry.han), after });
        }
      }
      before += han;
    });
    return places.slice(0, 1);
  });
  for (const { before, word, want, after } of sample(questions, QUESTIONS.sentences)) {
    const { findings } = checkText(lexicon, parseText(before + word + after, 'plain'), {
      mode: 'taigi',
      minConfidence: 'low',
      customTerms: [],
    });
    const from = [...before].length;
    const on = findings.filter((f) =>
      f.occurrences.some(
        ({ column }) => column - 1 < from + [...word].length && column - 1 + [...f.found].length > from,
      ),
    );
    const first = on.some((f) => f.found === word && f.suggestions[0]?.han === want);
    const any = on.some((f) => f.found === word && f.suggestions.some(({ han }) => han === want));
    tally.add(usage, '標出來', Number(on.length > 0), 1);
    tally.add(usage, '第一個建議就是原來的詞', Number(first), 1);
    tally.add(usage, '建議裡有原來的詞', Number(any), 1);
    if (!any)
      tally.miss(
        usage,
        `${word} → ${
          on
            .map(
              (f) =>
                `${f.found}：${f.suggestions
                  .slice(0, 2)
                  .map(({ han }) => han)
                  .join('、')}`,
            )
            .join('；') || '沒標'
        }（${want}）`,
        1,
      );
  }
}

/** 對照表的借音寫法後面接著別的詞（甲意你）：建議裡有沒有正字。前後的詞取自例句 */
async function lookupWithin(context: ToolContext, examples: readonly ExampleRow[], tally: Tally) {
  const usage = '查詞：借音寫法連著別的詞';
  const { lexicon } = context;
  const next = new Map<string, string>();
  for (const { han } of examples) {
    for (const line of annotateHan(lexicon, han).lines) {
      line.forEach((word, i) => {
        const after = line[i + 1];
        if (typeof word === 'string' || typeof after !== 'object' || next.has(word.han)) return;
        next.set(word.han, after.han);
      });
    }
  }
  for (const [spelling, { targets, type }] of lexicon.variants) {
    const [target, ...more] = targets;
    const after = target && next.get(target.han);
    if (!target || more.length > 0 || !after || [...spelling].length < 2 || type === 'semantic') continue;
    const query = spelling + after;
    const { structured } = await lookupTool.run({ query, detail: 'brief', limit: 5 }, context);
    const found = [...structured.results, ...structured.suggestions].some(({ id }) => id === target.entryId);
    tally.add(usage, '建議裡有正字', Number(found), 1);
    if (!found) tally.miss(usage, `${query}（${target.han}）`, 1);
  }
}

/** 同一個華語詞的兩種寫法，都很常見。固定寫在這裡，不跟著程式的表變 */
const WRITTEN_TWO_WAYS =
  '濕溼 污汙 秘祕 曬晒 煙菸 占佔 念唸 鋪舖 週周 布佈 炮砲 遊游 畫劃 分份 姪侄 豔艷 裡裏 痺痹 姊姐 沙砂 注註 托託 升昇 拼拚 帳賬 鏽銹 嘗嚐 痠酸';

/** 換一個異體字，找到的前三名要相同 */
async function spelledOtherwise(
  { store }: ToolContext,
  words: readonly string[],
  tally: Tally,
): Promise<void> {
  const other = new Map(
    WRITTEN_TWO_WAYS.split(' ').flatMap(([a = '', b = '']) => [
      [a, b],
      [b, a],
    ]),
  );
  const first = async (query: string) => {
    const options = { scope: 'mandarin', limit: 3, offset: 0, includeExtended: true } as const;
    return (await store.search({ query, ...options })).hits.map(({ id }) => id).join();
  };
  // 兩種寫法都真的有人用：別的來源的華語欄寫另一種
  const db = new DatabaseSync(fileURLToPath(new URL('../build/taigi.sqlite', import.meta.url)), {
    readOnly: true,
  });
  const written = new Set(
    db
      .prepare('SELECT DISTINCT mandarin AS m FROM ext_entry')
      .all()
      .map(({ m }) => String(m)),
  );
  db.close();
  for (const word of words) for (const part of HAN.test(word) ? [word] : []) written.add(part);
  const swaps = words.flatMap((word) => {
    const swapped = [...word].map((char) => other.get(char) ?? char).join('');
    return HAN.test(word) && swapped !== word && written.has(swapped) ? [[word, swapped] as const] : [];
  });
  for (const [word, swapped] of swaps) {
    const same = (await first(word)) === (await first(swapped));
    tally.add('搜尋：換一個異體字的華語詞', '前三名相同', Number(same), 1);
    if (!same) tally.miss('搜尋：換一個異體字的華語詞', `${word}／${swapped}`, 1);
  }
}

/** 學科術語或地名：同一個寫法的全部讀音 */
function namesOf(source: 'moe-terms' | 'places'): { han: string; tls: string[] }[] {
  const db = new DatabaseSync(fileURLToPath(new URL('../build/taigi.sqlite', import.meta.url)), {
    readOnly: true,
  });
  const rows = db.prepare('SELECT han, tl FROM ext_entry WHERE source_id = ? ORDER BY id').all(source);
  db.close();
  const byHan = Map.groupBy(rows, ({ han }) => String(han));
  return [...byHan].map(([han, same]) => ({ han, tls: same.map(({ tl }) => String(tl)) }));
}

function open(dir: string, change: (file: LexiconFile) => LexiconFile = (file) => file): ToolContext {
  const text = (name: string) => readFileSync(join(dir, name), 'utf8');
  return {
    store: openSqliteStore(join(dir, 'taigi.sqlite')),
    lexicon: new Lexicon(change(JSON.parse(text('lexicon.json'))), JSON.parse(text('hanzi-pinyin.json'))),
    extended: new ExtendedLexicon(text('extended.tsv')),
    entryUrlTemplate: DEFAULT_ENTRY_URL,
  };
}

/** 用第 half 半的例句建資料庫，拿另一半來考 */
async function half(which: number, tally: Tally): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), 'taigi-coverage-'));
  try {
    build({
      outDir: dir,
      includeMandarinGloss: true,
      includeExtended: true,
      keepExample: (i) => i % 2 === which,
    });
    const context = open(dir);
    const { moe } = loadDictionary(false);
    const learned = new Set(
      moe.examples.filter((_, i) => i % 2 === which).map((x) => searchText(x.mandarin)),
    );
    const unseen = moe.examples.filter((x, i) => i % 2 !== which && !learned.has(searchText(x.mandarin)));
    const rows = [...usedEntries(moe, unseen)].map(([example, used]) => ({ example, used }));

    const linked = new Set<string>();
    const listed = new Set<string>();
    const db = new DatabaseSync(join(dir, 'taigi.sqlite'), { readOnly: true });
    // 有沒有對應詞條，只看辭典文字寫的；例句補進來的不算，否則考題會跟著做法變
    for (const { k } of db
      .prepare("SELECT DISTINCT term_key AS k FROM mandarin_term WHERE kind IN ('gloss', 'common', 'local')")
      .all())
      linked.add(String(k));
    for (const { k } of db
      .prepare(
        "SELECT DISTINCT mandarin_key AS k FROM ext_entry WHERE mandarin_key IS NOT NULL AND source_id != 'moe-terms'",
      )
      .all()) {
      if (HAN.test(String(k))) listed.add(String(k));
    }
    db.close();
    const known = new LongestMatch(new Set([...linked, ...listed]));
    const places = new Map<string, Used[]>();
    for (const row of rows) {
      for (const word of mandarinWords(row.example.mandarin, known)) {
        if (HAN.test(word)) places.set(word, [...(places.get(word) ?? []), row]);
      }
    }
    const common = [...places].sort(([a, x], [b, y]) => y.length - x.length || (a < b ? -1 : 1));
    const withEntry = common.filter(([word]) => linked.has(word)).slice(0, QUESTIONS.words);
    const without = common.filter(([word]) => !linked.has(word)).slice(0, QUESTIONS.words);
    await mandarinWord('搜尋：有對應詞條的華語詞', context, withEntry, tally);
    await mandarinWord('搜尋：沒有對應詞條的華語詞', context, without, tally);
    await lookupMandarin('查詞：有對應詞條的華語詞', context, withEntry, tally);
    await lookupMandarin('查詞：沒有對應詞條的華語詞', context, without, tally);
    await lookupPhrase(context, rows, tally);
    checkMandarin(context, rows, tally);
    await mixedSentences(context, sample(unseen, 400), tally);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

/** 不看例句的：用整份資料考 */
async function whole(tally: Tally): Promise<void> {
  const dir = fileURLToPath(new URL('../build/', import.meta.url));
  const context = open(dir);
  const { lexicon, store } = context;
  const { variants } = JSON.parse(readFileSync(join(dir, 'lexicon.json'), 'utf8')) as LexiconFile;
  const blank = open(dir, (file) => ({ ...file, variants: [] }));
  for (const [variant, type, , , , targets] of variants) {
    const [only, ...rest] = targets;
    if (!only || rest.length > 0 || lexicon.byHan(variant).length > 0) continue;
    const { structured } = await lookupTool.run({ query: variant, detail: 'brief', limit: 5 }, blank);
    const shown = [...structured.results, ...structured.suggestions].map(({ han }) => stripHanMarks(han));
    const ok = shown.includes(stripHanMarks(only[1]));
    tally.add('查詞：沒看過的借音字', '建議裡有正字', Number(ok), 1);
    if (!ok)
      tally.miss(
        '查詞：沒看過的借音字',
        `${variant} → ${shown.slice(0, 3).join('、')}（${only[1]}）${type}`,
        1,
      );
  }
  const { moe, gloss } = loadDictionary(true);
  await lookupWithin(context, moe.examples, tally);
  const terms = [...new Set([...(gloss?.terms.values() ?? [])].flat())].sort();
  await spelledOtherwise(context, terms, tally);
  await simplified(context, terms, tally);
  await lookupEntries(context, moe, tally);
  await exampleText(context, moe, tally);
  const without = (rows: ReadonlySet<string>) =>
    open(dir, (file) => ({ ...file, variants: file.variants.filter(([variant]) => !rows.has(variant)) }));
  await soundMatches(without, variants, moe, tally);
  conversions(moe, tally);
  // 附錄的名稱拿掉，當成沒收；姓氏留著
  const isName = (id: number) => {
    const entry = moe.entries.get(id);
    return entry?.type === '附錄' && !entry.categories.startsWith('全部,');
  };
  const nameless = open(dir, (file) => ({ ...file, entries: file.entries.filter(([id]) => !isName(id)) }));
  const translated = namesOf('moe-terms');
  properNames(nameless, moe, translated, tally);
  wholeNames(context, moe, { 學科術語: translated, 地名: namesOf('places') }, tally);
  const entries = sample(
    [...moe.entries.values()].filter((e) => e.type === '主詞目'),
    400,
  );
  for (const entry of entries) {
    const han = stripHanMarks(entry.han);
    for (const scope of ['headword', 'all'] as const) {
      if ([...han].length < 2) continue;
      const { hits } = await store.search({ query: han, scope, limit: 5, offset: 0, includeExtended: false });
      const ok = hits
        .slice(0, scope === 'headword' ? 1 : 5)
        .some(({ id }) => id !== null && searchKey(moe.entries.get(id)?.han ?? '') === searchKey(han));
      tally.add('搜尋：詞目', scope === 'headword' ? '找詞目，第一名' : '全部都找，前五名', Number(ok), 1);
      if (!ok) tally.miss('搜尋：詞目', `${han}（${scope}）`, 1);
    }
  }
  for (const sense of sample(
    moe.senses.filter((s) => [...s.definition].length >= 12),
    400,
  )) {
    const clause = sense.definition
      .split(/[\p{P}\p{S}\p{Z}\s]+/u)
      .find((part) => HAN.test(part) && [...part].length >= 5);
    if (!clause) continue;
    const { hits } = await store.search({
      query: clause,
      scope: 'definition',
      limit: 50,
      offset: 0,
      includeExtended: false,
    });
    const ok = hits.some(({ id }) => id === sense.entryId);
    tally.add('搜尋：釋義裡的一段話', '找得到', Number(ok), 1);
    if (!ok) tally.miss('搜尋：釋義裡的一段話', clause, 1);
  }
}

/** 少一題是起伏；超過一題、而且超過半個百分點才算退步。整種用法不見了也算 */
export function regressions(before: Scores, after: Scores): string[] {
  return Object.entries(before).flatMap(([usage, metrics]) =>
    Object.entries(metrics).flatMap(([metric, [was, of]]) => {
      const [right, total] = after[usage]?.[metric] ?? [0, 0];
      const lost = was / of - (total > 0 ? right / total : 0);
      return lost > 0.005 && lost * of > 1.5
        ? [`${usage}／${metric}：${percent([was, of])} → ${percent([right, total || 1])}`]
        : [];
    }),
  );
}

const percent = ([right, total]: readonly [number, number]) => `${((100 * right) / total).toFixed(1)}%`;

async function main(): Promise<void> {
  const { values } = parseArgs({
    options: {
      list: { type: 'string', default: '0' },
      sample: { type: 'string', default: '0' },
      part: { type: 'string' },
      check: { type: 'boolean', default: false },
      save: { type: 'boolean', default: false },
    },
  });
  if (values.part !== undefined) {
    const tally = new Tally();
    await (values.part === 'whole' ? whole(tally) : half(Number(values.part), tally));
    console.log(JSON.stringify({ scores: tally.scores, misses: tally.misses, places: tally.places }));
    return;
  }
  const self = fileURLToPath(import.meta.url);
  const parts = await Promise.all(
    ['0', '1', 'whole'].map(async (part) => {
      const { stdout } = await promisify(execFile)(
        process.execPath,
        [...process.execArgv, self, '--part', part],
        {
          maxBuffer: 1 << 26,
        },
      );
      return JSON.parse(stdout.trim().split('\n').at(-1) ?? '') as Pick<
        Tally,
        'scores' | 'misses' | 'places'
      >;
    }),
  );
  const total: Scores = {};
  for (const { scores } of parts) {
    for (const [usage, metrics] of Object.entries(scores)) {
      for (const [metric, score] of Object.entries(metrics)) sumInto(total, usage, metric, score);
    }
  }
  const before: Scores = existsSync(BASELINE) ? JSON.parse(readFileSync(BASELINE, 'utf8')) : {};
  for (const [usage, metrics] of Object.entries(total)) {
    console.log(usage);
    for (const [metric, score] of Object.entries(metrics)) {
      const old = before[usage]?.[metric];
      const change = old && percent(old) !== percent(score) ? `　← ${percent(old)}` : '';
      console.log(`  ${metric} ${percent(score)}（${score.join('／')}）${change}`);
    }
    const missed = new Map<string, number>();
    for (const { misses } of parts)
      for (const [what, n] of misses[usage] ?? []) missed.set(what, (missed.get(what) ?? 0) + n);
    const worst = [...missed].sort((a, b) => b[1] - a[1]).slice(0, Number(values.list));
    if (worst.length > 0) console.log(worst.map(([what, n]) => `    ${n}　${what}`).join('\n'));
    const places = Number(values.sample) > 0 ? parts.flatMap((part) => part.places[usage] ?? []) : [];
    for (const place of sample(places, Number(values.sample))) console.log(`    ・${place}`);
  }
  const worse = regressions(before, total);
  if (worse.length > 0) console.log(`\n比基線退步：\n  ${worse.join('\n  ')}`);
  if (values.check && worse.length > 0) process.exitCode = 1;
  if (values.save) writeFileSync(BASELINE, `${JSON.stringify(total, null, 2)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
