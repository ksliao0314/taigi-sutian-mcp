import * as z from 'zod/v4';
import { checkText, type Doubt, type Suggestion } from '../../core/check.ts';
import type { Lexicon } from '../../core/lexicon.ts';
import { parseText } from '../../core/subtitle.ts';
import { stripHanMarks } from '../../core/text.ts';
import { formatFooter, formatReading, formatSource } from '../format.ts';
import { clip, presenter } from '../present.ts';
import {
  BORROWED_SOUND,
  entryBriefSchema,
  entryMetaSchema,
  LYRICS_NOTICE,
  LYRICS_REMINDER,
} from '../schemas.ts';
import { choice, inputObject, integer, type ToolDefinition } from '../tool.ts';

const MAX_CHARS = 300_000;
const MAX_TERMS = 200;
const MAX_TERM_CHARS = 20;
/** 預設最多列幾種。再多，AI 工具可能整份收不下（docs/09-decisions.md P42） */
const MAX_FINDINGS = 40;
/** 信心低的寫法，每種最多列幾處；其他的見 core/check.ts 的 MAX_OCCURRENCES */
const MAX_LOW_OCCURRENCES = 5;

const missing = '缺少 text。請輸入要檢查的文字，或 SRT、WebVTT 字幕檔的完整內容。';
const termsError = `custom_terms 必須是 [{ "from": "原本的寫法", "to": "要改成的寫法" }]，最多 ${MAX_TERMS} 筆。`;
const termError = `custom_terms 的 from 和 to 必須是 1 到 ${MAX_TERM_CHARS} 個字元的文字。`;
const term = z
  .string({ error: termError })
  .trim()
  .refine((s) => s !== '' && [...s].length <= MAX_TERM_CHARS, { error: termError })
  .meta({ minLength: 1, maxLength: MAX_TERM_CHARS });

const input = inputObject({
  text: z
    .string({ error: missing })
    .refine((s) => s.trim() !== '', { error: missing })
    .refine((s) => [...s].length <= MAX_CHARS, {
      error: `text 太長，上限 ${MAX_CHARS.toLocaleString('en-US')} 個字元。請分段送。`,
    })
    .meta({
      description:
        '要檢查的文字，一句一行。字幕檔只送文字行就好，不必附序號與時間碼：每句字幕寫成一行、順序不變，回傳的行號就是第幾句。整份 SRT、WebVTT 也收',
      minLength: 1,
      maxLength: MAX_CHARS,
    }),
  format: choice('format', ['auto', 'plain', 'srt', 'vtt'])
    .default('auto')
    .describe('文字格式。auto 自動判斷是不是字幕檔'),
  mode: choice('mode', ['scan', 'taigi'])
    .default('scan')
    .describe('scan：大部分是華語、偶爾夾台語；taigi：整段都是台語，會逐詞檢查'),
  min_confidence: choice('min_confidence', ['high', 'medium', 'low'])
    .optional()
    .describe('低於這個信心的不回報。沒填時，scan 是 medium，taigi 是 low'),
  custom_terms: z
    .array(z.strictObject({ from: term, to: term }, { error: termsError }), { error: termsError })
    .max(MAX_TERMS, { error: termsError })
    .default([])
    .describe('自己的用字表，優先於內建的對照表。to 和 from 相同表示這個寫法不要回報'),
  max_findings: integer('max_findings', 1, 500).default(MAX_FINDINGS).describe('最多回報幾種寫法'),
  offset: integer('offset', 0, 1_000_000).default(0).describe('略過前幾種寫法。沒列完時，用同一段文字接著看'),
});

const output = z.object({
  format: z.enum(['plain', 'srt', 'vtt']),
  mode: z.enum(['scan', 'taigi']),
  stats: z
    .object({
      cues: z.number().int().describe('字幕句數，純文字為 0'),
      lines: z.number().int().describe('檢查了幾行'),
      chars: z.number().int().describe('檢查了幾個字元，不含時間碼與標籤'),
      findings: z.number().int().describe('找到幾種寫法，含因上限沒列出的'),
      occurrences: z.number().int().describe('共出現幾處，含因上限沒列出的'),
      below_minimum: z.number().int().describe('信心低於 min_confidence、沒有回報的處數'),
    })
    .describe('統計'),
  findings: z.array(
    z.object({
      found: z.string().describe('原文裡的寫法'),
      category: z
        .enum(['custom', 'homophone', 'semantic', 'variant', 'han_variant', 'mandarin_word', 'sound_guess'])
        .describe(
          'custom 呼叫端的用字表、homophone 借音字、semantic 借義字、variant 其他俗寫、han_variant 教育部異用字、mandarin_word 華語詞、sound_guess 以音推測',
        ),
      confidence: z.enum(['high', 'medium', 'low']),
      also_mandarin: z.boolean().describe('這個寫法在華語裡也通行，只有那句是台語才需要改'),
      suggestions: z.array(
        z.object({
          han: z.string().describe('建議的寫法'),
          tl: z.string().nullable().describe('臺羅拼音；呼叫端自己的用字查不到辭典時為 null'),
          registers: z
            .array(z.enum(['', '文', '白', '俗']))
            .describe('每個成分的讀音是文讀、白讀、俗讀，或官方沒有標；順序與 entries 相同'),
          entries: z.array(entryBriefSchema).describe('辭典詞條；由多個詞組成時每個成分一筆'),
        }),
      ),
      note: z.string().nullable(),
      count: z.number().int().describe('共出現幾處'),
      occurrences: z.array(
        z.object({
          cue: z.number().int().nullable().describe('第幾句字幕，從 1 起算；純文字為 null'),
          line: z.number().int().describe('句內第幾行；純文字是全文的行號'),
          column: z.number().int().describe('該行第幾個字，從 1 起算'),
          context: z.string().describe('前後文'),
        }),
      ),
      occurrences_truncated: z.boolean(),
    }),
  ),
  meta: entryMetaSchema,
});

type Output = z.infer<typeof output>;
type FindingOutput = Output['findings'][number];

/** 純文字輸出裡，同一種寫法最多附幾處的前後文；結構化輸出每一處都有 */
const MAX_CONTEXTS = 3;

const GROUPS: { title: string; has: (f: FindingOutput) => boolean }[] = [
  { title: '很可能要改，讀過整句再採用', has: (f) => f.confidence === 'high' },
  {
    title: '華語也這樣寫，那句是台語才需要改',
    has: (f) => f.confidence === 'medium' && f.also_mandarin,
  },
  { title: '可能要改，請核對', has: (f) => f.confidence === 'medium' && !f.also_mandarin },
  { title: '信心低，請看上下文判斷要不要改', has: (f) => f.confidence === 'low' },
];

/** 提醒裡最多點名幾個寫法 */
const MAX_SHARED = 5;
/** 俗寫對照表的三種分類 */
const SPELLINGS: ReadonlySet<string> = new Set(['homophone', 'semantic', 'variant']);
const SCAN_MISSES =
  '沒列出來不代表沒有：scan 模式只找得到收錄過的寫法。讀起來不像華語的詞，請逐個用 taigi_sound_match 查，並在 hint 填意思；整句都是台語的，用 taigi 模式再查一次。只換借音字，原本是華語的字詞不要翻成台語。';
const TAIGI_MISSES =
  '沒列出來不代表沒有：taigi 模式也會漏。讀起來不對的詞，用 taigi_sound_match 單獨查，並在 hint 填意思。';

/** 把握不夠的猜測最多提醒幾個 */
const MAX_DOUBTS = 12;
const DOUBT_GLOSS = 30;

/** 聲音像別的詞、但把握不夠，不放進 findings 的：只提醒去看那一句 */
function explainDoubts(lexicon: Lexicon, doubts: readonly Doubt[]): string {
  const listed = doubts.slice(0, MAX_DOUBTS).map(({ found, owner, cue, line }) => {
    const [definition] = lexicon.definitions(owner);
    const { tl } = lexicon.reading(owner, 0);
    return `第 ${cue ?? line} ${cue === null ? '行' : '句'}「${found}」像「${stripHanMarks(lexicon.entry(owner).han)}」（${tl}${definition ? `，${clip(definition, DOUBT_GLOSS)}` : ''}）`;
  });
  return `下面這幾處把握不夠，沒有列為建議：每個字辭典都有，合起來的發音卻像另一個詞。${listed.join('、')}${doubts.length > MAX_DOUBTS ? '等' : ''}。請讀那一句：原本的字說不通、換成後面的詞說得通，才是借音。`;
}

/** 一個建議的釋義最多附幾個字。整條照錄，放不下的那一條起不列 */
const MAX_DEFINITION_CHARS = 60;

/**
 * 信心低的建議附上辭典釋義。只給一個字（乎 → 予），AI 常照自己記得的意思判斷「語意不合」就不改，
 * 其實辭典有那個意思（予：「動詞後綴」，食予飽）。
 */
function meanings(lexicon: Lexicon, suggestions: readonly Suggestion[]): string | null {
  const listed = suggestions.flatMap(({ parts: [part, ...rest] }) => {
    if (!part || rest.length > 0) return [];
    // 建議可能只換了其中一個字（每天 → 每工），釋義是那個詞條的（工）
    const han = stripHanMarks(lexicon.entry(part.owner).han);
    let text = '';
    for (const definition of lexicon.definitions(part.owner)) {
      if (text !== '' && [...text, ...definition].length > MAX_DEFINITION_CHARS) return [`${han}：${text}……`];
      text += `${text && '／'}${definition}`;
    }
    return text ? [`${han}：${text}`] : [];
  });
  return listed.length > 0 ? `辭典釋義　${listed.join('　')}` : null;
}

function formatSuggestion(lexicon: Lexicon, { han, parts }: Suggestion): string {
  const words = parts.map(({ owner }) => stripHanMarks(lexicon.entry(owner).han));
  // 只換了其中幾個字的（每天 → 每工），讀音只有那幾個字的，所以寫明是哪個字
  const partial = [...words.join('')].length < [...han].length;
  const reading = parts
    .map(
      ({ tl, register }, i) =>
        `${partial ? `${words[i]} ` : ''}${formatReading({ tl, register, note: null })}`,
    )
    .join(' ');
  return reading ? `${han}（${reading}）` : han;
}

function formatFinding(lexicon: Lexicon, f: FindingOutput, suggestions: readonly Suggestion[]): string {
  const places = f.occurrences.map(({ cue, line, column }) => {
    if (cue === null) return `第 ${line} 行第 ${column} 字`;
    return line > 1 ? `第 ${cue} 句第 ${line} 行` : `第 ${cue} 句`;
  });
  const listed = `${[...new Set(places)].join('、')}${f.occurrences_truncated ? '……' : ''}`;
  const entries = new Map(f.suggestions.flatMap((s) => s.entries.map((e) => [e.id, e])));
  const contexts = [...new Set(f.occurrences.map((o) => o.context))].slice(0, MAX_CONTEXTS);
  return [
    `${f.found} → ${suggestions.map((s) => formatSuggestion(lexicon, s)).join('／')}　${f.count} 處：${listed}`,
    `　前後文：${contexts.join('／')}`,
    ...(f.note ? [`　備註：${f.note}`] : []),
    ...[...entries.values()].map((e) => `　${entries.size > 1 ? `${e.han}　` : ''}${formatSource(e)}`),
  ].join('\n');
}

export const checkTextTool: ToolDefinition<z.infer<typeof input>, Output> = {
  name: 'taigi_check_text',
  title: '檢查台語用字',
  description:
    '檢查一段文字或字幕檔裡的台語用字，找出借音字（如「母湯」）與其他非教育部推薦的寫法，列出可能的正字、辭典出處與前後文。只提建議，不會改你的文字，也不會動時間碼。' +
    '字幕檔只要送文字行（每句一行、順序不變、不要漏），不必附序號與時間碼，可以少送七成的字；回傳的行號就是第幾句。' +
    '文字大部分是華語、偶爾夾台語時用預設的 scan 模式；整段都是台語時用 taigi 模式。\n' +
    '這個工具只比對字面與聲音，不懂句子的意思，要不要改由你判斷。規矩：\n' +
    '1. 每一處都先讀整句再決定，high 也一樣。high 是這串字很少有別的意思；medium 請核對；low 是也可能是一般華語或別的詞。also_mandarin 為 true 表示華語也這樣寫，不管信心是哪一級，那句話是用台語講的才改，整句是華語就列為不確定、讓使用者決定。其他的台語詞夾在華語句子裡也要改，看的是那個詞。\n' +
    '2. 前後兩個詞的字剛好連在一起的（「西安怎麼去」裡的「安怎」）、人名、綽號、地名、店名，故意寫成那樣的梗，華語句尾的語助詞，都不要改。建議的意思和句子對不上，也不要改。\n' +
    '3. 沒列出來不代表沒有，scan 一處都沒找到也很常見。讀起來像台語的句子，自己挑出來用 taigi 模式再查，或用 taigi_sound_match 一次查一個詞；taigi 模式的 mandarin_word 只在整句是台語時才看。查不到就保留原文，不要自己造寫法。\n' +
    '4. scan 模式預設不列 low，stats.below_minimum 是沒列出的處數；你能逐句判斷時，把 min_confidence 設為 low。\n' +
    '5. 修改前讓使用者確認。\n' +
    `6. 文字是台語歌詞時用 taigi 模式，回答一定要附上這句警語：「${LYRICS_NOTICE}」。`,
  input,
  output,
  async run({ text, format, mode, min_confidence, custom_terms, max_findings, offset }, context) {
    const { lexicon } = context;
    const parsed = parseText(text, format);
    const {
      findings: all,
      belowMinimum,
      soundSkipped,
      doubts,
    } = checkText(lexicon, parsed, {
      mode,
      minConfidence: min_confidence ?? (mode === 'scan' ? 'medium' : 'low'),
      customTerms: custom_terms,
    });
    const present = await presenter(context);
    const suggestion = ({ han, parts }: Suggestion) => ({
      han,
      tl: parts.length > 0 ? parts.map((p) => p.tl).join(' ') : null,
      registers: parts.map((p) => p.register),
      entries: parts.map((p) => present.brief(lexicon.entry(p.owner))),
    });
    const listed = all.slice(offset, offset + max_findings);
    const findings = listed.map(({ alsoMandarin, suggestions, ...f }) => {
      const occurrences =
        f.confidence === 'low' ? f.occurrences.slice(0, MAX_LOW_OCCURRENCES) : f.occurrences;
      const defined = f.confidence === 'low' ? meanings(lexicon, suggestions) : null;
      return {
        ...f,
        note: [f.note, defined].filter(Boolean).join('。') || null,
        occurrences,
        also_mandarin: alsoMandarin,
        suggestions: suggestions.map(suggestion),
        occurrences_truncated: f.count > occurrences.length,
      };
    });
    const stats = {
      cues: parsed.cues,
      lines: parsed.lines.length,
      chars: parsed.lines.reduce((sum, line) => sum + line.chars.length, 0),
      findings: all.length,
      occurrences: all.reduce((sum, f) => sum + f.count, 0),
      below_minimum: belowMinimum,
    };
    const next = offset + findings.length;
    const omitted = Math.max(0, all.length - next);
    const more =
      omitted > 0
        ? `還有 ${omitted} 種寫法沒有列出，用同一段文字把 offset 設為 ${next} 可以接著看；文字很長時，分段檢查比較省。`
        : '';
    // 整段都是台語時，華語或辭典也有的俗寫（金價）多半還是借音。單字要看前後的字，備註已經說了；
    // 華語詞與聲音猜測不是俗寫，不算
    const shared = findings.flatMap(({ found, category, also_mandarin }) =>
      mode === 'taigi' &&
      SPELLINGS.has(category) &&
      [...found].length > 1 &&
      (also_mandarin || lexicon.byHan(found).length > 0)
        ? [found]
        : [],
    );
    const named = [...new Set(shared)];
    // 下一步該怎麼做。有些 AI 工具只看結構化資料，所以每一句都同時放進 meta.notice
    const advice = [
      ...(more ? [more] : []),
      ...(soundSkipped ? ['辭典查不到的片段太多，後面的沒有逐一推測發音相近的詞。請分段檢查。'] : []),
      ...(doubts.length > 0 && offset === 0 ? [explainDoubts(lexicon, doubts)] : []),
      ...(belowMinimum > 0
        ? [`另有 ${belowMinimum} 處信心較低，沒有列出。把 min_confidence 設為 low 可以看到。`]
        : []),
      ...(findings.length > 0
        ? [
            '以上只比對了字面與聲音。請讀過每一處的整句再決定要不要改，信心高的也一樣；改了哪些、哪些拿不準沒改，都要告訴使用者。',
          ]
        : []),
      ...(findings.some((f) => f.category === 'homophone') ? [BORROWED_SOUND] : []),
      ...(named.length > 0
        ? [
            `「${named.slice(0, MAX_SHARED).join('」「')}」${named.length > MAX_SHARED ? '等寫法' : ''}在華語或辭典裡也有，但整段既然是台語，把建議的詞代進句子，意思相符就改，不要只因為有這個詞就保留。`,
          ]
        : []),
      mode === 'scan' ? SCAN_MISSES : TAIGI_MISSES,
      LYRICS_REMINDER,
    ];
    const meta = present.meta(omitted > 0 || soundSkipped, advice.join(''));

    const size = parsed.format === 'plain' ? `${stats.lines} 行` : `${stats.cues} 句`;
    const sections = [
      all.length > 0
        ? `檢查完成：${size}，找到 ${stats.findings} 種寫法、共 ${stats.occurrences} 處。`
        : `檢查完成：${size}，沒有找到需要改的寫法。`,
    ];
    if (offset > 0) {
      sections.push(
        findings.length > 0 ? `以下是第 ${offset + 1} 到 ${next} 種。` : `offset ${offset} 之後沒有寫法了。`,
      );
    }
    for (const { title, has } of GROUPS) {
      const group = findings.flatMap((f, i) =>
        has(f) ? [formatFinding(lexicon, f, listed[i]?.suggestions ?? [])] : [],
      );
      if (group.length > 0) sections.push(`【${title}】`, ...group);
    }
    sections.push(...advice);
    sections.push(formatFooter(meta, []));

    return {
      structured: { format: parsed.format, mode, stats, findings, meta },
      text: sections.join('\n\n'),
    };
  },
};
