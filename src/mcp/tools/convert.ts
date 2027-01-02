import * as z from 'zod/v4';
import { type Annotation, annotateHan, type WordReading } from '../../core/annotate.ts';
import { convert } from '../../core/convert.ts';
import type { Lexicon } from '../../core/lexicon.ts';
import { piecesOf, piecesOfHan, type Spoken, speak } from '../../core/sandhi.ts';
import { pauses } from '../../core/stops.ts';
import { wholeWords } from '../../core/whole.ts';
import { formatReading } from '../format.ts';
import { clip, GLOSS_LIMIT, presenter } from '../present.ts';
import {
  LYRICS_NOTICE,
  LYRICS_REMINDER,
  metaSchema,
  NOTICE,
  registerSchema,
  sourceSchema,
} from '../schemas.ts';
import { properSpoken, wholeSpoken } from '../spoken.ts';
import { choice, InputError, inputObject, type ToolDefinition } from '../tool.ts';

const MAX_CHARS = 20_000;
/** 漢字標音每個詞都附出處與其他讀音，輸出是輸入的好幾十倍，上限另訂 */
const MAX_ANNOTATED = 2_000;
/** 無法解析的字串最多列幾個 */
const MAX_UNPARSED = 100;

const missing = '缺少 text。請輸入要轉寫的拼音，例如「Guá m̄-thang khì」。';
const input = inputObject({
  text: z
    .string({ error: missing })
    .refine((s) => s.trim() !== '', { error: missing })
    .refine((s) => [...s].length <= MAX_CHARS, {
      error: `text 太長，上限 ${MAX_CHARS.toLocaleString('en-US')} 個字元。請分段送。`,
    })
    .meta({
      description: '含台語拼音的文字，可夾雜漢字；annotate_han 為 true 時是要標音的台語漢字',
      minLength: 1,
      maxLength: MAX_CHARS,
    }),
  to: choice('to', ['tl', 'poj', 'tl-numeric']).describe(
    '目標寫法：tl 臺羅、poj 白話字、tl-numeric 臺羅數字調',
  ),
  annotate_han: z
    .boolean({ error: 'annotate_han 必須是 true 或 false。' })
    .default(false)
    .describe(`是否幫漢字標音，結果在 words。這時 text 上限 ${MAX_ANNOTATED.toLocaleString('en-US')} 字`),
  explicit_tone_1_4: z
    .boolean({ error: 'explicit_tone_1_4 必須是 true 或 false。' })
    .default(false)
    .describe('轉成 tl-numeric 時，第 1、4 調是否也寫出數字'),
  sandhi: z
    .boolean({ error: 'sandhi 必須是 true 或 false。' })
    .default(false)
    .describe(
      '是否也算出連讀變調後實際唸的聲調，結果在 spoken。漢字（annotate_han 也要 true）會照詞性判斷哪裡停頓；' +
        '拼音，或判斷得不對時，由你在 text 用「/」標停頓、「--」標後面是輕聲，例如「阮阿母/今仔日/欲去臺北」',
    ),
});

const wordReadingSchema = z.object({
  tl: z.string().describe('辭典原文的臺羅拼音'),
  register: registerSchema,
  converted: z.string().optional().describe('to 不是 tl 時才有：轉成 to 指定的寫法'),
  entry_id: z.number().int(),
  url: z.string(),
});

const output = z.object({
  text: z.string().describe('轉寫後的文字；漢字、標點與無法解析的字串原樣保留'),
  unparsed: z.array(z.string()).describe('無法解析、原樣保留的拉丁字串'),
  spoken: z
    .string()
    .optional()
    .describe(
      'sandhi 才有：連讀變調後實際唸的聲調，不是拼音的正式寫法，正式寫法一律標本調。「/」是停頓，「--」後面是輕聲',
    ),
  words: z
    .array(
      wordReadingSchema.extend({
        han: z.string(),
        homographs: z
          .array(wordReadingSchema.extend({ gloss: z.string().nullable() }))
          .describe('同形同音的其他詞條，字面分不出是哪一個；請依句意選，引用選中那一條的文白註記與連結'),
        gloss: z.string().nullable().optional().describe('homographs 不是空的才有：這個詞條的釋義'),
        alternatives: z.array(wordReadingSchema).describe('同一個寫法的其他讀音，請依上下文確認'),
      }),
    )
    .optional()
    .describe('annotate_han 才有：依原文順序，每個詞的讀音。辭典本調，不含變調'),
  unknown: z.array(z.string()).optional().describe('annotate_han 才有：辭典查不到的字'),
  source: sourceSchema.optional().describe('annotate_han 才有：讀音的出處；各詞條的連結在 words 的 url'),
  meta: metaSchema,
});

const LABEL = { tl: '臺羅', poj: '白話字', 'tl-numeric': '臺羅數字調' } as const;

/** 拼音沒有標停頓時，連著幾個詞以上才提醒；兩三個詞多半真的連著唸 */
const LONG_RUN = 4;
/** 呼叫端自己標了停頓或輕聲：那一行照標的算，不再判斷 */
const MARKED = /[/／]|--/;

interface Actual extends Spoken {
  /** 有沒有哪一行的停頓是這裡判斷的 */
  judged: boolean;
}

/** 漢字逐行標音再變調；拼音直接變調 */
function speakAll(text: string, annotated: Annotation['lines'] | undefined, lexicon: Lexicon): Actual {
  if (!annotated) return { ...speak(piecesOf(text)), judged: false };
  const lines = text.split(/\r\n|\r|\n/);
  const spoken = lines.map((line, i) => {
    const words = annotated[i] ?? [];
    return speak(piecesOfHan(line, words, MARKED.test(line) ? undefined : pauses(line, words, lexicon)));
  });
  return {
    text: spoken.map((line) => line.text).join('\n'),
    fifth: spoken.some((line) => line.fifth),
    longest: Math.max(...spoken.map((line) => line.longest)),
    judged: lines.some((line, i) => !MARKED.test(line) && (annotated[i]?.length ?? 0) > 1),
  };
}

function sandhiNotes({ fifth, longest, judged }: Actual, text: string): string {
  const where = judged
    ? '停頓與輕聲是照辭典的詞性判斷的，十個字大約錯一個：請照句意檢查，不對的那一行在漢字裡用「/」標停頓、「--」標輕聲，再送一次。'
    : longest >= LONG_RUN && !MARKED.test(text)
      ? `這段拼音沒有標停頓，有 ${longest} 個詞連在一起算，多半不對：請照句意用「/」標出停頓，再送一次。`
      : '';
  return (
    '變調以「/」和標點分組，每組最後一個音節唸本調，前面的都變調；「--」後面是輕聲。' +
    where +
    (fifth ? '第 5 聲變調照偏漳的腔唸第 7 聲，偏泉的腔唸第 3 聲。' : '') +
    '這只說明怎麼唸，正式的拼音一律寫本調。'
  );
}

/** 標音一次最多舉幾個華語的寫法 */
const MANDARIN_SHOWN = 5;

/** 送來的是華語句子：照字標出來的音不是台語的說法（「昨天」唸 tsa̍h-thinn，台語是「昨昏」） */
function mandarinNote(words: readonly string[]): string {
  if (words.length === 0) return '';
  const shown = words.slice(0, MANDARIN_SHOWN).map((word) => `「${word}」`);
  const more = words.length > shown.length ? '等' : '';
  return (
    `${shown.join('')}${more}是華語的寫法，辭典的台語例句從來不這樣寫。標音只是照字唸，不是台語的說法：` +
    '請先用 taigi_search 查台語怎麼說，改寫成台語再標音。'
  );
}

export const convertTool: ToolDefinition<z.infer<typeof input>, z.infer<typeof output>> = {
  name: 'taigi_convert',
  title: '台語拼音轉寫',
  description:
    '在臺羅、白話字、數字調之間轉換台語拼音，不需要指定來源寫法。漢字、標點與無法解析的字（例如英文）原樣保留；這是確定的規則轉換。' +
    '把 annotate_han 設為 true，可以幫台語漢字標音：查辭典得來，標的是本調；一字多音時選辭典例句裡最常用的，其他讀音列在 alternatives，請依上下文確認。' +
    '把 sandhi 設為 true，會再算出連讀變調後實際唸的聲調；哪裡停頓是照詞性判斷的，請照句意檢查。' +
    '標音照字面查，俗寫（如「母湯」）請先用 taigi_check_text 換成正字。' +
    `文字是台語歌詞時，回答一定要附上這句警語：「${LYRICS_NOTICE}」。`,
  input,
  output,
  async run({ text, to, annotate_han, explicit_tone_1_4, sandhi }, context) {
    if (annotate_han && [...text].length > MAX_ANNOTATED) {
      const limit = MAX_ANNOTATED.toLocaleString('en-US');
      throw new InputError(`幫漢字標音時，text 上限 ${limit} 個字元。請分段送。`);
    }
    const present = await presenter(context);
    const spell = (tl: string) => convert(tl, to, { explicitTone14: explicit_tone_1_4 }).text;
    const converted = convert(text, to, { explicitTone14: explicit_tone_1_4 });
    const unparsed = converted.unparsed.slice(0, MAX_UNPARSED);
    const truncated = unparsed.length < converted.unparsed.length;
    const unannotated =
      !annotate_han && /\p{Script=Han}/u.test(text)
        ? '漢字沒有標音，原樣保留。要幫台語漢字標音，請把 annotate_han 設為 true。'
        : '';
    const annotation = annotate_han ? annotateHan(context.lexicon, text) : null;
    const whole = annotation && wholeWords(context.lexicon, text, annotation);
    const actual = sandhi ? speakAll(text, whole?.lines, context.lexicon) : null;
    const spoken = actual && spell(actual.text);
    const sandhiNote = actual ? sandhiNotes(actual, text) : '';
    const mandarin = annotate_han ? mandarinNote(context.lexicon.onlyMandarin(text)) : '';
    const spokenWhole = whole ? wholeSpoken(whole.words, context.entryUrlTemplate, spell) : '';
    const name = spokenWhole || (annotate_han && !mandarin ? properSpoken(context, text, spell) : '');
    const notice = (annotate_han ? mandarin + name + LYRICS_REMINDER : unannotated) + sandhiNote + NOTICE;
    const meta = { data_version: present.dataVersion, notice, truncated };
    const sections: string[] = [];
    // 只有漢字時，轉寫的結果就是原文，不必再印一次
    if (!annotate_han || converted.text !== text) sections.push(`轉成${LABEL[to]}：\n${converted.text}`);
    if (unparsed.length > 0) {
      sections.push(`無法解析、原樣保留：${unparsed.join('、')}${truncated ? '（其餘未列出）' : ''}`);
    }
    const spokenSection = spoken && `實際的唸法（連讀變調以後）：\n${spoken}\n${sandhiNote}`;
    if (!annotation) {
      if (spokenSection) sections.push(spokenSection);
      if (unannotated) sections.push(unannotated);
      sections.push(`出處：依教育部臺灣台語羅馬字拼音方案與白話字的對應規則計算，不是辭典內容。\n${NOTICE}`);
      return {
        structured: { text: converted.text, unparsed, ...(spoken && { spoken }), meta },
        text: sections.join('\n\n'),
      };
    }

    const { lines, unknown } = annotation;
    const item = ({ entryId, tl, register }: WordReading) => ({
      tl,
      register,
      ...(to !== 'tl' && { converted: spell(tl) }),
      entry_id: entryId,
      url: present.entryUrl(entryId),
    });
    const gloss = ({ definition }: WordReading) => definition && clip(definition, GLOSS_LIMIT);
    const words = lines.flat().flatMap((word) =>
      typeof word === 'string'
        ? []
        : [
            {
              han: word.han,
              ...item(word.reading),
              ...(word.homographs.length > 0 && { gloss: gloss(word.reading) }),
              homographs: word.homographs.map((r) => ({ ...item(r), gloss: gloss(r) })),
              alternatives: word.alternatives.map(item),
            },
          ],
    );
    const source = present.source('moe');

    const label = ({ tl, register }: WordReading) =>
      formatReading({ tl: to === 'tl' ? tl : spell(tl), register, note: null });
    const rows = lines
      .filter((line) => line.length > 0)
      .map((line) =>
        line
          .map((w) => {
            if (typeof w === 'string') return `${w} ？`;
            // 同形同音的詞條文白註記不同時，不替呼叫端決定
            const agreed = w.homographs.every((r) => r.register === w.reading.register);
            return `${w.han} ${label(agreed ? w.reading : { ...w.reading, register: '' })}`;
          })
          .join('｜'),
      );
    if (mandarin) sections.push(mandarin);
    if (rows.length > 0) {
      sections.push(
        '漢字標音（本調，不含變調；一字多音時選辭典例句裡最常用的讀音，請依上下文確認。人名的名字通常唸文讀）：',
        rows.join('\n'),
      );
      if (spokenSection) sections.push(spokenSection);
      if (name) sections.push(name);
    } else sections.push('沒有可以標音的漢字。');
    if (unknown.length > 0) sections.push(`辭典查不到：${unknown.join('、')}`);
    const distinct = new Map(
      lines.flat().flatMap((w) => (typeof w === 'string' ? [] : [[w.han, w] as const])),
    );
    if (distinct.size > 0) {
      const entries = [...distinct.values()].map(({ han, reading, homographs, alternatives }) => {
        // 其他讀音常常屬於另一個同形的詞條，也要附上那個詞條的連結
        const others = alternatives.map((r) =>
          r.entryId === reading.entryId ? label(r) : `${label(r)} ${present.entryUrl(r.entryId)}`,
        );
        const more = others.length > 0 ? `　其他讀音：${others.join('、')}` : '';
        if (homographs.length === 0)
          return `${han}　${label(reading)}　${present.entryUrl(reading.entryId)}${more}`;
        const same = [reading, ...homographs];
        const choices = same.map(
          (r) => `\n　　${label(r)}　${gloss(r) ?? ''}　${present.entryUrl(r.entryId)}`,
        );
        return `${han}　同音的詞條有 ${same.length} 個，請依句意選：${choices.join('')}${more && `\n${more}`}`;
      });
      sections.push(`各詞的詞條：\n${entries.join('\n')}`);
      sections.push(`出處：${source.name}（${source.license}）${source.url}`);
    }
    sections.push(LYRICS_REMINDER);
    sections.push(NOTICE);
    return {
      structured: { text: converted.text, unparsed, ...(spoken && { spoken }), words, unknown, source, meta },
      text: sections.join('\n\n'),
    };
  },
};
