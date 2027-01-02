/**
 * 成績單：一次算出以音找字與整段檢查的全部數字，和上一次收下的基線比較（docs/12-optimization.md 第 3 節）。
 *   npm run score                 重建資料、量測、和基線比較
 *   npm run score -- --failures   另外列出調校用題庫的失敗題與原因
 *   npm run score -- --save       存成新的基線（收下改動時才用）
 *   npm run score -- --start      存成新的基線，並當成新一輪的起點（累計的上限照它算）
 *   npm run score -- --reuse      用上一次建好的資料，只改了排序、沒有改建置會用到的東西時才可以用
 *   npm run score -- --ceilings   另外列出每個假設最多能救回幾題（第 4 節的關卡）
 * 驗收用題庫只印總數。結果另外寫到 build/scorecard/scorecard.json。
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { PinyinFile } from '../src/core/hanzi.ts';
import type { LexiconFile } from '../src/core/lexicon.ts';
import { build, loadDictionary } from './build-data.ts';
import type { Sentence } from './lib/exam.ts';
import { exampleExam } from './lib/example-exam.ts';
import { type Failure, type Material, REASONS, type Reason, Scorecard } from './lib/scorecard.ts';
import { usageExam } from './lib/terms.ts';

const OUT = 'build/scorecard';
const BASELINE = 'tests/golden/scorecard.json';
/** 三個調校用題庫，量法相同 */
const BANKS = { sound_match: '原題庫', sound_match_more: '後來加的列', sound_match_new: '最近加的列' };

type Json = number | string | Json[] | { [key: string]: Json };

function load(): Material & { sentences: readonly Sentence[] } {
  const read = <T>(name: string) => JSON.parse(readFileSync(join(OUT, name), 'utf8')) as T;
  const db = new DatabaseSync(join(OUT, 'taigi.sqlite'), { readOnly: true });
  const column = (sql: string) =>
    db
      .prepare(sql)
      .all()
      .map((row) => String(row.text));
  const sentences = db
    .prepare('SELECT han, tl FROM example ORDER BY id')
    .all()
    .map((row) => ({ han: String(row.han), tl: String(row.tl) }));
  const material = {
    file: read<LexiconFile>('lexicon.json'),
    pinyin: read<PinyinFile>('hanzi-pinyin.json'),
    examples: sentences.map(({ han }) => han),
    sentences,
    mandarin: [
      ...column('SELECT mandarin AS text FROM example WHERE mandarin IS NOT NULL ORDER BY id'),
      ...column('SELECT definition AS text FROM sense ORDER BY id'),
    ],
  };
  const counts = (sql: string) =>
    new Map(
      db
        .prepare(sql)
        .all()
        .map((row) => [Number(row.id), Number(row.n)]),
    );
  const signals = {
    dialects: counts('SELECT entry_id AS id, max(dialects) AS n FROM mandarin_term GROUP BY entry_id'),
    examples: counts('SELECT entry_id AS id, count(*) AS n FROM example GROUP BY entry_id'),
    extended: counts(
      "SELECT moe_entry_id AS id, count(DISTINCT source_id) AS n FROM ext_entry WHERE moe_entry_id IS NOT NULL AND source_id != 'moe-terms' GROUP BY moe_entry_id",
    ),
  };
  const linked = new Map<string, number[]>();
  for (const { key, id } of db
    .prepare(
      "SELECT DISTINCT mandarin_key AS key, moe_entry_id AS id FROM ext_entry WHERE mandarin_key IS NOT NULL AND moe_entry_id IS NOT NULL AND source_id != 'moe-terms'",
    )
    .all()) {
    linked.set(String(key), [...(linked.get(String(key)) ?? []), Number(id)]);
  }
  db.close();
  return { ...material, signals, linked };
}

function measure() {
  const material = load();
  const card = new Scorecard(material);
  const failures: Record<string, Failure[]> = {};
  const banks = Object.entries(BANKS).map(([name, title]) => {
    const { failures: failed, ...rest } = card.bank(name);
    failures[title] = failed;
    return [title, rest] as const;
  });
  const { failures: missed, ...leaveOneOut } = card.leaveOneOut();
  failures.逐列拿掉 = missed;
  const total = [0, 1, 2, 3].map((k) => banks.reduce((sum, [, bank]) => sum + (bank.single[k] ?? 0), 0));
  const { moe, gloss } = loadDictionary();
  const search = usageExam(moe, gloss);
  return {
    scores: {
      調校用: {
        三個題庫合計: total,
        ...Object.fromEntries(banks),
        原題庫有提示: card.hinted(),
        逐列拿掉: leaveOneOut,
      },
      沒看過的例句: exampleExam(material.file, material.pinyin, material.sentences),
      驗收用: card.unseen(),
      防護用: card.guard(),
      用華語找台語: { 不看例句: search.plain, 看另一半例句: search.learned },
    },
    timing: card.timing(),
    failures,
    ceilings: () => card.ceilings(Object.keys(BANKS)),
  };
}

const rate = (part = 0, total = 1) => `${part}（${((100 * part) / total).toFixed(1)}%）`;
const tops = ([first, five, ten, total]: readonly number[]) =>
  `前 1 名 ${rate(first, total)}　前 5 名 ${rate(five, total)}　前 10 名 ${rate(ten, total)}　共 ${total} 題`;
const cuts = ([boundaries, first, five, total]: readonly number[]) =>
  `切點正確 ${rate(boundaries, total)}　首選全對 ${first}　前五名都有 ${five}　共 ${total} 題`;
const checks = ([correct = 0, different = 0, silent = 0]: readonly number[]) =>
  `建議正確 ${rate(correct, correct + different + silent)}　建議不同 ${different}　沒標出來 ${silent}`;

function print({ scores, timing }: ReturnType<typeof measure>): void {
  const { 調校用: tuning, 沒看過的例句: fresh, 驗收用: unseen, 防護用: guard, 用華語找台語: search } = scores;
  const row = (title: string, text: string) => console.log(`  ${title}：${text}`);
  console.log('\n調校用');
  row('★ 三個題庫合計，單一詞、沒有提示', tops(tuning.三個題庫合計));
  for (const title of Object.values(BANKS)) {
    const bank = (tuning as unknown as Record<string, ReturnType<Scorecard['bank']>>)[title];
    if (!bank) continue;
    row(`${title}，單一詞`, tops(bank.single));
    row(`${title}，單一詞，經過工具（不含對照表）`, tops(bank.tool));
    row(`${title}，多詞`, cuts(bank.cuts));
    for (const [kind, list] of Object.entries(bank.tl)) row(`${title}，拼音 ${kind}`, tops(list));
  }
  row('原題庫，單一詞，有提示', tops(tuning.原題庫有提示.single));
  row('原題庫，多詞，有提示', cuts(tuning.原題庫有提示.cuts));
  row('★ 逐列拿掉，「伊講○○」', checks(tuning.逐列拿掉.fixed));
  row('逐列拿掉，建議不同但逐段換完就是正字', `${tuning.逐列拿掉.piecewise} 列`);
  row('逐列拿掉，辭典例句', checks(tuning.逐列拿掉.inExample));
  console.log('\n沒看過的例句（一半統計、另一半考，兩半輪流；對照表的二、三字寫法都拿掉）');
  const [first, different, silent] = fresh.spelled;
  const sentences = first + different + silent;
  row('★ 換成借音寫法，第一個建議就是正字', `${rate(first, sentences)}　共 ${sentences} 句`);
  row('標出來但第一個建議不是', `${different}　沒標出來 ${silent}`);
  row('至少找到一句的寫法', rate(...fresh.rows));
  row('本來就是正字，回報了幾處', String(fresh.falseAlarms));
  console.log('\n只有拼音，換成漢字（同樣的兩半輪流；每一段的第一個候選接起來）');
  for (const [name, { sentences, whole, listed, chars, right }] of Object.entries(fresh.romanized)) {
    row(
      `${name.startsWith('整句') ? '★ ' : ''}${name}`,
      `全對 ${rate(whole, sentences)}　每段前五個都有 ${rate(listed, sentences)}　字 ${rate(right, chars)}　共 ${sentences} 題`,
    );
  }
  console.log('\n驗收用（只看總數）');
  row('單一詞，沒有提示', tops(unseen.single));
  row('單一詞，有提示', tops(unseen.hinted));
  row('多詞，有提示', cuts(unseen.cuts));
  row('整段檢查', checks(unseen.check));
  console.log('\n防護用（回報處數）');
  const counts = {
    mandarinScan: '華語文字 scan',
    examplesScan: '正字例句 scan',
    examplesTaigi: '正字例句 taigi',
  };
  for (const [key, title] of Object.entries(counts)) {
    const { high, medium, low } = guard[key as keyof typeof counts];
    row(title, `high ${high}　medium ${medium}　low ${low}`);
  }
  console.log('\n用華語找台語（辭典例句一半統計、另一半考，兩半輪流）');
  const [times = 1] = search.看另一半例句.slice(1);
  row('★ 第一名就是那一句用的詞條', `${rate(search.看另一半例句[0], times)}　共 ${times} 次`);
  row('不看例句時', rate(search.不看例句[0], times));
  console.log('\n時間（毫秒，只比較前後）');
  row('以音找字', String(timing.sound));
  row('整段檢查', String(timing.check));
  row('固定的一段運算（這台機器現在多快）', String(timing.machine));
}

function printFailures(failures: Record<string, Failure[]>): void {
  for (const [title, list] of Object.entries(failures)) {
    console.log(`\n${title}：沒答對的 ${list.length} 題`);
    for (const reason of Object.keys(REASONS) as Reason[]) {
      const some = list.filter((f) => f.reason === reason);
      if (some.length === 0) continue;
      console.log(`  ${REASONS[reason]}：${some.length} 題`);
      for (const { q, want, detail } of some) console.log(`    ${q} → ${want}　${detail}`);
    }
  }
}

function printCeilings({ scores, ceilings }: ReturnType<typeof measure>): void {
  console.log('\n以音找字：每個假設最多救回幾題（單一詞，沒有提示）');
  for (const { name, most, weight, rescued, broken, validated } of ceilings()) {
    console.log(
      `  ${name}：上限 ${most}；係數 ${weight} 時救回 ${rescued}、弄錯 ${broken}，輪流驗證淨增 ${validated}`,
    );
  }
  const { reachable, piecewise } = scores.調校用.逐列拿掉;
  console.log('\n整段檢查：沒答對的列裡，正解在聲音候選前三個的（「伊講○○」）');
  console.log(`  寫法本身是詞目或華語詞：${reachable.word}`);
  console.log(`  一串單字，聲音猜測沒有回報或只回報一部分：${reachable.run}`);
  console.log(`  有標出來，但正解不在建議裡：${reachable.behind}`);
  console.log(`  寫法超過 4 個字，或距離要放寬到 0.5 才進前三個：${reachable.looser}`);
  console.log(`  不必救：逐段換成第一個建議就是正字的 ${piecewise} 列`);
}

/** 不一樣的每一項：路徑、原本、現在 */
function* changes(before: Json | undefined, after: Json | undefined, path = ''): Generator<string> {
  if (JSON.stringify(before) === JSON.stringify(after)) return;
  const isTree = (x: Json | undefined): x is { [key: string]: Json } =>
    typeof x === 'object' && !Array.isArray(x);
  if (isTree(before) && isTree(after)) {
    for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
      yield* changes(before[key], after[key], path ? `${path}／${key}` : key);
    }
  } else yield `${path}：${JSON.stringify(before) ?? '沒有'} → ${JSON.stringify(after) ?? '沒有'}`;
}

interface Baseline {
  scores: ReturnType<typeof measure>['scores'];
  timing: Timing;
  /** 這一輪開始之前。存新的基線時不動，累計的上限照它算 */
  start: { low: number; timing: Timing };
}
type Timing = ReturnType<Scorecard['timing']>;

/** 時間是開始前的百分之幾。開始前也量了機器快慢（machine）的話，先把這台機器現在比當時快或慢換算掉 */
function percent(now: Timing, start: Partial<Timing>, key: 'sound' | 'check'): number {
  const speed = start.machine && now.machine ? start.machine / now.machine : 1;
  return Math.round((100 * now[key] * speed) / (start[key] ?? now[key]));
}

type Banks = Record<string, ReturnType<Scorecard['bank']> | undefined>;

/** 照 docs/12-optimization.md 第 5 節，不收的理由；沒有理由就可以收（完整的測試另外跑） */
function objections(
  { scores, timing }: ReturnType<typeof measure>,
  { scores: old, start }: Baseline,
): string[] {
  const out: string[] = [];
  const { 調校用: tuning, 沒看過的例句: fresh, 驗收用: unseen, 防護用: guard } = scores;
  const gainA = (tuning.三個題庫合計[0] ?? 0) - (old.調校用.三個題庫合計[0] ?? 0);
  // 只加依據、不改聲音比對的（接上別的資料），上面那一項量不到，看經過工具的
  const throughTool = (card: unknown) =>
    Object.values(BANKS).reduce((sum, title) => sum + ((card as Banks)[title]?.tool[0] ?? 0), 0);
  const gainTool = throughTool(tuning) - throughTool(old.調校用);
  const gainB = tuning.逐列拿掉.fixed[0] - old.調校用.逐列拿掉.fixed[0];
  const [found, times] = scores.用華語找台語.看另一半例句;
  const gainC = (100 * (found - old.用華語找台語.看另一半例句[0])) / times;
  // 存檔的基線可能還沒有這一項
  const before = (old as Partial<typeof old>).沒看過的例句;
  const gainD = before ? fresh.spelled[0] - before.spelled[0] : 0;
  const wholes = (romanized?: typeof fresh.romanized) =>
    romanized ? romanized['整句，帶調'].whole + romanized['整句，不帶調'].whole : 0;
  const gainE = before?.romanized ? wholes(fresh.romanized) - wholes(before.romanized) : 0;
  if (Math.max(gainA, gainTool, gainB) < 2 && gainC < 1 && gainD < 17 && gainE < 12) {
    out.push(
      `主要指標沒有進步（以音找字 ${gainA} 題、經過工具 ${gainTool} 題、整段檢查 ${gainB} 列，要 2；用華語找台語 ${gainC.toFixed(1)} 個百分點，要 1；沒看過的例句 ${gainD} 句，要 17；整句拼音 ${gainE} 句，要 12）`,
    );
  }
  if (gainC < -0.5) out.push(`用華語找台語退步 ${(-gainC).toFixed(1)} 個百分點`);
  if (gainD < -8) out.push(`沒看過的例句退步 ${-gainD} 句`);
  if (gainE < -6) out.push(`整句拼音退步 ${-gainE} 句`);
  if (before && fresh.falseAlarms > before.falseAlarms) {
    out.push(`沒看過的例句誤報 ${fresh.falseAlarms} 處，原本 ${before.falseAlarms}`);
  }

  /** 每一項退步超過 allowed 題的。ranks、outcomes 是逐題的紀錄，不是指標 */
  const worse = function* (before: Json, after: Json, allowed: number, path: string): Generator<string> {
    if (Array.isArray(before) && Array.isArray(after)) {
      // 整段檢查的「建議不同」「沒標出來」多少都可以，只看建議正確
      const checks = /check|fixed|inExample/.test(path);
      for (const [i, value] of before.entries()) {
        if (checks && i > 0) break;
        if (Number(after[i]) < Number(value) - allowed) yield `${path} 第 ${i + 1} 欄 ${value} → ${after[i]}`;
      }
    } else if (typeof before === 'object' && typeof after === 'object') {
      for (const [key, value] of Object.entries(before)) {
        if (key === 'ranks' || key === 'outcomes') continue;
        yield* worse(value, (after as Record<string, Json>)[key] ?? 0, allowed, `${path}／${key}`);
      }
    }
  };
  out.push(...worse(old.調校用 as unknown as Json, tuning as unknown as Json, 1, '調校用'));
  const overfit = [...worse(old.驗收用 as unknown as Json, unseen as unknown as Json, 0, '驗收用')];
  if (overfit.length > 0) out.push(`調過頭：${overfit.join('；')}`);

  // 上限與 docs/08-testing.md 相同；華語文字的 low 不超過開始前的 105%
  const limits = {
    mandarinScan: { high: 0, medium: 1, low: Math.floor(start.low * 1.05) },
    examplesScan: { high: 0, medium: 0, low: 64 },
    examplesTaigi: { high: 0, medium: 10, low: 20 },
  };
  for (const [name, limit] of Object.entries(limits)) {
    const counts = guard[name as keyof typeof limits];
    for (const level of ['high', 'medium', 'low'] as const) {
      if (counts[level] > limit[level])
        out.push(`${name} 的 ${level} 是 ${counts[level]}，上限 ${limit[level]}`);
    }
  }
  for (const key of ['sound', 'check'] as const) {
    const share = percent(timing, start.timing, key);
    if (share > 120) out.push(`${key} 的時間是開始前的 ${share}%，上限 120%`);
  }
  return out;
}

/** 一行一個欄位，數字的陣列不拆行，看差異比較清楚 */
const format = (value: unknown) =>
  `${JSON.stringify(value, null, 1).replace(/\[[\d,\s]+\]/g, (list) => list.replace(/\s+/g, ''))}\n`;

function main(args: readonly string[]): void {
  if (!args.includes('--reuse')) {
    build({ outDir: OUT, includeMandarinGloss: true, includeExtended: true });
  }
  const result = measure();
  print(result);
  if (args.includes('--failures')) printFailures(result.failures);
  if (args.includes('--ceilings')) printCeilings(result);
  const { scores, timing } = result;
  mkdirSync(OUT, { recursive: true });
  writeFileSync(join(OUT, 'scorecard.json'), format({ scores, timing }));
  const old = existsSync(BASELINE) ? (JSON.parse(readFileSync(BASELINE, 'utf8')) as Baseline) : null;
  if (old) {
    const list = [...changes(old.scores as unknown as Json, scores as unknown as Json)];
    console.log(`\n和基線比較：${list.length > 0 ? `${list.length} 項不同` : '完全相同'}`);
    for (const line of list) console.log(`  ${line}`);
    const ratio = (key: 'sound' | 'check') => `${percent(timing, old.start.timing, key)}%`;
    const adjusted = old.start.timing.machine ? '（已依這台機器當下的快慢換算）' : '';
    console.log(`時間是這一輪開始前的：以音找字 ${ratio('sound')}、整段檢查 ${ratio('check')}${adjusted}`);
    const against = objections(result, old);
    console.log(
      against.length > 0 ? `不收：\n  ${against.join('\n  ')}` : '成績單這一關可以收，接著跑完整的測試',
    );
  }
  if (args.includes('--save') || args.includes('--start')) {
    const fresh = { low: scores.防護用.mandarinScan.low, timing };
    const start = args.includes('--start') || !old ? fresh : old.start;
    writeFileSync(BASELINE, format({ scores, timing, start }));
    console.log(`\n已存成基線：${BASELINE}`);
  }
}

main(process.argv.slice(2));
