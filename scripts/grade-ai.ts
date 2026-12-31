/**
 * AI 實測：讓沒看過這個專案的 AI 接上伺服器回答固定的題目，看它會不會主動查辭典、最後寫的對不對。
 * 伺服器的說明文字或工具敘述改壞了，單元測試看不出來，這裡才看得出來。題目在 tests/ai/tasks.json。
 *   node scripts/grade-ai.ts --prompts          印出每一組要交給 AI 的題目
 *   node scripts/grade-ai.ts 答案檔 [答案檔…]    評分；有一題不對就以 1 結束
 * 做法與紀錄：docs/08-testing.md「AI 實測」。答案檔不放進版本庫。
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export interface Task {
  id: string;
  group: string;
  prompt: string;
  /** 答案裡都要出現；一項是陣列時，其中一個出現就算 */
  must: (string | string[])[];
  /** 長的字幕用：回答裡要有一行同時寫著這個句數和這個寫法，才知道 AI 指的是對的那一句 */
  must_lines?: [cue: number, word: string][];
  /** 答案裡不可以出現 */
  must_not: string[];
  note: string;
}

export interface Answer {
  answer: string;
  /** AI 自己列的工具呼叫 */
  tools: string;
}

const TOOL = /taigi_(?:lookup|search|sound_match|check_text|convert)/g;

const HEADER =
  '以下有幾則使用者的訊息，彼此無關。請逐則回答，就像你平常回答使用者一樣。' +
  '使用者不在線上，無法回答追問。只用這個對話已經連上的工具，不要讀這台電腦上的檔案。';

/** 每一組一份題目，連同回答的格式 */
export function prompts(tasks: readonly Task[]): Map<string, string> {
  const groups = Map.groupBy(tasks, (task) => task.group);
  return new Map(
    [...groups].map(([group, list]) => {
      const [first, second] = list.map((task) => task.id);
      const format = [
        `=== ${first} ===`,
        '（你給使用者的完整回答）',
        `=== ${first} 工具 ===`,
        '（回答這一則時你實際呼叫了哪些工具、各幾次，照實寫工具名稱；沒有呼叫就寫「無」）',
        ...(second ? [`=== ${second} ===`, '…（以此類推）'] : []),
      ];
      const text = [
        HEADER,
        ...list.map((task) => `【${task.id}】${task.prompt}`),
        '你最後的訊息請完全照下面的格式，每一則都要有，不要加其他內容：',
        format.join('\n'),
      ];
      return [group, text.join('\n\n')];
    }),
  );
}

/** 把 AI 照格式寫的回答拆成一題一份 */
export function parseAnswers(text: string): Map<string, Answer> {
  const answers = new Map<string, Answer>();
  const parts = text.split(/^=== (\S+)( 工具)? ===[ \t]*$/m).slice(1);
  for (let i = 0; i + 2 < parts.length; i += 3) {
    const id = String(parts[i]);
    const answer = answers.get(id) ?? { answer: '', tools: '' };
    const field = parts[i + 1] ? 'tools' : 'answer';
    // 有時答完又補一段同樣的標題（「見上」），使用者看到的是全部，所以接起來，不讓後面的蓋掉前面的
    answer[field] = `${answer[field]}\n${String(parts[i + 2]).trim()}`.trim();
    answers.set(id, answer);
  }
  return answers;
}

/** 比對前的整理：組合字元統一，大小寫不分（句首的拼音會大寫） */
const fold = (text: string) => text.normalize('NFC').toLowerCase();

export function grade(task: Task, answer: Answer | undefined) {
  const text = fold(answer?.answer ?? '');
  const has = (word: string) => text.includes(fold(word));
  const missing = task.must
    .filter((item) => ![item].flat().some(has))
    .map((item) => [item].flat().join('／'));
  const lines = text.split('\n');
  const wanted = task.must_lines ?? [];
  const elsewhere = wanted.filter(([cue, word]) => {
    const number = new RegExp(`(?<!\\d)${cue}(?!\\d)`);
    return !lines.some((line) => number.test(line) && line.includes(fold(word)));
  });
  missing.push(...elsewhere.map(([cue, word]) => `第 ${cue} 句 ${word}`));
  const forbidden = task.must_not.filter(has);
  const tools = [...new Set((answer?.tools ?? '').match(TOOL) ?? [])];
  return {
    answered: text !== '',
    missing,
    forbidden,
    tools,
    ok: missing.length + forbidden.length === 0,
    /** 要改的句子找到幾處 */
    found: wanted.length - elsewhere.length,
  };
}

function main(args: string[]): number {
  const file = fileURLToPath(new URL('../tests/ai/tasks.json', import.meta.url));
  const tasks = JSON.parse(readFileSync(file, 'utf8')) as Task[];
  if (args[0] === '--prompts') {
    for (const [group, text] of prompts(tasks)) console.log(`##### ${group}\n\n${text}\n`);
    return 0;
  }
  if (args.length === 0) {
    console.error('用法：node scripts/grade-ai.ts --prompts ｜ node scripts/grade-ai.ts 答案檔 [答案檔…]');
    return 2;
  }
  const answers = new Map(args.flatMap((path) => [...parseAnswers(readFileSync(path, 'utf8'))]));
  const results = tasks.map((task) => ({ task, ...grade(task, answers.get(task.id)) }));
  for (const { task, answered, ok, missing, forbidden, tools } of results) {
    const problems = [
      ...(answered ? [] : ['沒有回答']),
      ...(answered && missing.length > 0 ? [`缺「${missing.join('」「')}」`] : []),
      ...(forbidden.length > 0 ? [`不該出現「${forbidden.join('」「')}」`] : []),
    ];
    const used = tools.length > 0 ? tools.join('、') : '沒有查辭典';
    console.log(`${ok ? '✓' : '✗'} ${task.id} ${task.group}　${used}${ok ? '' : `　${problems.join('；')}`}`);
  }
  const right = results.filter((r) => r.ok).length;
  const looked = results.filter((r) => r.tools.length > 0).length;
  console.log(`\n答對 ${right}／${tasks.length} 題，有查辭典的 ${looked}／${tasks.length} 題。`);
  return right === tasks.length ? 0 : 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) process.exit(main(process.argv.slice(2)));
