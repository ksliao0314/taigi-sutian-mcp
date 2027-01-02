import * as z from 'zod/v4';
import { unwrapQuestion } from '../../core/query.ts';
import { asTyped, hasBigram, hasHan, stripHanMarks, trimPunctuation } from '../../core/text.ts';
import type { SurveyedWord } from '../../store/types.ts';
import { formatBrief, formatFooter } from '../format.ts';
import { exampleWording, similarSentences } from '../phrase.ts';
import { presenter } from '../present.ts';
import { entryBriefSchema, entryMetaSchema, sourceSchema } from '../schemas.ts';
import { isLikely, soundsLike } from '../sounds-like.ts';
import { officialSpoken } from '../spoken.ts';
import {
  choice,
  InputError,
  inputObject,
  integer,
  queryString,
  type ToolContext,
  type ToolDefinition,
} from '../tool.ts';

const input = inputObject({
  query: queryString(50, '搜尋字串', '缺少 query。請輸入要搜尋的字詞，例如「不好意思」。'),
  scope: choice('scope', ['mandarin', 'headword', 'definition', 'example', 'all'])
    .default('all')
    .describe(
      'mandarin 用華語找台語；headword 詞目與異用字；definition 釋義；example 例句漢字；all 以上全部。只輸入一個字時，只找得到 mandarin 與 headword 的',
    ),
  limit: integer('limit', 1, 50).default(10).describe('最多回幾筆'),
  offset: integer('offset', 0, 1_000_000).default(0).describe('略過前幾筆，翻頁用'),
  include_extended: z
    .boolean({ error: 'include_extended 必須是 true 或 false。' })
    .default(true)
    .describe(
      '是否包含其他台語辭典收的詞（公視新詞、台灣地名、iTaigi、台華線頂）。只比對華語或漢字完全相同的；教育部有這個詞時排在後面',
    ),
});

const output = z.object({
  results: z.array(
    entryBriefSchema.extend({
      matched_in: z.enum(['mandarin', 'headword', 'definition', 'example']).describe('在哪裡命中'),
      snippet: z.string().describe('命中處前後的原文'),
      snippet_source: sourceSchema
        .nullable()
        .describe('命中的文字出自教育部以外的來源時，是那個來源；其餘為 null'),
    }),
  ),
  total: z.number().int().nullable().describe('命中總數；筆數太多、沒有全部核對時為 null'),
  extended_total: z.number().int().describe('其中有幾筆是其他台語辭典收的詞；教育部有這個詞時都排在後面'),
  meta: entryMetaSchema,
});

const MATCHED_IN_LABEL = { mandarin: '華語', headword: '詞目', definition: '釋義', example: '例句' } as const;

/** 別的辭典有現成的詞時，不要再用教育部的字拼一個代替 */
const USE_WORD = '有現成的詞就用現成的，不要另外拼一個代替。';
const DO_NOT_COIN =
  '要翻的是整句話，就照例句的說法把這些詞接起來；要的是一個詞，就先換個常見的華語說法再搜尋，還是沒有就照實說沒有，不要自己拼一個新詞。';

/** 「詞彙比較」的說法，一個華語詞最多列幾種 */
const MAX_SURVEYED = 6;

/**
 * 官方「詞彙比較」調查過的華語詞，十個腔調各怎麼說。同一個華語詞常有好幾個台語詞，這是選哪一個的依據。
 * 不是詞目的說法查不到詞條，所以標明並附上羅馬字。
 */
function dialectSpread(surveyed: readonly SurveyedWord[]): string {
  const word = ({ han, tl, dialects, isHeadword }: SurveyedWord) => {
    const written = stripHanMarks(han);
    const note = isHeadword ? '' : `（${written === tl ? '' : `${tl}，`}不是詞目）`;
    return `${written}${note} ${dialects} 個`;
  };
  // 表裡有的華語詞只差在附註，分開說：父親(敘述)、父親(面稱)
  return [...Map.groupBy(surveyed, ({ term }) => term)]
    .map(([term, words]) => {
      const rest = words.length - MAX_SURVEYED;
      const listed = words.slice(0, MAX_SURVEYED).map(word).join('、');
      return `辭典調查過十個腔調怎麼說「${term}」：${listed}${rest > 0 ? `，另外還有 ${rest} 種說法` : ''}。`;
    })
    .join('');
}

/** 查不到時的下一步。查的常是照聲音寫的借音字，這時照字面猜意思會換成不相干的詞 */
function notFound(query: string, context: ToolContext): string[] {
  const shorter = '可以換一個較短或較常見的說法再搜尋';
  if (!hasHan(query)) return [`${shorter}；已知拼音時請用 taigi_lookup。`];
  const words = soundsLike(context, query, isLikely).map((e) => `${stripHanMarks(e.han)}（編號 ${e.id}）`);
  return [
    `「${query}」如果是照聲音寫的借音字（如「母湯」），請用 taigi_sound_match 查，知道意思就填 hint；不要照字面猜意思，也不要自己換一個詞。`,
    ...(words.length > 0
      ? [`發音接近的詞目有${words.join('、')}，這只看聲音，對的不一定在裡面，請用 taigi_lookup 核對意思。`]
      : []),
    `如果是華語詞，${shorter}。`,
  ];
}

export const searchTool: ToolDefinition<z.infer<typeof input>, z.infer<typeof output>> = {
  name: 'taigi_search',
  title: '搜尋台語辭典',
  description:
    '在教育部《臺灣台語常用詞辭典》裡搜尋。最常用的是「用華語找台語」：scope 設為 mandarin，輸入華語詞（如「不好意思」），找出對應的台語詞。' +
    '要把整句華語翻成台語時也可以輸入整句：會拆開來找，並附上辭典裡最像的例句，照那些例句的說法接起來。' +
    '也可以找詞目裡含某些字的詞，或搜尋釋義與例句。已經知道台語寫法或讀音時請用 taigi_lookup。' +
    '引用釋義與例句時請照錄原文，並附上回傳的出處連結。',
  input,
  output,
  async run({ query: typed, scope, limit, offset, include_extended }, context) {
    const query = unwrapQuestion(trimPunctuation(typed));
    // 釋義與例句的索引是兩個字一組。沒有指定範圍的照樣找對應華語與詞目
    if ((scope === 'definition' || scope === 'example') && !hasBigram(query)) {
      throw new InputError(
        `「${query}」太短，搜尋釋義與例句至少要連續兩個字。只查一個字時，請把 scope 設為 headword（詞目）或 mandarin（華語）。`,
      );
    }
    const found = await context.store.search({
      query,
      scope,
      limit,
      offset,
      includeExtended: include_extended,
    });
    const { hits, surveyed, phrase, sentences, total, relaxed, placed } = found;
    const { extendedTotal, extendedFrom, extendedEarly, extendedWhole } = found;
    // 來源資料在搜尋的第一次往返時已經一起讀進來
    const present = await presenter(context);
    const entries = new Map(
      (await context.store.getEntries(hits.flatMap((h) => h.id ?? []))).map((e) => [e.id, e]),
    );
    const results = hits.flatMap(({ id, extended, matchedIn, snippet, snippetSource }) => {
      const entry = id === null ? undefined : entries.get(id);
      const brief = extended ? present.extended(extended) : entry && present.brief(entry);
      const snippet_source = snippetSource === null ? null : present.source(snippetSource);
      return brief ? [{ ...brief, matched_in: matchedIn, snippet, snippet_source }] : [];
    });
    // 超過最後一頁時沒有更多了；沒有算出總數的，也一樣
    const truncated = results.length > 0 && (total === null || offset + results.length < total);
    const words = relaxed.map((t) => `「${asTyped(query, t)}」`).join('、');
    const whole =
      extendedWhole > 0
        ? `教育部辭典的對應華語沒有「${query}」，其他台語辭典有，列在前面（${extendedWhole} 筆）：直接用，寫明出自哪本辭典就好。`
        : '';
    const how = {
      only: whole ? `${whole}其他是用${words}找的教育部詞條。` : `沒有「${query}」這個詞，改用${words}找。`,
      before: `${whole || `對應華語沒有「${query}」這個詞。`}${whole ? '其他的' : ''}先列用${words}找的，後面是釋義、例句裡提到它的，不一定是這個意思。`,
      after: `對應華語沒有「${query}」這個詞，另外用${words}找的排在後面。`,
    }[placed];
    const similar = similarSentences(query, sentences, context.entryUrlTemplate);
    const mentioned = found.onlyMentioned
      ? `${whole || `對應華語沒有「${query}」這個詞。`}${whole ? '其他的' : '下面'}是釋義、例句裡提到它的，不一定是這個意思，不要直接當成它的台語說法。${similar && '台語怎麼說，請先看最後附的例句。'}`
      : '';
    const instead = (words && `${how}請確認意思。${whole ? USE_WORD : DO_NOT_COIN}`) || mentioned;
    const spread = offset === 0 ? dialectSpread(surveyed) + exampleWording(query, phrase) : '';
    const next: string[] = [];
    if (results.length === 0) {
      if (!total && !spread && offset === 0) next.push(...notFound(query, context));
    } else {
      if (extendedTotal > extendedEarly) {
        const reached = extendedFrom < offset + results.length;
        const last = reached ? '排在最後' : `排在最後，把 offset 設為 ${extendedFrom} 可看`;
        const where = extendedEarly > 0 ? `提前列出的 ${extendedEarly} 筆以外都${last}` : last;
        next.push(`其中 ${extendedTotal} 筆是其他台語辭典收的詞，一樣可以用，${where}。`);
      }
      if (truncated) next.push(`還有更多結果，把 offset 設為 ${offset + results.length} 可看下一頁。`);
    }
    const spoken = officialSpoken(
      [...found.sameSpelling, ...hits.flatMap(({ extended }) => extended ?? [])],
      context.entryUrlTemplate,
    );
    const meta = present.meta(
      truncated,
      (results.length > 0 ? instead : '') + spread + next.join('') + spoken + similar,
    );

    const sections: string[] = [];
    if (results.length === 0) {
      sections.push(
        total || offset > 0
          ? `「${query}」${total ? `共 ${total} 筆，` : ''}offset ${offset} 之後沒有結果。`
          : `找不到含「${query}」的詞條。`,
      );
      if (spread) sections.push(spread);
    } else {
      const count = total === null ? '筆數很多，沒有全部核對' : `共 ${total} 筆`;
      if (instead) sections.push(instead);
      if (spread) sections.push(spread);
      sections.push(`「${query}」${count}，以下是第 ${offset + 1} 到 ${offset + results.length} 筆。`);
      sections.push(
        ...results.map((e) => {
          // 教育部詞條經由別的來源的華語找到時，註明那段文字的出處
          const from = e.id !== null && e.is_moe && e.snippet_source;
          const credit = from ? `（出自${from.name}，${from.license}）${from.url}` : '';
          return formatBrief(e, [`命中${MATCHED_IN_LABEL[e.matched_in]}：${e.snippet}${credit}`]);
        }),
      );
    }
    sections.push(...next);
    if (spoken) sections.push(spoken);
    if (similar) sections.push(similar);
    sections.push(formatFooter(meta, results));
    return {
      structured: { results, total, extended_total: extendedTotal, meta },
      text: sections.join('\n\n'),
    };
  },
};
