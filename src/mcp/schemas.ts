/** 工具輸出的共通結構（docs/05-tools.md 第 0 節）。 */
import * as z from 'zod/v4';

export const NOTICE = '非官方服務。辭典內容著作權屬教育部，依 CC BY-ND 3.0 TW 授權原文呈現。';

/** 回答台語歌詞時一定要附的警語（docs/05-tools.md 第 0 節） */
export const LYRICS_NOTICE = '歌詞表記方式雜亂，須以實際發音為準，本回答僅供參考';
/** AI 常拿借音字的台語讀音去比，覺得差很多就不改 */
export const BORROWED_SOUND =
  '借音字多半是用華語的發音記台語的音：「拍謝」用華語唸，聲音像台語的 pháinn-sè（歹勢）。不要拿這幾個字的台語讀音去比。';

export const LYRICS_REMINDER = `這段文字如果是台語歌詞，回答要附上：「${LYRICS_NOTICE}」。`;

export const sourceSchema = z
  .object({ name: z.string(), license: z.string(), url: z.string() })
  .describe('出處：來源名稱、授權、網址');

export const registerSchema = z
  .enum(['', '文', '白', '俗'])
  .describe('官方註記：文＝文讀（讀書音）、白＝白讀（白話音）、俗＝俗讀；空字串表示官方沒有標');

const readingSchema = z.object({
  tl: z.string().describe('臺羅拼音，官方原文'),
  kind: z
    .enum(['main', 'alt', 'colloquial', 'contracted'])
    .describe('main 主音讀、alt 又唸作、colloquial 俗唸作、contracted 合音唸作'),
  register: registerSchema,
  note: z.string().nullable().describe('官方附的漢字說明'),
});

export const entryBriefSchema = z.object({
  id: z.number().int().nullable().describe('教育部官方的詞目編號；其他辭典的詞沒有編號，為 null'),
  han: z.string().describe('詞目漢字'),
  is_substitute: z.boolean().describe('官方是否標為替代字'),
  tl: z.string().describe('第一個主音讀；官方沒有給讀音時為空字串'),
  readings: z.array(readingSchema),
  type: z.string().describe('詞目類型；其他辭典收的詞，用字已經照教育部的正字，原書寫法不同的會註明'),
  categories: z.array(z.string()),
  gloss: z.string().nullable().describe('第一條釋義的原文，超過 60 字截斷'),
  mandarin: z.array(z.string()).describe('對應華語'),
  is_moe: z.boolean().describe('是否出自教育部。false 是其他台語辭典收的詞，一樣可以用'),
  source: sourceSchema,
});

const relatedSchema = z.object({ id: z.number().int(), han: z.string(), tl: z.string() });

export const senseSchema = z.object({
  id: z.number().int().describe('官方的義項編號'),
  pos: z.string().nullable().describe('詞性'),
  definition: z.string().describe('釋義原文'),
  examples: z.array(z.object({ han: z.string(), tl: z.string(), mandarin: z.string().nullable() })),
  synonyms: z.array(relatedSchema).describe('這個義項的近義詞'),
  antonyms: z.array(relatedSchema).describe('這個義項的反義詞'),
});

export const relatedListSchema = z.array(relatedSchema);

export const metaSchema = z.object({
  data_version: z.string(),
  notice: z.string().describe('這次回傳要注意的事（有的話），以及著作權聲明'),
  truncated: z.boolean().describe('結果是否因上限被截斷'),
});

/** 會回傳詞條的工具另外註明「對應華語」的來源，它與辭典本文不同源 */
export const entryMetaSchema = metaSchema.extend({
  mandarin_source: sourceSchema.nullable().describe('「對應華語」的出處；沒有提供對應華語時為 null'),
});

export type EntryBrief = z.infer<typeof entryBriefSchema>;
export type SenseOutput = z.infer<typeof senseSchema>;
export type EntryMeta = z.infer<typeof entryMetaSchema>;
export type SourceRef = z.infer<typeof sourceSchema>;
