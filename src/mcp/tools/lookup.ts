import * as z from 'zod/v4';
import type { ExtEntry } from '../../core/extended.ts';
import type { Variant } from '../../core/lexicon.ts';
import { bareText, officialMatches } from '../../core/sound.ts';
import { hanKey, hasHan, searchKey } from '../../core/text.ts';
import { hasToneInfo, keyTonal, keyToneless, parseWord } from '../../core/tl.ts';
import type { Entry, ExtendedKey } from '../../store/types.ts';
import { formatBrief, formatEntry, formatFooter } from '../format.ts';
import { presenter, related, sense } from '../present.ts';
import { entryBriefSchema, entryMetaSchema, relatedListSchema, senseSchema } from '../schemas.ts';
import { isLikely, SUGGESTIONS, soundsLike } from '../sounds-like.ts';
import {
  choice,
  InputError,
  inputObject,
  integer,
  queryString,
  type ToolContext,
  type ToolDefinition,
} from '../tool.ts';

const MAX_LIMIT = 20;

const input = inputObject({
  query: queryString(
    50,
    '漢字（毋通）、拼音（m̄-thang、m7-thang1、m thang）或詞目編號（1060）',
    '缺少 query。請輸入要查的漢字、拼音或詞目編號，例如「毋通」。',
  ),
  detail: choice('detail', ['brief', 'full']).default('full').describe('full 回完整詞條；brief 只回摘要'),
  limit: integer('limit', 1, MAX_LIMIT).default(5).describe('最多回幾個詞條'),
});

const output = z.object({
  results: z.array(
    entryBriefSchema.extend({
      match: z
        .enum(['exact', 'toneless', 'han_variant', 'colloquial_spelling', 'extended'])
        .describe(
          'exact 完全相符；toneless 不計聲調相符；han_variant 經由異用字或異體寫法找到；colloquial_spelling 查的是俗寫（如「母湯」），回傳的是正字；extended 教育部辭典沒有收，來自擴充詞庫，非教育部用字',
        ),
      matched_variant: z.string().nullable().describe('經由異用字或俗寫找到時，是使用者查的那個寫法'),
      senses: z.array(senseSchema).optional(),
      han_variants: z.array(z.string()).optional().describe('教育部收錄的異用字'),
      synonyms: relatedListSchema.optional().describe('詞目層級的近義詞'),
      antonyms: relatedListSchema.optional().describe('詞目層級的反義詞'),
    }),
  ),
  suggestions: z
    .array(entryBriefSchema)
    .describe(
      '教育部辭典查無結果時，最接近的幾個教育部詞條；結果出自擴充詞庫時，是讀音相同或音近義同的教育部詞條，確認意思相同的話請改用它的寫法。為什麼建議，寫在 meta.notice',
    ),
  meta: entryMetaSchema,
});

/** 為什麼建議這個詞條 */
interface Suggestion {
  entry: Entry;
  reason: 'mandarin' | 'headword' | 'sound' | 'meaning';
}

type Match = z.infer<typeof output>['results'][number]['match'];

/** 找到的詞：教育部詞條；沒有時是教育部學科術語的對譯，再沒有才是擴充詞庫的詞（非教育部用字） */
interface Found {
  official: Entry[];
  extended: ExtEntry[];
  match: Match;
  more: boolean;
  /** 查的是俗寫時，對照表的那一列 */
  variant?: Variant;
}

const found = (list: { official?: Entry[]; extended?: ExtEntry[] }, match: Match, limit: number): Found => {
  const { official = [], extended = [] } = list;
  return {
    official: official.slice(0, limit),
    extended: extended.slice(0, limit),
    match,
    more: official.length > limit || extended.length > limit,
  };
};

async function byId({ store }: ToolContext, query: string): Promise<Found> {
  const id = Number(query.normalize('NFKC'));
  return found({ official: Number.isSafeInteger(id) ? await store.getEntries([id]) : [] }, 'exact', 1);
}

/**
 * 辭典沒有收的詞：學科術語有就只列學科術語，沒有才列擴充詞庫。學科術語是教育部的寫法，
 * 怎麼找到的照實標：「台灣」找到「臺灣」是另一種寫法
 */
async function beyond(
  { store }: ToolContext,
  by: ExtendedKey,
  key: string,
  limit: number,
  query = '',
): Promise<Found | undefined> {
  const words = await store.findExtended(by, key);
  if (words.length === 0) return undefined;
  const { sources } = await store.meta();
  const terms = words.filter((word) => sources.get(word.sourceId)?.isMoe);
  if (terms.length === 0) return found({ extended: words }, 'extended', limit);
  if (by === 'toneless') return found({ extended: terms }, 'toneless', limit);
  const exact = by === 'han' ? terms.filter((word) => hanKey(word.han) === hanKey(query)) : terms;
  return exact.length > 0
    ? found({ extended: exact }, 'exact', limit)
    : found({ extended: terms }, 'han_variant', limit);
}

/** 詞目 → 教育部異用字 → 俗寫對照表 → 學科術語 → 擴充詞庫，前一層有結果就不往下 */
async function byHan(context: ToolContext, query: string, limit: number): Promise<Found> {
  const { store } = context;
  const key = searchKey(query);
  const { same, variants } = await store.findByHan(key, MAX_LIMIT + 1);
  // 查詢鍵把「台」「臺」視為同一字：寫法真的相同的優先，沒有才用另一種寫法的
  const exact = same.filter((e) => hanKey(e.han) === hanKey(query));
  if (exact.length > 0) return found({ official: exact }, 'exact', limit);
  if (same.length > 0) return found({ official: same }, 'han_variant', limit);
  if (variants.length > 0) return found({ official: variants }, 'han_variant', limit);

  // 到這裡才取詞表：讀一次 context.lexicon 就會載入整份，直接查得到的詞用不到它
  const variant = context.lexicon.variants.get(bareText(query));
  if (variant) {
    // 正字由好幾個詞組成時（金拍謝 → 真＋歹勢），每個詞都要列，不受 limit 限制
    const official = await store.getEntries(variant.targets.map((t) => t.entryId));
    return { ...found({ official }, 'colloquial_spelling', MAX_LIMIT), variant };
  }
  return (await beyond(context, 'han', key, limit, query)) ?? found({}, 'extended', limit);
}

/** 教育部詞條（聲調相同 → 不計聲調）→ 學科術語與擴充詞庫（同樣的順序） */
async function byReading(context: ToolContext, query: string, limit: number): Promise<Found> {
  const { store } = context;
  const syllables = parseWord(query, { acceptPoj: true });
  if (!syllables) {
    throw new InputError(
      `「${query}」不是漢字、詞目編號，也不是可辨識的台語拼音。請輸入漢字（毋通）、臺羅或白話字（m̄-thang、m7-thang1），音節之間用連字號或空格分開。`,
    );
  }
  const keys = [
    ...(hasToneInfo(query) ? [['tonal', keyTonal(syllables)] as const] : []),
    ['toneless', keyToneless(syllables)] as const,
  ];
  for (const [by, key] of keys) {
    const official = await store.findByReading(by, key, limit + 1);
    if (official.length > 0) return found({ official }, by === 'tonal' ? 'exact' : 'toneless', limit);
  }
  for (const [by, key] of keys) {
    const words = await beyond(context, by, key, limit);
    if (words) return words;
  }
  return found({}, 'exact', limit);
}

/**
 * 查不到漢字時，最可能的幾種情況各列幾個：查的是華語詞（廁所 → 便所）、
 * 是長一點的詞目的一部分、是照聲音借來的字（嘎逼 → 咖啡）。
 */
async function suggestByHan(context: ToolContext, query: string): Promise<Suggestion[]> {
  const { store } = context;
  const [mandarin, part] = await Promise.all([
    store.findByMandarin(query, SUGGESTIONS),
    store.search({ query, scope: 'headword', limit: SUGGESTIONS, offset: 0, includeExtended: false }),
  ]);
  const out = new Map<number, Suggestion['reason']>();
  const add = (ids: readonly number[], reason: Suggestion['reason']) => {
    for (const id of ids) if (out.size < SUGGESTIONS && !out.has(id)) out.set(id, reason);
  };
  add(mandarin, 'mandarin');
  add(
    part.hits.flatMap((h) => h.id ?? []),
    'headword',
  );
  // 已經知道是華語詞，就不必再猜聲音
  if (mandarin.length === 0)
    add(
      soundsLike(context, query, isLikely).map((e) => e.id),
      'sound',
    );
  const entries = await store.getEntries([...out.keys()]);
  return entries.map((entry) => ({ entry, reason: out.get(entry.id) ?? 'headword' }));
}

async function suggestBySound(context: ToolContext, query: string): Promise<Suggestion[]> {
  const entries = await context.store.getEntries(soundsLike(context, query).map((e) => e.id));
  return entries.map((entry) => ({ entry, reason: 'sound' }));
}

/** 擴充詞庫的詞在教育部辭典裡可能的寫法 */
async function officialSpellings({ store, lexicon }: ToolContext, words: readonly ExtEntry[]) {
  const owners = words.slice(0, SUGGESTIONS).flatMap((word) => officialMatches(lexicon, word));
  return store.getEntries([...new Set(owners)].slice(0, SUGGESTIONS).map((o) => lexicon.entry(o).id));
}

const SUGGESTION_TITLE: Record<Suggestion['reason'], string> = {
  mandarin: '如果查的是華語詞，對應的台語詞是：',
  headword: '詞目裡包含這幾個字的：',
  sound: '發音接近的：',
  meaning: '教育部辭典裡讀音相同，或音近義同的詞條。確認意思相同的話，請用這裡的寫法：',
};

const BORROWED_FOUND =
  '查不到這個寫法，可能是照聲音寫的借音字：請看發音接近的那幾個詞的釋義，挑意思與句子相符的；都不合就用 taigi_sound_match 查，並在 hint 填意思。';
const READING_FOUND =
  '查不到這個拼音：請看發音接近的那幾個詞的釋義，挑意思相符的；都不合就用 taigi_sound_match 查，並在 hint 填意思。';
const NOTHING_FOUND =
  '查不到這個寫法。如果是照聲音寫的借音字（如「母湯」），請用 taigi_sound_match 查，並在 hint 填意思；如果是華語詞，請用 taigi_search，scope 設為 mandarin。不要自己造一個寫法。';

export const lookupTool: ToolDefinition<z.infer<typeof input>, z.infer<typeof output>> = {
  name: 'taigi_lookup',
  title: '查台語詞條',
  description:
    '用漢字、拼音或詞目編號查教育部《臺灣台語常用詞辭典》的完整詞條：讀音（標明文讀、白讀）、詞性、釋義、例句、異用字、近反義詞、對應華語。' +
    '知道確切寫法或讀音時用這個；只知道大概的音請用 taigi_sound_match，只知道華語意思請用 taigi_search。拼音可用臺羅、白話字或數字調，不標調也能查。' +
    '教育部沒有收的詞會改查擴充詞庫，並標明「非教育部用字」。引用釋義與例句時請照錄原文，並附上回傳的出處連結。',
  input,
  output,
  async run({ query, detail, limit }, context) {
    const byNumber = /^\p{Nd}+$/u.test(query);
    const han = hasHan(query);
    const { official, extended, match, more, variant } = byNumber
      ? await byId(context, query)
      : han
        ? await byHan(context, query, limit)
        : await byReading(context, query, limit);
    // 來源資料在上面第一次查詢時已經一起讀進來
    const present = await presenter(context);

    const matched_variant = match === 'han_variant' || match === 'colloquial_spelling' ? query : null;
    const results = [
      ...official.map((e) => ({
        ...present.brief(e),
        match,
        matched_variant,
        ...(detail === 'full' && {
          senses: e.senses.map(sense),
          han_variants: e.hanVariants,
          synonyms: related(e.synonyms),
          antonyms: related(e.antonyms),
        }),
      })),
      ...extended.map((e) => ({ ...present.extended(e), match, matched_variant })),
    ];
    let suggested: Suggestion[] = [];
    // 學科術語是教育部自己的寫法，不必再建議改用辭典裡同音的詞
    const terms = extended.length > 0 && extended.every((e) => present.isMoe(e.sourceId));
    if (extended.length > 0) {
      const same = terms ? [] : await officialSpellings(context, extended);
      const meant = han ? await context.store.findByMandarin(query, SUGGESTIONS) : [];
      const others = meant.filter((id) => !same.some((e) => e.id === id));
      suggested = [
        ...same.map((entry): Suggestion => ({ entry, reason: 'meaning' })),
        ...(await context.store.getEntries(others)).map(
          (entry): Suggestion => ({ entry, reason: 'mandarin' }),
        ),
      ];
    } else if (official.length === 0 && !byNumber) {
      suggested = await (han ? suggestByHan(context, query) : suggestBySound(context, query));
    }
    const suggestions = suggested.map(({ entry }) => present.brief(entry));
    const groups = Object.entries(SUGGESTION_TITLE).flatMap(([reason, title]) => {
      const list = suggestions.filter((_, i) => suggested[i]?.reason === reason);
      return list.length > 0 ? [{ title, list }] : [];
    });
    const why = groups.map(({ title, list }) => `${title}${list.map((e) => e.han).join('、')}。`);
    // 下一步該怎麼做。有些 AI 工具只看結構化資料，所以每一句都同時放進 meta.notice
    const bySound = suggested.some(({ reason }) => reason === 'sound');
    const advice = [
      ...(match === 'toneless' && results.length > 0
        ? [`這些是依不計聲調的拼音「${query}」找到的，請依釋義確認是哪一個詞。`]
        : []),
      ...(more
        ? [`還有其他相符的詞條，沒有全部列出。可以把 limit 調大（最多 ${MAX_LIMIT}），或查得更精確。`]
        : []),
      ...(bySound ? [han ? BORROWED_FOUND : READING_FOUND] : []),
      ...(results.length === 0 && han && !bySound ? [NOTHING_FOUND] : []),
    ];
    const reasons = why.length > 0 ? `suggestions 的理由：${why.join('')}` : '';
    const meta = present.meta(more, reasons + advice.join(''));

    const sections: string[] = [];
    if (results.length === 0) {
      sections.push(`辭典裡查不到「${query}」。`);
    } else {
      if (match === 'han_variant') {
        const words = [...new Set(results.map((e) => e.han))].join('、');
        sections.push(`「${query}」是另一種寫法，教育部推薦用字是「${words}」。`);
      }
      if (variant) {
        const word = variant.targets.map((t) => t.han).join('');
        const tl = variant.targets.map((t) => t.tl).join(' ');
        const note = variant.note ? `備註：${variant.note}。` : '';
        sections.push(`「${query}」是俗寫，正字是「${word}」（${tl}）。${note}`);
      }
      if (terms) {
        sections.push(
          `教育部辭典沒有收「${query}」。以下出自教育部學科術語的對譯，不是辭典的詞目，沒有例句；引用時請寫明出處。`,
        );
      } else if (extended.length > 0) {
        sections.push(`教育部辭典沒有收「${query}」。以下出自擴充詞庫，不是教育部用字，引用時請說明。`);
      }
      sections.push(...results.map((e) => (detail === 'full' ? formatEntry(e) : formatBrief(e))));
    }
    for (const { title, list } of groups) sections.push(title, ...list.map((e) => formatBrief(e)));
    sections.push(...advice);
    sections.push(formatFooter(meta, [...results, ...suggestions]));
    return { structured: { results, suggestions, meta }, text: sections.join('\n\n') };
  },
};
