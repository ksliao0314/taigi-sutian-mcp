import * as z from 'zod/v4';
import { separateWords } from '../../core/query.ts';
import { toTraditional } from '../../core/simplified.ts';
import {
  extendedMatch,
  MAX_SYLLABLES,
  readSoundInput,
  type SoundCandidate,
  soundMatch,
} from '../../core/sound.ts';
import { stripHanMarks } from '../../core/text.ts';
import { formatBrief, formatFooter, formatReading } from '../format.ts';
import { linkedEntries } from '../linked.ts';
import { attest } from '../phrase.ts';
import { presenter } from '../present.ts';
import { BORROWED_SOUND, entryBriefSchema, entryMetaSchema, NOTICE } from '../schemas.ts';
import {
  choice,
  InputError,
  inputObject,
  integer,
  queryString,
  type ToolContext,
  type ToolDefinition,
  type ToolResult,
} from '../tool.ts';

/** 12 個音節最長的拼音寫法也不會超過這個長度 */
const MAX_CHARS = 120;

const input = inputObject({
  query: queryString(
    MAX_CHARS,
    `借音字（母湯、拍謝），一次一個詞；或大概的拼音（m thang，不用標調），一個詞或一小句，最多 ${MAX_SYLLABLES} 個音節`,
    '缺少 query。請輸入借音字或拼音，例如「母湯」或「m thang」。',
  ),
  hint: z
    .string({ error: 'hint 必須是文字。' })
    .overwrite(toTraditional)
    .trim()
    .refine((s) => [...s].length <= 50, { error: 'hint 太長，上限 50 個字元。只要寫這個詞的華語意思。' })
    .meta({ description: '這個詞的華語意思，例如「不可以」。知道的話請填，會準很多', maxLength: 50 })
    .default(''),
  limit: integer('limit', 1, 20).default(5).describe('每個詞（或切開後的每一段）最多回幾個候選'),
  segment: choice('segment', ['auto', 'never'])
    .default('auto')
    .describe('auto：整串比不到好結果時，試著切成多個詞；never：不切'),
});

const candidateSchema = entryBriefSchema.extend({
  via: z.enum(['table', 'sound']).describe('table 來自俗寫對照表；sound 用聲音比對找到'),
  matched_reading: z.string().describe('命中的讀音'),
  matched_register: z.enum(['', '文', '白', '俗']).describe('命中的讀音是文讀、白讀、俗讀，或官方沒有標'),
  distance: z.number().describe('聲音的差距，0 表示相同，越大越不像；來自對照表時固定為 0'),
  confidence: z.enum(['high', 'medium', 'low']),
});

const output = z.object({
  input_type: z.enum(['hanzi', 'romanization']),
  interpreted_as: z.string().describe('把輸入理解成什麼音。可用來檢查有沒有誤解'),
  table_match: z
    .object({
      han: z.string().describe('正字，多個詞時直接相連'),
      tl: z.string(),
      note: z.string().nullable().describe('對照表的備註，例如「粗俗語」'),
    })
    .nullable()
    .describe('整串剛好是俗寫對照表收錄的寫法時的正字'),
  candidates: z.array(candidateSchema).describe('把整串當成一個詞的候選，越前面越可能'),
  segmentation: z
    .array(z.object({ syllables: z.number().int(), candidates: z.array(candidateSchema) }))
    .optional()
    .describe('切成多個詞的結果，每段一組候選；沒有切分就沒有這一欄'),
  meta: entryMetaSchema,
});

type Candidate = z.infer<typeof candidateSchema>;

const CONFIDENCE = { high: '高', medium: '中', low: '低' } as const;

function formatCandidate(c: Candidate): string {
  const reading = formatReading({ tl: c.matched_reading, register: c.matched_register, note: null });
  const how = c.via === 'table' ? '俗寫對照表' : `聲音差距 ${c.distance}`;
  return formatBrief(c, [`命中讀音：${reading}　${how}　信心：${CONFIDENCE[c.confidence]}`]);
}

/** 接在「拆開來每個詞都有收」後面：借音字也可能剛好拆得開 */
const DOUBTFUL = '意思對不上的話，再從下面的候選裡挑。';
const UNSURE = '把握不高。知道意思的話，填 hint 再查一次會準很多。';
const UNHINTED = '沒有填 hint，排序沒有考慮意思，第一個不一定是對的詞：請對照釋義，挑意思與句子相符的。';

type Input = z.infer<typeof input>;
type Answer = ToolResult<z.infer<typeof output>>;

async function matchOne({ query, hint, limit, segment }: Input, context: ToolContext): Promise<Answer> {
  const { lexicon } = context;
  const read = readSoundInput(lexicon, query);
  if (read.type === 'unreadable') {
    throw new InputError(
      `「${query}」不是漢字，也不是注音或可辨識的台語拼音。請輸入借音字（母湯）、注音，或臺羅、白話字（m thang、m7-thang1），音節之間用連字號或空格分開。`,
    );
  }
  if (read.count > MAX_SYLLABLES) {
    throw new InputError(
      `query 太長，有 ${read.count} 個音節，上限 ${MAX_SYLLABLES} 個。請先分成詞，再逐一查。`,
    );
  }

  // 辭典與對照表都沒有的寫法，擴充詞庫可能收過（剉冰 → 礤冰）
  const unknown = read.type === 'hanzi' && !lexicon.variantOf(read.text) && !lexicon.byHan(query).length;
  const official = unknown ? lexicon.byHanVariant(query) : [];
  const link = unknown && official.length === 0 ? await linkedEntries(context, query) : null;
  const linked = (link?.ids ?? []).flatMap((id) => lexicon.indexOf(id) ?? []);
  const result = soundMatch(lexicon, read, { limit, hint, segment: segment === 'auto', linked });
  // 寫法本來就沒有問題的（食飯），照聲音找會找到別的詞（示範），先說清楚
  const attested = !result.variant && lexicon.byHan(query).length === 0 ? attest(context, query) : null;
  const [present, found] = await Promise.all([presenter(context), attested]);
  // 分不出是不是借音字的，這裡列的就是聲音像的詞，不必再說
  const phrase = found?.kind === 'apart' ? null : found;
  const candidate = (c: SoundCandidate): Candidate => {
    const { tl, register } = lexicon.reading(c.owner, c.reading);
    return {
      ...present.brief(lexicon.entry(c.owner)),
      via: c.via,
      matched_reading: tl,
      matched_register: register,
      distance: c.distance,
      confidence: c.confidence,
    };
  };
  const { variant } = result;
  const table_match = variant && {
    han: variant.targets.map((t) => t.han).join(''),
    tl: variant.targets.map((t) => t.tl).join(' '),
    note: variant.note,
  };
  // 擴充詞庫的排在最後，名額從教育部候選的末尾讓出來
  const extra = extendedMatch(context, read, hint, result)
    .slice(0, limit - 1)
    .map(({ entry, reading, ...rest }): Candidate => {
      const brief = present.extended(entry);
      return {
        ...brief,
        matched_reading: brief.readings[reading]?.tl ?? '',
        matched_register: '',
        ...rest,
      };
    });
  const kept = limit - extra.length;
  const more = result.more || result.candidates.length > kept;
  const candidates = [...result.candidates.slice(0, kept).map(candidate), ...extra];
  const segmentation = result.segments?.map((s) => ({
    syllables: s.syllables,
    candidates: s.candidates.map(candidate),
  }));
  const unsure = candidates.length > 0 && candidates.every((c) => c.confidence === 'low');
  // 沒看過的寫法只看聲音時，第一名有兩成多是別的詞（docs/08-testing.md「沒看過的寫法」）。
  // 有些 AI 工具只看結構化資料，所以提醒也放進 meta.notice
  const advice = candidates.length === 0 || table_match || hint ? '' : unsure ? UNSURE : UNHINTED;
  const unread = read.syllables ? '' : '有的字查不到讀音，沒有做聲音比對。可以改用拼音再查一次。';
  // 拼音的整句，各段第一個接起來有一半以上整句都對（docs/08-testing.md「只有拼音」），先寫出來給人看；借音字沒有這麼準
  const joined =
    read.type === 'romanization'
      ? `，各段的第一個候選接起來是「${(segmentation ?? []).map((s) => stripHanMarks(s.candidates[0]?.han ?? '')).join('')}」`
      : '';
  const several =
    !table_match && segmentation ? `也可能是多個詞相連${joined}。切開的猜測，同音字很多，請依意思挑選。` : '';
  const attestation = phrase
    ? phrase.evidence + phrase.split + (phrase.kind === 'quoted' ? '' : DOUBTFUL)
    : '';
  // 聲音也像的才提：不像的多半是在翻譯華語詞（屁股長 → 重尻川），查詞時才列
  const sounding = result.candidates.some(({ owner }) => linked.includes(owner));
  const recommended = [...new Set(official.map((owner) => stripHanMarks(lexicon.entry(owner).han)))];
  const spelled =
    attestation +
    (recommended.length > 0
      ? `「${query}」是教育部收錄的異用字，推薦用字是「${recommended.join('」「')}」。`
      : '') +
    (link && sounding ? link.evidence : '');
  const meta = present.meta(more, spelled + unread + several + advice);

  const sections: string[] = [`把「${query}」理解成 ${read.interpretedAs}。`];
  if (spelled) sections.push(spelled);
  if (table_match) {
    const note = table_match.note ? `備註：${table_match.note}。` : '';
    sections.push(`俗寫對照表：「${read.text}」的正字是「${table_match.han}」（${table_match.tl}）。${note}`);
  }
  if (unread) sections.push(unread);
  const chunks = (segmentation ?? []).flatMap((s, i) => [
    `第 ${i + 1} 段（${s.syllables} 個音節）：`,
    ...s.candidates.map(formatCandidate),
  ]);
  if (table_match && segmentation) sections.push('這個寫法由多個詞組成，各段如下。', ...chunks);
  if (candidates.length > 0) {
    const label = segmentation
      ? `把整串當成一個詞的候選${unsure ? '（沒有拆開的可靠，僅供參考）' : ''}：`
      : '候選，越前面越可能：';
    sections.push(label, ...candidates.map(formatCandidate));
  } else if (!table_match) sections.push('找不到發音相近的詞。');
  if (several) sections.push(several, ...chunks);
  if (advice) sections.push(advice);
  const listed = [...candidates, ...(segmentation ?? []).flatMap((s) => s.candidates)];
  sections.push(formatFooter(meta, listed));

  return {
    structured: {
      input_type: read.type,
      interpreted_as: read.interpretedAs,
      table_match,
      candidates,
      ...(segmentation && { segmentation }),
      meta,
    },
    text: sections.join('\n\n'),
  };
}

/** 一次送來好幾個詞（母湯、拍謝）：一個一個比，每個詞是 segmentation 的一段。連起來比會找到毫不相干的詞 */
async function matchEach(
  words: readonly string[],
  { query, ...rest }: Input,
  context: ToolContext,
): Promise<Answer> {
  const counts = words.map((word) => {
    const read = readSoundInput(context.lexicon, word);
    return read.type === 'unreadable' ? 0 : read.count;
  });
  const total = counts.reduce((a, b) => a + b, 0);
  if (total > MAX_SYLLABLES) {
    throw new InputError(
      `query 有 ${words.length} 個詞、${total} 個音節，上限 ${MAX_SYLLABLES} 個。請一次查一個詞。`,
    );
  }
  // 辭典有 472 個詞目本身就有標點（一兼二顧，摸蜊仔兼洗褲。），像的話就是它，不分開
  const whole = await matchOne({ ...rest, query }, context);
  const [best] = whole.structured.candidates;
  if (best && best.confidence !== 'low' && /[，、]/u.test(best.han)) return whole;
  const answers = await Promise.all(
    words.map((word) => matchOne({ ...rest, query: word, segment: 'never' }, context)),
  );
  const parts = answers.map(({ structured }, i) => {
    const { table_match, segmentation, candidates } = structured;
    const segments = (table_match && segmentation) || [{ syllables: counts[i] ?? 0, candidates }];
    const han = table_match?.han ?? stripHanMarks(candidates[0]?.han ?? '？');
    return { word: words[i] ?? '', han, segments };
  });
  const [first] = answers as [Answer, ...Answer[]];
  const note =
    `送來的是 ${words.length} 個詞，分開比，segmentation 依序是每個詞的候選。各詞的第一個候選：` +
    `${parts.map(({ word, han }) => `「${word}」${han}`).join('、')}。請對照釋義挑意思相符的；一次查一個詞、填 hint 會更準。`;
  const truncated = answers.some(({ structured }) => structured.meta.truncated);
  const meta = { ...first.structured.meta, notice: note + NOTICE, truncated };
  const segmentation = parts.flatMap(({ segments }) => segments);
  const sections = parts.flatMap(({ word, segments }) => [
    `「${word}」：`,
    ...segments.flatMap(({ candidates }) =>
      candidates.length > 0 ? candidates.map(formatCandidate) : ['找不到發音相近的詞。'],
    ),
  ]);
  const listed = segmentation.flatMap(({ candidates }) => candidates);
  return {
    structured: {
      input_type: first.structured.input_type,
      interpreted_as: answers.map(({ structured }) => structured.interpreted_as).join('、'),
      table_match: null,
      candidates: [],
      segmentation,
      meta,
    },
    text: [note, ...sections, formatFooter(meta, listed)].join('\n\n'),
  };
}

export const soundMatchTool: ToolDefinition<z.infer<typeof input>, z.infer<typeof output>> = {
  name: 'taigi_sound_match',
  title: '以音找台語正字',
  description:
    '只知道發音、不知道怎麼寫的時候用。輸入借音字（如「母湯」「拍謝」）、注音，或大概的拼音（如 m thang，不用標調，隨手拼的 za bo 也可以），回傳發音相近的台語詞，依相近程度排序。' +
    '借音字一次查一個詞效果最好，長句請先自己分成詞再逐一查；整句的拼音可以直接查，會切成一個個詞。知道意思的話請填 hint，會準很多。' +
    BORROWED_SOUND +
    '回傳的是候選，請依上下文挑選。每個候選都標明命中的讀音是文讀還是白讀。',
  input,
  output,
  async run({ query, ...rest }, context) {
    const { words, hint } = separateWords(query);
    const [only = query, ...others] = words;
    const asked = { ...rest, query: only, hint: rest.hint || [...hint].slice(0, 50).join('') };
    return others.length === 0 ? matchOne(asked, context) : matchEach(words, { ...asked, query }, context);
  },
};
