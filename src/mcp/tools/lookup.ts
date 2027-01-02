import * as z from 'zod/v4';
import { checkText } from '../../core/check.ts';
import type { ExtEntry } from '../../core/extended.ts';
import type { Variant } from '../../core/lexicon.ts';
import { isDefinedAs, isPlainer } from '../../core/mandarin.ts';
import { type Plain, plainWord, sameReading } from '../../core/query.ts';
import {
  bareText,
  type Confidence,
  MAX_SYLLABLES,
  mixedParts,
  officialMatches,
  readSoundInput,
} from '../../core/sound.ts';
import { parseText } from '../../core/subtitle.ts';
import {
  asTyped,
  hanKey,
  hasHan,
  mandarinKey,
  mandarinText,
  searchKey,
  stripHanMarks,
} from '../../core/text.ts';
import {
  hasToneInfo,
  keyTonal,
  keyToneless,
  numbered,
  parseRunTogether,
  parseWord,
  toneless,
} from '../../core/tl.ts';
import type { Entry, ExamplePhrase, ExtendedKey, MandarinHit } from '../../store/types.ts';
import { formatBrief, formatEntry, formatFooter } from '../format.ts';
import { linkedEntries } from '../linked.ts';
import { type Attested, attest, exampleWording, similarSentences } from '../phrase.ts';
import { elsewhereNote, presenter, related, sense } from '../present.ts';
import { entryBriefSchema, entryMetaSchema, relatedListSchema, senseSchema } from '../schemas.ts';
import { isLikely, SUGGESTIONS, soundParts, soundsLike } from '../sounds-like.ts';
import { officialSpoken, properSpoken, unlistedSpoken } from '../spoken.ts';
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

const MAX_LIMIT = 20;
/** 拆開來列的詞條，還要列聲音相近的時候最多幾個 */
const MAX_PIECES = 3;
/** 華語的說法最多幾個字。更長的是整句話，拆開來的前幾個字沒有用處，要用 taigi_search 找 */
const MAX_SAYING = 8;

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
          'exact 完全相符；toneless 不計聲調相符；han_variant 經由異用字或異體寫法找到；colloquial_spelling 查的是俗寫（如「母湯」）或別的辭典的寫法（如「莊腳」），回傳的是正字；extended 教育部辭典沒有收，其他台語辭典有收',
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
      '教育部辭典查無結果時，最接近的幾個教育部詞條，或其他辭典對這個華語詞的說法；結果出自其他辭典時，是讀音相同或音近義同的教育部詞條，確認是同一個詞的話，用字照它的。為什麼建議，寫在 meta.notice',
    ),
  meta: entryMetaSchema,
});

/** 為什麼建議這個詞條 */
interface Suggestion {
  entry: Entry | ExtEntry;
  reason:
    | 'elsewhere'
    | 'mandarin'
    | 'spelled'
    | 'written'
    | 'pieces'
    | 'simpler'
    | 'mentioned'
    | 'headword'
    | 'linked'
    | 'sound'
    | 'meaning'
    | 'part'
    | 'negation'
    | 'spoken'
    | 'kin'
    | 'variant';
}

type Match = z.infer<typeof output>['results'][number]['match'];

/** 找到的詞：教育部詞條；沒有時是教育部學科術語的對譯，再沒有才是其他辭典的詞 */
interface Found {
  official: Entry[];
  extended: ExtEntry[];
  match: Match;
  more: boolean;
  /** 查的是俗寫時，對照表的那一列 */
  variant?: Variant;
  /** 有詞目就這樣寫，同時也是這些詞條的異用字（「要」是「欲」的異用字） */
  alsoFor?: number[];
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

/** 詞目編號：1060、#1060，或直接貼上詞條網址 */
const ENTRY_ID = /^(?:#|https?:\/\/sutian\.moe\.edu\.tw\/\S*\/su\/)?(\p{Nd}+)(?:\/?(?:#\p{Nd}*)?)$/u;

async function byId({ store }: ToolContext, number: string): Promise<Found> {
  const id = Number(number.normalize('NFKC'));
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
  // 教育部也收，只是用別的字寫的（莊腳 → 庄跤）：直接給教育部的詞條
  const ids = [...new Set(words.flatMap(({ moeEntryId }) => moeEntryId ?? []))];
  if (ids.length > 0) return found({ official: await store.getEntries(ids) }, 'colloquial_spelling', limit);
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
const HAS_LATIN = /\p{Script=Latin}/u;

async function byHan(context: ToolContext, query: string, limit: number): Promise<Found> {
  const { store } = context;
  const key = searchKey(query);
  const { same, variants } = await store.findByHan(key, MAX_LIMIT + 1);
  // 查詢鍵把「台」「臺」視為同一字：寫法真的相同的優先，沒有才用另一種寫法的
  const exact = same.filter((e) => hanKey(e.han) === hanKey(query));
  if (exact.length > 0) {
    return { ...found({ official: exact }, 'exact', limit), alsoFor: variants.map(({ id }) => id) };
  }
  if (same.length > 0) return found({ official: same }, 'han_variant', limit);
  if (variants.length > 0) return found({ official: variants }, 'han_variant', limit);

  // 到這裡才取詞表：讀一次 context.lexicon 就會載入整份，直接查得到的詞用不到它
  const variant = context.lexicon.variantOf(bareText(query));
  if (variant) {
    // 正字由好幾個詞組成時（金拍謝 → 真＋歹勢），每個詞都要列，不受 limit 限制
    const official = await store.getEntries(variant.targets.map((t) => t.entryId));
    return { ...found({ official }, 'colloquial_spelling', MAX_LIMIT), variant };
  }
  return (await beyond(context, 'han', key, limit, query)) ?? found({}, 'extended', limit);
}

/** 漢羅（m̄通、食pn̄g）：漢字相同、羅馬字的讀音也相同的詞條。不是漢羅，或不是一個詞時是 null */
async function byMixedScript(context: ToolContext, query: string, limit: number): Promise<Found | null> {
  if (!HAS_LATIN.test(query) || context.lexicon.byHan(query).length > 0) return null;
  const parts = mixedScript(context, query);
  const [only, ...others] = parts?.owners ?? [];
  if (only === undefined || others.length > 0) return null;
  const official = await context.store.getEntries([context.lexicon.entry(only).id]);
  return found({ official }, parts?.toned ? 'exact' : 'toneless', limit);
}

/** 漢羅的每一段是哪個詞 */
function mixedScript({ lexicon }: ToolContext, query: string): { owners: number[]; toned: boolean } | null {
  const input = readSoundInput(lexicon, query);
  if (input.type === 'unreadable' || !input.han || input.count > MAX_SYLLABLES) return null;
  const parts = mixedParts(lexicon, input);
  return parts && { owners: parts.map(({ owner }) => owner), toned: input.toned };
}

/** 連著寫的拼音，辭典沒有的才查擴充詞庫，只試最可能的幾種切法 */
const EXTENDED_CUTS = 3;

/** 教育部詞條（聲調相同 → 不計聲調）→ 學科術語與擴充詞庫（同樣的順序） */
async function byReading(context: ToolContext, query: string, limit: number): Promise<Found> {
  const { store } = context;
  const apart = parseWord(query, { acceptPoj: true });
  const ways = apart ? [apart] : parseRunTogether(query, { acceptPoj: true });
  if (ways.length === 0) {
    throw new InputError(
      `「${query}」不是漢字、詞目編號，也不是可辨識的台語拼音。請輸入漢字（毋通）、臺羅或白話字（m̄-thang、m7-thang1），音節之間用連字號或空格分開。照英文或華語拼音的習慣隨手拼的，請用 taigi_sound_match 查。`,
    );
  }
  const unique = (keys: string[]) => [...new Set(keys)];
  const keys = [
    ...(hasToneInfo(query) ? [['tonal', unique(ways.map(keyTonal))] as const] : []),
    ['toneless', unique(ways.map(keyToneless))] as const,
  ];
  for (const [by, readings] of keys) {
    const official = await store.findByReading(by, readings, limit + 1);
    if (official.length > 0) return found({ official }, by === 'tonal' ? 'exact' : 'toneless', limit);
  }
  for (const [by, readings] of keys) {
    for (const key of readings.slice(0, EXTENDED_CUTS)) {
      const words = await beyond(context, by, key, limit);
      if (words) return words;
    }
  }
  return found({}, 'exact', limit);
}

interface Suggested {
  suggested: Suggestion[];
  /** 好幾個詞連在一起、寫法有依據時才有 */
  phrase?: Attested | null;
  /** 例句多半怎麼寫、列 linked 的依據 */
  evidence?: string;
  /** 列 simpler 的那個華語詞 */
  term?: string;
}

/** 依序列出各種理由的詞條，同一個詞條只列一次，至多 SUGGESTIONS 個 */
async function listed(
  { store }: ToolContext,
  ...groups: readonly (readonly [Suggestion['reason'], readonly number[]])[]
): Promise<Suggestion[]> {
  const reasons = new Map<number, Suggestion['reason']>();
  for (const [reason, ids] of groups) {
    for (const id of ids) if (reasons.size < SUGGESTIONS && !reasons.has(id)) reasons.set(id, reason);
  }
  const entries = await store.getEntries([...reasons.keys()]);
  return entries.map((entry) => ({ entry, reason: reasons.get(entry.id) ?? 'headword' }));
}

/**
 * 當成華語詞查：same 是對應的台語詞；mentioned 是其他釋義裡提到它的詞條。
 * 「金門」只在「蘆黍」的釋義裡出現（金門、澎湖種植很多），不能說蘆黍就是金門的台語。
 * simpler 是查詢本身沒有、去掉「很」「好」「了」之類的字才對到的：「好餓」的「餓」是枵，但「網吧」不是「網」。
 * term 是對到的華語詞；去掉的字不會認錯時（很累），plainer 是 true。wording 是辭典例句多半怎麼寫它
 */
async function byMandarin({ store, lexicon }: ToolContext, query: string) {
  const { hits, phrase: wording } = await store.findByMandarin(query, SUGGESTIONS);
  const isSame = ({ id, term, inDefinition }: MandarinHit) => {
    const owner = lexicon.indexOf(id);
    if (!inDefinition || owner === undefined) return !inDefinition;
    const { han, mandarin, senses } = lexicon.entry(owner);
    // 華語也這樣寫的（水牛），釋義開頭是在說它屬於哪一類（哺乳動物）
    const sameWord = mandarin.some((word) => searchKey(word) === searchKey(stripHanMarks(han)));
    return !sameWord && senses.some(({ definition }) => isDefinedAs(definition, term));
  };
  const term = hits[0]?.term ?? '';
  const ids = hits.filter(isSame).map(({ id }) => id);
  if (term !== mandarinKey(query.trim())) {
    // 什麼都沒對到時，不算「去掉的字不會認錯」（「有點」整個都是程度副詞）
    const plainer = term !== '' && isPlainer(query, term);
    return { same: [], mentioned: [], simpler: ids, term, plainer, wording };
  }
  const mentioned = hits.flatMap(({ id }) => (ids.includes(id) ? [] : id));
  return { same: ids, mentioned, simpler: [], term, plainer: false, wording };
}

/** 好幾個詞連在一起，裡面有對照表或教育部異用字收的寫法（甲意你）：指出是哪幾個字、正字是什麼 */
function spelledWithin({ lexicon }: ToolContext, query: string, minConfidence: Confidence) {
  const { findings } = checkText(lexicon, parseText(query, 'plain'), {
    mode: 'taigi',
    minConfidence,
    customTerms: [],
  });
  // 一個字的把握不夠（「贊成他」的「他」是華語），只留兩個字以上的
  const known = findings.filter(
    ({ found, category, confidence }) =>
      category !== 'sound_guess' &&
      category !== 'mandarin_word' &&
      (confidence !== 'low' || [...found].length > 1),
  );
  const targets = known.flatMap(({ suggestions: [first] }) => first?.parts ?? []);
  if (targets.length === 0) return null;
  const spelled = known.map(({ found, category, confidence, suggestions: [first] }) => {
    const tl = (first?.parts ?? []).map((part) => part.tl).join(' ');
    if (confidence === 'low') return `「${found}」可能是俗寫，意思相符的話正字是「${first?.han}」（${tl}）`;
    const kind = category === 'han_variant' ? '教育部收錄的異用字，推薦用字' : '俗寫，正字';
    return `「${found}」是${kind}是「${first?.han}」（${tl}）`;
  });
  return {
    ids: [...new Set(targets.map(({ owner }) => lexicon.entry(owner).id))],
    isSure: known.some(({ confidence }) => confidence !== 'low'),
    evidence: known.some(({ found }) => found === query)
      ? `${spelled.join('，')}。`
      : `「${query}」不是單一詞目，裡面的${spelled.join('，')}。其他的詞請拆開來另外查。`,
  };
}

/** 台語也可以這樣寫，但例句裡的華語說法多半用別的寫法（做事 → 做代誌） */
const isOther = (query: string, wording: ExamplePhrase | null): wording is ExamplePhrase =>
  wording !== null && searchKey(wording.han) !== searchKey(query);
const otherWording = (query: string, wording: ExamplePhrase | null) =>
  isOther(query, wording) ? exampleWording(query, wording) : '';
const otherParts = (query: string, wording: ExamplePhrase | null) =>
  isOther(query, wording) ? wording.parts : [];

/**
 * 辭典的華語文字裡有這個說法，但沒有詞條對應（看起來、有些）：它是華語，不是借音字。
 * 拆得開的列每一段怎麼說；例句的華語翻譯裡就有的，附上那幾句
 */
async function byPieces({ store, entryUrlTemplate }: ToolContext, query: string) {
  if ([...query].length > MAX_SAYING) return null;
  const { hits, relaxed, placed, sentences } = await store.search({
    query,
    scope: 'mandarin',
    limit: SUGGESTIONS,
    offset: 0,
    includeExtended: false,
    snippets: false,
  });
  const said = sentences.filter((s) => mandarinText(s.mandarin ?? '').includes(mandarinText(query.trim())));
  // 只有一句的，可能是前後兩個詞剛好接起來（耍「賴打」滾）
  const isSaid = said.length > 1;
  const similar = similarSentences(query, isSaid ? said : [], entryUrlTemplate);
  if (placed !== 'before') return isSaid ? { ids: [], isLoose: false, isSaid, evidence: similar } : null;
  const words = relaxed.map((term) => `「${asTyped(query, term)}」`).join('');
  return {
    ids: hits.flatMap(({ id }) => id ?? []),
    // 一個字一個字拆的，可能只是長一點的詞的一部分（博物館的「物館」）
    isLoose: relaxed.every((term) => [...term].length === 1),
    isSaid,
    evidence: `辭典的華語文字裡有「${query}」，但沒有單一詞條可以對應，所以拆成${words}找。是華語的話照意思翻，不要逐字直譯，也不要自己拼一個新詞。${similar}`,
  };
}

/**
 * 查不到漢字時，最可能的幾種情況：好幾個詞連在一起，例句就這樣寫（無代誌），列拆開來的詞；
 * 查的是華語詞（廁所 → 便所）；好幾個詞連在一起，每個詞都有收（毋免客氣）；
 * 是長一點的詞目的一部分、是照聲音借來的字（嘎逼 → 咖啡）。
 */
async function suggestByHan(context: ToolContext, query: string): Promise<Suggested> {
  const { store } = context;
  const mixed = HAS_LATIN.test(query) ? mixedScript(context, query) : null;
  if (mixed) {
    const ids = mixed.owners.map((owner) => context.lexicon.entry(owner).id);
    const written = mixed.owners.map((owner) => stripHanMarks(context.lexicon.entry(owner).han)).join('');
    return {
      suggested: await listed(context, ['spoken', ids]),
      evidence: `全部用漢字寫是「${written}」（羅馬字的部分照讀音找，同音字很多，請依意思確認）。`,
    };
  }
  const [attested, { same, mentioned, simpler, term, plainer, wording }, part] = await Promise.all([
    attest(context, query),
    byMandarin(context, query),
    store.search({
      query,
      scope: 'headword',
      limit: SUGGESTIONS,
      offset: 0,
      includeExtended: false,
      snippets: false,
    }),
  ]);
  const sure = attested?.kind === 'quoted' || attested?.kind === 'plain' || attested?.kind === 'negation';
  const borrowed =
    attested?.kind === 'quoted' ? null : spelledWithin(context, query, sure ? 'medium' : 'low');
  if (borrowed && (borrowed.isSure || same.length === 0)) {
    return { suggested: await listed(context, ['spelled', borrowed.ids]), evidence: borrowed.evidence };
  }
  const unsure = attested?.kind === 'apart' ? attested : null;
  const phrase = unsure ? null : attested;
  if (phrase && (phrase.kind === 'quoted' || same.length + simpler.length === 0)) {
    // 例句這樣寫，同時也是華語詞的（煮飯）：對應的台語詞也列
    const reason = phrase.kind === 'negation' ? 'negation' : 'part';
    // 每個詞都有收，卻是華語的說法（都是 → 攏是）：例句的華語翻譯裡有，台語那一句不這樣寫
    const split = phrase.kind === 'plain' && !wording ? await byPieces(context, query) : null;
    const groups = [
      [reason, phrase.parts],
      ['written', otherParts(query, wording)],
      ['mandarin', same],
      ['simpler', plainer ? simpler : []],
      // 每個詞都有收，但查的也可能是華語詞（一點 → 淡薄）
      ['mentioned', phrase.kind === 'plain' ? mentioned : []],
      ['pieces', split?.ids ?? []],
    ] as const;
    return {
      suggested: await listed(context, ...groups),
      phrase,
      term,
      evidence: otherWording(query, wording) + (split?.evidence ?? ''),
    };
  }
  // 已經知道是什麼詞，就不必再猜聲音
  const found = same.length > 0 || plainer;
  const [link, pieced] = await Promise.all([
    found ? null : linkedEntries(context, query),
    found || wording ? null : byPieces(context, query),
  ]);
  const isLinked = (link?.ids ?? []).length > 0;
  // 只有其他辭典才有的華語詞：那些說法和拆開來的教育部詞條都列。教育部的例句多半就這樣寫的，例句是更好的依據
  const words = (wording ? [] : (link?.words ?? [])).map(
    (entry): Suggestion => ({ entry, reason: 'elsewhere' }),
  );
  const listable = found || isLinked || wording !== null;
  const known = listable || mentioned.length > 0;
  const split = listable ? null : pieced;
  const sounds =
    known || words.length > 0 || split?.isSaid
      ? []
      : soundsLike(context, query, isLikely).map(({ id }) => id);
  const longer = part.hits.flatMap((h) => h.id ?? []);
  const pieces = (split?.ids ?? []).slice(0, sounds.length > 0 ? MAX_PIECES : undefined);
  // 正確的短語和借音字分不出來時，拆開來的詞和聲音像的詞都列
  const apart = known || split || simpler.length > 0 ? null : unsure;
  const entries = await listed(
    context,
    // 例句多半這樣寫的（吃飯 → 食飯），列裡面的每一個詞
    ['written', wording?.parts ?? []],
    ['mandarin', same],
    ['linked', link?.ids ?? []],
    ['simpler', isLinked ? [] : simpler],
    ['headword', split?.isLoose ? longer : []],
    ['pieces', pieces],
    ['spelled', borrowed?.ids ?? []],
    ['mentioned', mentioned],
    ['part', (apart?.parts ?? []).slice(0, MAX_PIECES)],
    ['headword', longer],
    ['sound', sounds],
  );
  return {
    suggested: [...words, ...entries],
    // 有現成的說法時，不必再說明拆開來像不像借音字
    phrase: words.length > 0 ? null : apart,
    term,
    evidence:
      exampleWording(query, wording) +
      (link?.evidence ?? '') +
      (split?.evidence ?? '') +
      (borrowed?.evidence ?? ''),
  };
}

/** 查不到拼音時：好幾個詞連在一起，每一段都有聲音相同的詞；不然列整串發音接近的 */
async function suggestBySound(context: ToolContext, query: string): Promise<Suggested> {
  // 連著寫的（guábehkhì）先隔開：沒有隔開的拼音，比對時只當作隨手拼的，聲調會不見
  const [way = []] = parseRunTogether(query, { acceptPoj: true });
  const typed = way.map(hasToneInfo(query) ? numbered : toneless).join(' ') || query;
  const parts = soundParts(context, typed).map(({ id }) => id);
  const sounds = parts.length > 0 ? [] : soundsLike(context, typed).map(({ id }) => id);
  return { suggested: await listed(context, ['spoken', parts], ['sound', sounds]) };
}

/** 擴充詞庫的詞在教育部辭典裡可能的寫法 */
function officialSpellings({ lexicon }: ToolContext, words: readonly ExtEntry[]): number[] {
  const owners = words.slice(0, SUGGESTIONS).flatMap((word) => officialMatches(lexicon, word));
  return [...new Set(owners)].slice(0, SUGGESTIONS).map((owner) => lexicon.entry(owner).id);
}

/** 結果出自擴充詞庫時，教育部辭典裡該看哪些詞條 */
async function suggestOfficial(
  context: ToolContext,
  query: string,
  words: readonly ExtEntry[],
): Promise<Suggested> {
  const han = hasHan(query);
  const [attested, { same, mentioned, wording }] = await Promise.all([
    han ? attest(context, query) : null,
    han ? byMandarin(context, query) : { same: [], mentioned: [], wording: null },
  ]);
  const phrase = attested?.kind === 'apart' ? null : attested;
  // 教育部自己就這樣寫，不必再找別的寫法。擴充詞庫當成一個詞收（日本），不列拆開來的
  if (phrase?.kind === 'quoted') {
    return {
      suggested: await listed(
        context,
        ['written', otherParts(query, wording)],
        ['mandarin', same],
        ['mentioned', same.length > 0 ? mentioned : []],
      ),
      phrase,
      evidence: otherWording(query, wording),
    };
  }
  return {
    evidence: exampleWording(query, wording),
    suggested: await listed(
      context,
      ['negation', phrase?.kind === 'negation' ? phrase.parts : []],
      ['meaning', officialSpellings(context, words)],
      ['written', wording?.parts ?? []],
      ['mandarin', same],
      ['mentioned', mentioned],
    ),
    phrase: same.length === 0 ? phrase : null,
  };
}

/** 沒有釋義的詞目：辭典把它列為哪些詞的近義詞、反義詞，意思從那裡看 */
function explainKin({ han, listedUnder = [] }: Entry): string {
  const words = (kind: 'synonym' | 'antonym', label: string) => {
    const names = [...new Set(listedUnder.filter((l) => l.kind === kind).map((l) => stripHanMarks(l.han)))];
    return names.length > 0 ? [`${names.map((name) => `「${name}」`).join('')}的${label}`] : [];
  };
  const roles = [...words('synonym', '近義詞'), ...words('antonym', '反義詞')];
  return roles.length > 0 ? `「${stripHanMarks(han)}」沒有釋義，辭典把它列為${roles.join('、')}。` : '';
}

type Answer = ToolResult<z.infer<typeof output>>;

/** 查到的讀音裡，和附上的拼音相同的 */
const readingsAlike = ({ structured }: Answer, { syllables, written }: Plain): string[] => [
  ...new Set(
    structured.results
      .flatMap(({ readings }) => readings.map(({ tl }) => tl))
      .filter((tl) => syllables && sameReading(syllables, tl, hasToneInfo(written))),
  ),
];

/** 送來的是「毋通（m̄-thang）」「毋通怎麼唸」，只查「毋通」。附了拼音的，說和辭典的一不一樣 */
function withNote(answer: Answer, plain: Plain): Answer {
  const { structured, text } = answer;
  const { han, syllables, written } = plain;
  const same = readingsAlike(answer, plain);
  const compared =
    !syllables || structured.results.length === 0 || structured.results.some((r) => r.matched_variant)
      ? ''
      : same.length > 0
        ? `附的拼音 ${written} 和這裡的讀音 ${same.join('、')} 相同。`
        : `附的拼音 ${written} 不在這裡列的讀音裡：可能寫錯，也可能是別的腔。`;
  const note = `只查了裡面的「${han}」。${compared}`;
  const meta = { ...structured.meta, notice: note + structured.meta.notice };
  return { structured: { ...structured, meta }, text: `${note}\n\n${text}` };
}

const SUGGESTION_TITLE: Record<Suggestion['reason'], string> = {
  elsewhere: '其他台語辭典對這個詞的說法（直接用就好，寫明出自哪本辭典，不必另外拼一個詞）：',
  part: '拆開來的詞：',
  negation: '辭典收的是這幾個：',
  spoken: '可能是好幾個詞連在一起。依序拆開，讀音相同的詞（同音的不只一個，請依意思確認）：',
  mandarin: '如果查的是華語詞，對應的台語詞是：',
  spelled: '正字是：',
  written: '例句那樣寫，拆開來是這幾個詞：',
  pieces: '拆開來，每一段的台語是：',
  simpler: '',
  mentioned: '釋義裡提到這個詞的（不一定是同一個意思，請看釋義）：',
  linked: '其他台語辭典對到的教育部詞條（意思相符的話，用這裡的寫法）：',
  headword: '詞目裡包含這幾個字的：',
  sound: '發音接近的：',
  kin: '意思請看這幾個詞條：',
  variant: '辭典也把這個寫法列為下面這幾個詞的異用字。要寫的是這裡的意思的話，推薦用字是：',
  meaning: '教育部辭典裡讀音相同，或音近義同的詞條。確認是同一個詞的話，用字照這裡的：',
};

const BORROWED_FOUND =
  '查不到這個寫法，可能是照聲音寫的借音字：請看發音接近的那幾個詞的釋義，挑意思與句子相符的；都不合就用 taigi_sound_match 查，並在 hint 填意思；如果是好幾個詞連在一起，請拆開來一個一個查。';
/** 接在「拆開來每個詞都有收」後面：借音字也可能剛好拆得開 */
const PLAIN_FOUND = '意思對不上的話，可能是照聲音寫的借音字，請用 taigi_sound_match 查，並在 hint 填意思。';
const UNSURE_FOUND =
  '是借音字的話，請看發音接近的那幾個詞的釋義，挑意思與句子相符的；都不合就用 taigi_sound_match 查，並在 hint 填意思。';
/** 分不出是不是借音字，又沒有發音接近的詞 */
const UNSURE_ALONE =
  '如果是照聲音寫的借音字（如「母湯」），請用 taigi_sound_match 查，並在 hint 填意思。不要自己造一個寫法。';
const READING_FOUND =
  '查不到這個拼音：請看發音接近的那幾個詞的釋義，挑意思相符的；都不合就用 taigi_sound_match 查，並在 hint 填意思。';
const NOTHING_FOUND =
  '查不到這個寫法。如果是照聲音寫的借音字（如「母湯」），請用 taigi_sound_match 查，並在 hint 填意思；如果是華語詞，請用 taigi_search，scope 設為 mandarin；如果是好幾個詞連在一起，請拆開來一個一個查。不要自己造一個寫法。';

export const lookupTool: ToolDefinition<z.infer<typeof input>, z.infer<typeof output>> = {
  name: 'taigi_lookup',
  title: '查台語詞條',
  description:
    '用漢字、拼音或詞目編號查教育部《臺灣台語常用詞辭典》的完整詞條：讀音（標明文讀、白讀）、詞性、釋義、例句、異用字、近反義詞、對應華語。' +
    '知道確切寫法或讀音時用這個；只知道大概的音請用 taigi_sound_match，只知道華語意思請用 taigi_search。拼音可用臺羅、白話字或數字調，不標調也能查。' +
    '教育部辭典沒有收的詞，接著查教育部學科術語的對譯與其他台語辭典，並標明出自哪裡；其他辭典有收的詞一樣可以用，用字照教育部的正字。引用釋義與例句時請照錄原文，並附上回傳的出處連結。',
  input,
  output,
  async run({ query, detail, limit }, context) {
    const number = ENTRY_ID.exec(query)?.[1];
    const byNumber = number !== undefined;
    const han = hasHan(query);
    const plain = han ? plainWord(query) : null;
    const only = ({ han }: Plain) => lookupTool.run({ query: han, detail, limit }, context);
    // 附了拼音的（毋通 m̄-thang）先看；讀音對不上、又可能是漢羅的（代 tsì），照漢羅查
    if (plain?.syllables) {
      const answer = await only(plain);
      if (plain.sure || readingsAlike(answer, plain).length > 0) return withNote(answer, plain);
    }
    const {
      official,
      extended,
      match,
      more,
      variant,
      alsoFor = [],
    } = byNumber
      ? await byId(context, number)
      : han
        ? ((await byMixedScript(context, query, limit)) ?? (await byHan(context, query, limit)))
        : await byReading(context, query, limit);
    if (plain && !plain.syllables && official.length + extended.length === 0)
      return withNote(await only(plain), plain);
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
    // 學科術語是教育部自己的寫法，不必再建議改用辭典裡同音的詞
    const terms = extended.length > 0 && extended.every((e) => present.isMoe(e.sourceId));
    let advised: Suggested = { suggested: [] };
    if (terms) {
      const same = han ? (await byMandarin(context, query)).same : [];
      advised = { suggested: await listed(context, ['mandarin', same]) };
    } else if (extended.length > 0) {
      advised = await suggestOfficial(context, query, extended);
    } else if (official.length === 0 && !byNumber) {
      advised = await (han ? suggestByHan(context, query) : suggestBySound(context, query));
    }
    const unexplained = official.filter((e) => e.senses.length === 0);
    const kin = [...new Set(unexplained.map(explainKin))].join('');
    if (kin) {
      const ids = unexplained.flatMap(({ listedUnder = [] }) => listedUnder.map(({ id }) => id));
      advised = { suggested: await listed(context, ['variant', alsoFor], ['kin', ids]) };
    } else if (alsoFor.length > 0) {
      advised = { suggested: await listed(context, ['variant', alsoFor]) };
    }
    const { suggested, phrase, evidence = '', term = '' } = advised;
    const suggestions = suggested.map(({ entry }) =>
      entry.id === null ? present.extended(entry) : present.brief(entry),
    );
    const groups = Object.entries(SUGGESTION_TITLE).flatMap(([reason, title]) => {
      const list = suggestions.filter((_, i) => suggested[i]?.reason === reason);
      const shown =
        title ||
        `辭典的對應華語沒有「${query}」。「${asTyped(query, term)}」的台語是下面這幾個，意思相符才用：`;
      return list.length > 0 ? [{ reason, title: shown, list }] : [];
    });
    // 諺語的詞目自己就有句號
    const why = groups.map(({ reason, title, list }) => {
      // 「合」是「佮」kah 也是「佮」kap 的異用字：同形的要靠讀音分
      const named = (e: (typeof list)[number]) =>
        reason === 'variant' ? `${e.han}（${e.readings.map(({ tl }) => tl).join('／')}）` : e.han;
      return `${title}${list.map(named).join('、')}。`.replace(/(?<=[。！？])。$/u, '');
    });
    // 下一步該怎麼做。有些 AI 工具只看結構化資料，所以每一句都同時放進 meta.notice
    const bySound = suggested.some(({ reason }) => reason === 'sound');
    const isElsewhere = suggested.some(({ reason }) => reason === 'elsewhere');
    const advice = [
      ...(match === 'toneless' && results.length > 0
        ? [`這些是依不計聲調的拼音「${query}」找到的，請依釋義確認是哪一個詞。`]
        : []),
      ...(more
        ? [`還有其他相符的詞條，沒有全部列出。可以把 limit 調大（最多 ${MAX_LIMIT}），或查得更精確。`]
        : []),
      ...(bySound ? [han ? (phrase?.kind === 'apart' ? UNSURE_FOUND : BORROWED_FOUND) : READING_FOUND] : []),
      ...(phrase?.kind === 'plain' ? [PLAIN_FOUND] : []),
      ...(phrase?.kind === 'apart' && !bySound ? [UNSURE_ALONE] : []),
      ...(results.length === 0 && han && !bySound && !phrase && !evidence && !isElsewhere
        ? [NOTHING_FOUND]
        : []),
    ];
    const reasons = why.length > 0 ? `suggestions 的理由：${why.join('')}` : '';
    const spelled = phrase ? phrase.evidence + (extended.length > 0 ? '' : phrase.split) : '';
    // 辭典沒有收的詞怎麼唸：先看教育部別的地方、地名，沒有的才提供人名、專有名詞的唸法
    const taught = terms ? '' : officialSpoken(extended, context.entryUrlTemplate);
    const whole = taught || (phrase ? unlistedSpoken(context, query) : '');
    const spoken = whole || (phrase?.kind === 'apart' ? properSpoken(context, query) : '');
    const elsewhere =
      extended.length > 0 && !terms
        ? elsewhereNote(
            query,
            extended,
            extended.map((e) => present.source(e.sourceId).name),
          )
        : '';
    const meta = present.meta(
      more,
      elsewhere + kin + spelled + evidence + spoken + reasons + advice.join(''),
    );

    const sections: string[] = [];
    if (results.length === 0) {
      sections.push((spelled || `辭典裡查不到「${query}」。`) + evidence + spoken);
    } else {
      if (match === 'han_variant') {
        const words = [...new Set(results.map((e) => e.han))].join('、');
        sections.push(`「${query}」是另一種寫法，教育部推薦用字是「${words}」。`);
      }
      if (match === 'colloquial_spelling' && !variant) {
        const words = [...new Set(results.map((e) => e.han))].join('」「');
        sections.push(`「${query}」的正字是「${words}」。`);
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
        sections.push(elsewhere);
        if (spelled || evidence || spoken) sections.push(spelled + evidence + spoken);
      }
      sections.push(...results.map((e) => (detail === 'full' ? formatEntry(e) : formatBrief(e))));
      if (kin) sections.push(kin);
    }
    for (const { title, list } of groups) sections.push(title, ...list.map((e) => formatBrief(e)));
    sections.push(...advice);
    sections.push(formatFooter(meta, [...results, ...suggestions]));
    return { structured: { results, suggestions, meta }, text: sections.join('\n\n') };
  },
};
