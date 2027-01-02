/** 工具的共通外殼：註冊、輸入驗證的中文訊息、錯誤處理。 */
import type { CallToolResult, McpServer } from '@modelcontextprotocol/server';
import * as z from 'zod/v4';
import type { ExtendedLexicon } from '../core/extended.ts';
import type { Lexicon } from '../core/lexicon.ts';
import { toTraditional } from '../core/simplified.ts';
import { halfWidth } from '../core/text.ts';
import { typedRomanization } from '../core/tl.ts';
import type { DictStore } from '../store/types.ts';

export interface ToolContext {
  store: DictStore;
  lexicon: Lexicon;
  /** 擴充詞庫；建置時沒有納入則為 null */
  extended: ExtendedLexicon | null;
  /** 詞條網址樣板，{id} 代入詞目編號 */
  entryUrlTemplate: string;
  /** 計匿名次數；本機不計 */
  record?: (event: ToolEvent) => void;
  /** 依帳號計算用量，超過上限時擋下；本機沒有帳號，不限制 */
  admit?: (points: number) => Promise<Admission>;
}

export interface Refusal {
  reason: 'minute' | 'day' | 'busy' | 'disabled';
  /** 給使用者看的說明 */
  message: string;
}

/** 能不能執行。refusal 是立即擋下；confirmed 是稍後才知道的結果，null 表示可以 */
export type Admission = { refusal: Refusal } | { confirmed: Promise<Refusal | null> };

/** 一次呼叫算 1 點，輸入的文字每滿這麼多字多算 1 點 */
export const CHARS_PER_POINT = 6_000;

/** 一次工具呼叫的匿名紀錄。只有這幾項，沒有查詢內容，也沒有任何能辨識使用者的資料 */
export interface ToolEvent {
  tool: string;
  outcome: 'ok' | 'invalid' | 'error' | 'limited';
  /** 內部錯誤的類型名稱，沒有則為空字串 */
  error: string;
  /** 輸入長度的區間；參數不合規定時不計 */
  size: string;
  /** 花的時間（毫秒）落在哪個區間；參數不合規定、超過上限的不計 */
  time: string;
}

const SIZE_BANDS = [10, 100, 1_000, 10_000, 100_000];
const TIME_BANDS = [10, 30, 100, 300, 1_000, 3_000];

/** 送來的文字有多長。最長的欄位就是文字本身，其餘是選項 */
function textLength(input: unknown): number {
  const texts = Object.values(input as Record<string, unknown>).filter((v) => typeof v === 'string');
  return Math.max(0, ...texts.map((text) => text.length));
}

/** 數字落在哪個區間 */
function band(value: number, limits: readonly number[]): string {
  const limit = limits.find((max) => value <= max);
  return limit === undefined ? `>${limits.at(-1)}` : `<=${limit}`;
}

export interface ToolResult<Output> {
  structured: Output;
  /** 與 structured 相同的資訊，排成好讀的純文字 */
  text: string;
}

export interface ToolDefinition<Input, Output extends Record<string, unknown>> {
  name: string;
  title: string;
  description: string;
  input: z.ZodType<Input>;
  output: z.ZodType<Output>;
  run(input: Input, context: ToolContext): Promise<ToolResult<Output>>;
}

/** 使用者可以自行修正的輸入錯誤；訊息會原樣回傳 */
export class InputError extends Error {
  override name = 'InputError';
}

type Checked<Input> = { ok: true; data: Input } | { ok: false; message: string };

/**
 * 套件自己驗證失敗時，會在訊息前加一段英文。這裡讓它一律放行、帶出驗證結果，
 * 再由工具用中文回報；對外公布的 JSON Schema 不變。
 */
function deferValidation<Input>(schema: z.ZodType<Input>) {
  const standard = schema['~standard'];
  return {
    '~standard': {
      ...standard,
      validate: (value: unknown): { value: Checked<Input> } => {
        const result = schema.safeParse(value);
        if (result.success) return { value: { ok: true, data: result.data } };
        const messages = new Set(result.error.issues.map((issue) => issue.message));
        return { value: { ok: false, message: [...messages].join('') } };
      },
      types: undefined as unknown as { input: unknown; output: Checked<Input> },
    },
  };
}

type JsonObject = Record<string, unknown>;

/** 把「不准有多的欄位」拿掉，每一層都是 */
function open(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(open);
  if (typeof schema !== 'object' || schema === null) return schema;
  return Object.fromEntries(
    Object.entries(schema)
      .filter(([key, value]) => !(key === 'additionalProperties' && value === false))
      .map(([key, value]) => [key, open(value)]),
  );
}

/**
 * 公布的輸出結構不禁止多的欄位。AI 工具會留著連線當時的結構來檢查回傳，
 * 禁止的話，以後多回一個欄位，部署前就連著的工具都會把結果當成錯誤。
 */
function allowMore<Output>(schema: z.ZodType<Output>) {
  const standard = schema['~standard'];
  type Options = Parameters<typeof standard.jsonSchema.output>[0];
  return {
    '~standard': {
      ...standard,
      jsonSchema: {
        ...standard.jsonSchema,
        output: (options: Options) => open(standard.jsonSchema.output(options)) as JsonObject,
      },
    },
  };
}

export function registerTool<Input, Output extends Record<string, unknown>>(
  server: McpServer,
  tool: ToolDefinition<Input, Output>,
  context: ToolContext,
): void {
  const failure = (message: string) => ({
    content: [{ type: 'text' as const, text: message }],
    isError: true,
  });
  type Execution = Pick<ToolEvent, 'outcome' | 'error'> & { reply: CallToolResult };
  const execute = async (checked: Checked<Input>): Promise<Execution> => {
    if (!checked.ok) return { outcome: 'invalid', error: '', reply: failure(checked.message) };
    try {
      const { structured, text } = await tool.run(checked.data, context);
      const reply = { content: [{ type: 'text' as const, text }], structuredContent: structured };
      return { outcome: 'ok', error: '', reply };
    } catch (error) {
      if (error instanceof InputError)
        return { outcome: 'invalid', error: '', reply: failure(error.message) };
      // 只記錯誤類型與工具名稱，不記查詢內容（CLAUDE.md 第 7 條）
      const type = error instanceof Error ? error.name : 'unknown error';
      console.error(`${tool.name}: ${type}`);
      return { outcome: 'error', error: type, reply: failure('伺服器發生內部錯誤，請稍後再試。') };
    }
  };
  server.registerTool(
    tool.name,
    {
      title: tool.title,
      description: tool.description,
      inputSchema: deferValidation(tool.input),
      outputSchema: allowMore(tool.output),
      annotations: {
        title: tool.title,
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (checked) => {
      // Workers 的時鐘只在等外部回應時前進。記用量的那次寫入幾乎都最後才回來，所以量得到整次呼叫花多久
      const start = Date.now();
      const length = checked.ok ? textLength(checked.data) : 0;
      const size = checked.ok ? band(length, SIZE_BANDS) : '';
      const limited = ({ reason, message }: Refusal) => {
        context.record?.({ tool: tool.name, outcome: 'limited', error: reason, size, time: '' });
        return failure(message);
      };
      const admission = await context.admit?.(1 + Math.floor(length / CHARS_PER_POINT));
      if (admission && 'refusal' in admission) return limited(admission.refusal);
      const [{ outcome, error, reply }, refusal] = await Promise.all([
        execute(checked),
        admission?.confirmed,
      ]);
      if (refusal) return limited(refusal);
      const time = checked.ok ? band(Date.now() - start, TIME_BANDS) : '';
      context.record?.({ tool: tool.name, outcome, error, size, time });
      return reply;
    },
  );
}

/** 不接受沒有列出的參數，並用中文說明 */
export function inputObject<Shape extends z.ZodRawShape>(shape: Shape) {
  return z.strictObject(shape, {
    error: (issue) =>
      issue.code === 'unrecognized_keys'
        ? `不支援的參數：${(issue.keys as string[]).join('、')}。可用的參數：${Object.keys(shape).join('、')}。`
        : '參數必須是物件。',
  });
}

/** 查詢字串：去掉頭尾空白，全形英數字當成半形，簡體字換成繁體字，1 到 max 個字元 */
export function queryString(max: number, description: string, missing: string) {
  return z
    .string({ error: missing })
    .trim()
    .overwrite((text) => toTraditional(typedRomanization(halfWidth(text))))
    .refine((s) => s !== '', { error: missing })
    .refine((s) => [...s].length <= max, {
      error: `query 太長，上限 ${max} 個字元。請縮短後再查，一次查一個詞。`,
    })
    .meta({ description, minLength: 1, maxLength: max });
}

export function integer(name: string, min: number, max: number) {
  const error = `${name} 必須是 ${min} 到 ${max} 的整數。`;
  return z.number({ error }).int({ error }).min(min, { error }).max(max, { error });
}

export function choice<const Values extends readonly [string, ...string[]]>(name: string, values: Values) {
  return z.enum(values, { error: `${name} 只能是 ${values.join('、')} 其中之一。` });
}
