/**
 * AI 實測，重複很多輪：讓命令列的 Claude Code 把本機的伺服器當成原生連上的工具，回答 tests/ai/tasks.json。
 * 同一個版本每一輪的結果起伏很大，要比較兩個版本時，各跑 8 輪再比平均（docs/08-testing.md 第 6 節）。
 *   AI_MODEL=模型 node scripts/test-ai.ts [--runs 8] [--jobs 4] 提交 [提交…]   先建好每個提交的資料，再逐輪作答
 *   node scripts/test-ai.ts --summary 提交 [提交…]                             只重新統計已經跑完的
 *   加上 --group 字幕檔                                                        只跑這一組，可以重複
 * 提交是 git 認得的任何寫法；「.」是現在的工作目錄（重跑前先刪掉 build/ai/work，否則沿用上次的回答）。
 * 紀錄放在 build/ai/，不進版本庫。中斷後再執行會接著跑沒完成的。每一輪都會用到 AI 的額度。
 */
import { execFileSync, spawn } from 'node:child_process';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { type Answer, grade, parseAnswers, prompts, type Task } from './grade-ai.ts';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const OUT = join(ROOT, 'build/ai');
const TOOLS = ['lookup', 'search', 'sound_match', 'check_text', 'convert'];
const PREFIX = 'mcp__taigi__taigi_';
const MAX_MINUTES = 15;

interface Version {
  /** 使用者寫的名稱 */
  label: string;
  dir: string;
}

/** 一輪裡一組題目的紀錄 */
export interface Session {
  answers: Map<string, Answer>;
  /** 從紀錄讀出來的工具呼叫次數，不是 AI 自己說的 */
  calls: Map<string, number>;
  /** 每個工具一共送了幾個字 */
  sent: Map<string, number>;
  /** 花了幾秒 */
  seconds: number;
  /** AI 一共寫了多少（token），送給工具的文字也算在內 */
  written: number;
}

/** 讀命令列工具的 stream-json 紀錄；沒有順利結束的是 null */
export function readSession(log: string): Session | null {
  const calls = new Map<string, number>();
  const sent = new Map<string, number>();
  let [seconds, written] = [0, 0];
  let result: string | null = null;
  for (const line of log.split('\n')) {
    let event: {
      type?: string;
      subtype?: string;
      is_error?: boolean;
      result?: string;
      duration_ms?: number;
      usage?: { output_tokens?: number };
      message?: { content?: unknown };
    };
    try {
      event = JSON.parse(line);
    } catch {
      continue; // 空行，或中斷時沒寫完的一行
    }
    const content = event.type === 'assistant' ? event.message?.content : null;
    for (const part of Array.isArray(content) ? content : []) {
      if (part.type !== 'tool_use' || !String(part.name).startsWith(PREFIX)) continue;
      const tool = String(part.name).slice(PREFIX.length);
      calls.set(tool, (calls.get(tool) ?? 0) + 1);
      const texts = Object.values(part.input ?? {}).filter((value) => typeof value === 'string');
      sent.set(tool, (sent.get(tool) ?? 0) + texts.join('').length);
    }
    if (event.type === 'result' && event.subtype === 'success' && !event.is_error) {
      result = event.result ?? '';
      seconds = (event.duration_ms ?? 0) / 1_000;
      written = event.usage?.output_tokens ?? 0;
    }
  }
  return result ? { answers: parseAnswers(result), calls, sent, seconds, written } : null;
}

export interface Summary {
  /** 每一輪答對幾題 */
  scores: number[];
  mean: number;
  /** 標準差（樣本） */
  deviation: number;
  /** 每一題有幾輪答對 */
  passed: Map<string, number>;
  /** 平均每輪每個工具呼叫幾次、送幾個字 */
  calls: Map<string, number>;
  sent: Map<string, number>;
  /** 平均每輪花幾秒、寫多少 */
  seconds: number;
  written: number;
  /** 平均每輪指對幾處（題目的 must_lines） */
  found: number;
}

/** 每一輪是各組的紀錄 */
export function summarize(tasks: readonly Task[], runs: readonly (readonly Session[])[]): Summary {
  const passed = new Map(tasks.map(({ id }) => [id, 0]));
  const average = (count: (session: Session) => ReadonlyMap<string, number>) => {
    const totals = new Map<string, number>();
    for (const [tool, n] of runs.flat().flatMap((s) => [...count(s)])) {
      totals.set(tool, (totals.get(tool) ?? 0) + n / runs.length);
    }
    return totals;
  };
  const each = (value: (session: Session) => number) =>
    runs.flat().reduce((sum, s) => sum + value(s), 0) / Math.max(1, runs.length);
  let found = 0;
  const scores = runs.map((sessions) => {
    const answers = new Map(sessions.flatMap((s) => [...s.answers]));
    const graded = tasks.map((task) => ({ id: task.id, ...grade(task, answers.get(task.id)) }));
    const right = graded.filter(({ ok }) => ok);
    for (const { id } of right) passed.set(id, (passed.get(id) ?? 0) + 1);
    found += graded.reduce((sum, g) => sum + g.found, 0) / runs.length;
    return right.length;
  });
  const mean = scores.reduce((a, b) => a + b, 0) / Math.max(1, scores.length);
  const squares = scores.reduce((sum, score) => sum + (score - mean) ** 2, 0);
  return {
    scores,
    mean,
    deviation: Math.sqrt(squares / Math.max(1, scores.length - 1)),
    passed,
    calls: average((s) => s.calls),
    sent: average((s) => s.sent),
    seconds: each((s) => s.seconds),
    written: each((s) => s.written),
    found,
  };
}

/** 準備一個版本的程式與資料；已經有的不重做 */
function prepare(name: string): Version {
  if (name === '.') return { label: '工作目錄', dir: join(OUT, 'work') };
  const git = (...args: string[]) => execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
  const commit = git('rev-parse', '--verify', `${name}^{commit}`);
  return { label: name, dir: join(OUT, commit.slice(0, 12)) };
}

function install({ label, dir }: Version): void {
  const repo = join(dir, 'repo');
  if (existsSync(repo)) return;
  console.log(`準備 ${label} 的程式與資料……`);
  const partial = `${repo}.partial`;
  rmSync(partial, { recursive: true, force: true });
  mkdirSync(partial, { recursive: true });
  if (label === '工作目錄') {
    for (const name of ['src', 'scripts', 'data', 'site', 'package.json']) {
      cpSync(join(ROOT, name), join(partial, name), { recursive: true });
    }
  } else {
    const tar = join(dir, 'source.tar');
    const commit = execFileSync('git', ['rev-parse', `${label}^{commit}`], { cwd: ROOT, encoding: 'utf8' });
    execFileSync('git', ['archive', '-o', tar, commit.trim()], { cwd: ROOT });
    execFileSync('tar', ['-xf', tar, '-C', partial]);
    rmSync(tar);
    // 這份來源檔不在版本庫裡
    symlinkSync(join(ROOT, 'data/sources/chhoetaigi'), join(partial, 'data/sources/chhoetaigi'));
  }
  symlinkSync(join(ROOT, 'node_modules'), join(partial, 'node_modules'));
  execFileSync(process.execPath, ['--disable-warning=ExperimentalWarning', 'scripts/build-data.ts'], {
    cwd: partial,
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  renameSync(partial, repo);
  const args = ['--disable-warning=ExperimentalWarning', join(repo, 'src/stdio.ts')];
  const config = { mcpServers: { taigi: { command: process.execPath, args } } };
  writeFileSync(join(dir, 'mcp.json'), JSON.stringify(config));
}

const logFile = ({ dir }: Version, run: number, group: number) => join(dir, `run-${run}`, `${group}.jsonl`);
const readLog = (file: string) => (existsSync(file) ? readSession(readFileSync(file, 'utf8')) : null);

/** 一組題目一個全新的對話，在空的資料夾裡，只准用這五個工具 */
function ask(version: Version, model: string, prompt: string, file: string, cwd: string): Promise<void> {
  mkdirSync(join(file, '..'), { recursive: true });
  const allowed = [...TOOLS.map((tool) => PREFIX + tool), 'ToolSearch'];
  const args = [
    ...['-p', prompt, '--model', model, '--mcp-config', join(version.dir, 'mcp.json'), '--strict-mcp-config'],
    ...['--output-format', 'stream-json', '--verbose', '--allowedTools', ...allowed],
  ];
  return new Promise((done, fail) => {
    const child = spawn('claude', args, {
      cwd,
      stdio: ['ignore', 'pipe', 'inherit'],
      timeout: MAX_MINUTES * 60_000,
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (chunk: Buffer) => chunks.push(chunk));
    child.on('error', fail);
    child.on('close', () => {
      writeFileSync(file, Buffer.concat(chunks));
      done();
    });
  });
}

/** 這幾組（題目檔裡的第幾組）都有回答的那幾輪 */
function completed(version: Version, groups: readonly number[]): Session[][] {
  if (!existsSync(version.dir)) return [];
  return readdirSync(version.dir)
    .flatMap((name) => /^run-(\d+)$/.exec(name)?.[1] ?? [])
    .map(Number)
    .sort((a, b) => a - b)
    .map((run) => groups.flatMap((g) => readLog(logFile(version, run, g)) ?? []))
    .filter((sessions) => sessions.length === groups.length);
}

interface Sheet {
  /** 題目檔裡的第幾組，也是紀錄的檔名 */
  index: number;
  group: string;
  prompt: string;
}

function print(all: readonly Task[], versions: readonly Version[], sheets: readonly Sheet[]): void {
  const groups = sheets.map(({ group }) => group);
  const tasks = all.filter(({ group }) => groups.includes(group));
  const marks = tasks.reduce((sum, { must_lines }) => sum + (must_lines?.length ?? 0), 0);
  const results = versions.map((v) => ({
    ...v,
    ...summarize(
      tasks,
      completed(
        v,
        sheets.map(({ index }) => index),
      ),
    ),
  }));
  for (const { label, scores, mean, deviation, calls, sent, seconds, written, found } of results) {
    const used = [...calls]
      .map(([tool, n]) => `${tool} ${n.toFixed(1)} 次 ${Math.round(sent.get(tool) ?? 0)} 字`)
      .join('、');
    console.log(`${label}：${scores.length} 輪，各輪答對 ${scores.join('、')}`);
    console.log(
      `  平均 ${mean.toFixed(2)}／${tasks.length}（標準差 ${deviation.toFixed(2)}）；每輪呼叫 ${used}`,
    );
    console.log(
      `  每輪 ${Math.round(seconds)} 秒，AI 寫了 ${Math.round(written)} token${marks > 0 ? `；字幕檔指對 ${found.toFixed(1)}／${marks} 處` : ''}`,
    );
  }
  console.log(`\n各組平均答對題數（${versions.map((v) => v.label).join(' → ')}）`);
  for (const group of groups) {
    const ids = tasks.filter((t) => t.group === group).map((t) => t.id);
    const means = results.map(({ passed, scores }) =>
      (ids.reduce((sum, id) => sum + (passed.get(id) ?? 0), 0) / Math.max(1, scores.length)).toFixed(2),
    );
    console.log(`  ${group}：${means.join(' → ')}`);
  }
  console.log('\n每一題答對的輪數，只列不是全對的');
  for (const { id, group } of tasks) {
    if (results.every(({ passed, scores }) => passed.get(id) === scores.length)) continue;
    const rounds = results.map(({ passed, scores }) => `${passed.get(id)}／${scores.length}`);
    console.log(`  ${id} ${group}：${rounds.join(' → ')}`);
  }
}

async function main(): Promise<number> {
  const { values, positionals } = parseArgs({
    allowPositionals: true,
    options: {
      runs: { type: 'string', default: '8' },
      group: { type: 'string', multiple: true, default: [] },
      jobs: { type: 'string', default: '4' },
      summary: { type: 'boolean', default: false },
    },
  });
  const [runs, jobs] = [Number(values.runs), Number(values.jobs)];
  const model = process.env.AI_MODEL ?? '';
  const valid = Number.isInteger(runs) && runs > 0 && Number.isInteger(jobs) && jobs > 0;
  if (positionals.length === 0 || !valid || (!values.summary && !model)) {
    console.error(
      '用法：AI_MODEL=模型 node scripts/test-ai.ts [--runs 8] [--jobs 4] [--group 組名] 提交 [提交…]',
    );
    console.error('　　　node scripts/test-ai.ts --summary 提交 [提交…]');
    return 2;
  }
  const tasks = JSON.parse(readFileSync(join(ROOT, 'tests/ai/tasks.json'), 'utf8')) as Task[];
  const every = [...prompts(tasks)].map(([group, prompt], index): Sheet => ({ index, group, prompt }));
  const wrong = values.group.find((name) => !every.some(({ group }) => group === name));
  if (wrong !== undefined) {
    console.error(`沒有「${wrong}」這一組。可以選：${every.map(({ group }) => group).join('、')}`);
    return 2;
  }
  const sheets = every.filter(({ group }) => values.group.length === 0 || values.group.includes(group));
  const versions = positionals.map(prepare);
  if (!values.summary) {
    for (const version of versions) install(version);
    // 各版本輪流，時段造成的差異才不會全落在同一個版本
    const queue = Array.from({ length: runs }, (_, run) =>
      versions.flatMap((version) =>
        sheets.map(({ index, prompt }) => ({ version, prompt, file: logFile(version, run + 1, index) })),
      ),
    )
      .flat()
      .filter(({ file }) => !readLog(file));
    const cwd = mkdtempSync(join(tmpdir(), 'taigi-ai-'));
    let failed = 0;
    const work = async () => {
      for (let next = queue.shift(); next; next = queue.shift()) {
        await ask(next.version, model, next.prompt, next.file, cwd);
        const ok = readLog(next.file) !== null;
        if (!ok) failed++;
        console.log(`${ok ? '完成' : '失敗'}　${next.file.slice(OUT.length + 1)}　剩 ${queue.length}`);
      }
    };
    await Promise.all(Array.from({ length: jobs }, work));
    rmSync(cwd, { recursive: true, force: true });
    if (failed > 0) console.log(`有 ${failed} 個對話沒有完成，那幾輪不列入統計。再執行一次會補跑。`);
  }
  print(tasks, versions, sheets);
  return 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exitCode = await main();
