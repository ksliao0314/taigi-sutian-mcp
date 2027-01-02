/** 資料型別與資料存取介面。文字欄位一律是來源原文；怎麼顯示由 mcp/ 決定。 */

import type { ExtEntry } from '../core/extended.ts';
import type { Reading } from '../core/reading.ts';

export type { Reading, ReadingKind, Register } from '../core/reading.ts';

export interface RelatedEntry {
  id: number;
  /** 漢字欄原文 */
  han: string;
  /** 第一個主音讀；沒有讀音時為空字串 */
  tl: string;
}

/** 哪個詞條把它列為近義詞或反義詞 */
export interface ListedUnder {
  kind: 'synonym' | 'antonym';
  id: number;
  /** 漢字欄原文 */
  han: string;
}

export interface Example {
  han: string;
  tl: string;
  mandarin: string | null;
}

export interface Sense {
  id: number;
  pos: string | null;
  definition: string;
  examples: Example[];
  synonyms: RelatedEntry[];
  antonyms: RelatedEntry[];
}

/** 一個詞條的完整內容。建置時組好，每個詞條存成一列。 */
export interface EntryDoc {
  id: number;
  /** 漢字欄原文，含【替】註記 */
  han: string;
  isSubstitute: boolean;
  type: string;
  /** 分類欄原文，多個分類以逗號並列 */
  categories: string;
  readings: Reading[];
  senses: Sense[];
  hanVariants: string[];
  /** 詞目層級的近義、反義；義項層級的放在各義項裡 */
  synonyms: RelatedEntry[];
  antonyms: RelatedEntry[];
  /** 沒有釋義的詞條才有：它是哪些詞條的近義詞、反義詞。「好食」只列在「歹食」的反義裡 */
  listedUnder?: ListedUnder[];
  sourceId: string;
}

export interface Entry extends EntryDoc {
  /** 對應華語（獨立來源） */
  mandarin: string[];
}

export interface Source {
  id: string;
  name: string;
  license: string;
  licenseUrl: string;
  upstream: string;
  version: string;
  isMoe: boolean;
}

export type SearchScope = 'mandarin' | 'headword' | 'definition' | 'example' | 'all';
export type MatchedIn = 'mandarin' | 'headword' | 'definition' | 'example';

export interface SearchQuery {
  query: string;
  scope: SearchScope;
  limit: number;
  offset: number;
  /** 是否包含教育部以外的擴充詞庫；排在全部教育部詞條之後。教育部學科術語的對譯一律會查 */
  includeExtended: boolean;
  /** 只要知道是哪些詞條時設成 false，不讀命中處的文字，少一次往返 */
  snippets?: boolean;
}

/** 學科術語或擴充詞庫的一筆；漢字與讀音都和某個教育部詞條相同時，moeEntryId 是那個詞條 */
export interface ExtendedHit extends ExtEntry {
  moeEntryId: number | null;
}

/** han 漢字、tonal 帶調讀音、toneless 去調讀音、mandarin 對應華語 */
export type ExtendedKey = 'han' | 'tonal' | 'toneless' | 'mandarin';

export interface SearchHit {
  /** 教育部詞條的編號；擴充詞庫的詞是 null，內容在 extended */
  id: number | null;
  extended: ExtEntry | null;
  /** 命中的文字出自教育部以外的來源時，是那個來源的代號 */
  snippetSource: string | null;
  matchedIn: MatchedIn;
  /** 命中處前後的原文 */
  snippet: string;
}

/** 官方「詞彙比較」調查到的一種說法 */
export interface SurveyedWord {
  /** 調查的華語詞，原文 */
  term: string;
  han: string;
  /** 最多腔調用的讀音 */
  tl: string;
  /** 十個腔調裡有幾個這樣說 */
  dialects: number;
  isHeadword: boolean;
}

/** 辭典例句多半怎麼寫這個華語說法 */
export interface ExamplePhrase {
  /** 從例句擷取的片段，原文 */
  han: string;
  /** sentences 句裡有幾句這樣寫 */
  times: number;
  sentences: number;
  /** 依序是哪幾個詞條 */
  parts: number[];
}

export interface SearchResult {
  hits: SearchHit[];
  /** 沒有單一詞條可以對應的華語說法（「放在」），辭典例句多半怎麼寫；與翻到第幾頁無關 */
  phrase: ExamplePhrase | null;
  /** 沒有單一詞條可以對應時，華語翻譯和查詢最像的幾句例句；只在第一頁找 */
  sentences: ExampleHit[];
  /** 官方「詞彙比較」調查過這個華語詞時，十個腔調的每一種說法，越多腔調用的越前面；與翻到第幾頁無關 */
  surveyed: SurveyedWord[];
  /** 命中總數；讀取量達到上限、沒有全部核對時為 null */
  total: number | null;
  /** total 之中，有幾筆是擴充詞庫（教育部以外）的詞 */
  extendedTotal: number;
  /** 排在最後的擴充詞庫的詞從第幾筆開始（從 0 起算），翻頁用 */
  extendedFrom: number;
  /** 教育部沒有這個華語詞時，其他辭典的詞有幾筆提前列 */
  extendedEarly: number;
  /** 提前列的裡面，對應的就是查詢整串的有幾筆；其餘是拆開來找的（踩煞車 → 煞車） */
  extendedWhole: number;
  /** 擴充詞庫裡寫法和查詢相同的詞；與翻到第幾頁無關，用來說明它怎麼唸 */
  sameSpelling: ExtEntry[];
  /** 查詢本身找不到、改用別的華語詞才找到時，是那些詞；否則是空的 */
  relaxed: string[];
  /** 用 relaxed 找的排在哪裡：查詢本身也在釋義之類的地方找得到時，排在那些的前面或後面；都找不到就只有它們 */
  placed: 'only' | 'before' | 'after';
  /** 教育部詞條只是釋義、例句裡提到查詢的華語詞（「有些」），沒有一個是它的台語說法 */
  onlyMentioned: boolean;
}

/** 一句例句，和它所在的詞條 */
export interface ExampleHit extends Example {
  entryId: number;
  /** 詞條的漢字欄原文 */
  headword: string;
}

/** 用華語詞找到的詞條 */
export interface MandarinHit {
  id: number;
  /** 實際命中的華語詞，可能是去掉「很」「了」以後的說法 */
  term: string;
  /** 只在釋義裡有這個詞，不一定是同一個意思 */
  inDefinition: boolean;
}

export interface MandarinMatch {
  hits: MandarinHit[];
  /** 辭典例句多半怎麼寫查詢本身；沒有把握時是 null */
  phrase: ExamplePhrase | null;
}

export interface Meta {
  dataVersion: string;
  sources: ReadonlyMap<string, Source>;
}

/** 每個方法都標明讀取列數的上限，由 tests/integration/store.test.ts 檢查。 */
export interface DictStore {
  /** 依傳入的編號順序回傳；不存在的編號略過。讀取列數：編號數 × 5 ＋ 對應華語筆數。 */
  getEntries(ids: readonly number[]): Promise<Entry[]>;
  /**
   * 詞目的查詢鍵完全相同的詞條（same），和把這個寫法列為異用字的詞條（variants），依固定排序。各至多 limit 個，一次往返。
   * 讀取列數：詞條數 × 4 ＋ 對應華語筆數 ＋ 幾列收尾。
   */
  findByHan(key: string, limit: number): Promise<{ same: Entry[]; variants: Entry[] }>;
  /** 任一讀音的鍵完全相同的詞條，至多 limit 個，一次往返。讀取列數：同上，詞條數改為讀音數。 */
  findByReading(by: 'tonal' | 'toneless', keys: readonly string[], limit: number): Promise<Entry[]>;
  /** 學科術語與擴充詞庫裡查詢鍵完全相同的詞，學科術語在前。讀取列數：至多 61。 */
  findExtended(by: ExtendedKey, key: string): Promise<ExtendedHit[]>;
  /** 華語詞（對應華語或釋義裡的短語）完全相同的詞條；沒有時改用去掉「很」「了」的說法。讀取列數：至多 limit × 7，加 1。 */
  findByMandarin(term: string, limit: number): Promise<MandarinMatch>;
  /**
   * 原文裡有這串字的例句，至多 limit 句，一次往返。text 是連續的漢字，至少兩個字；
   * 「台」「臺」視為不同的字。讀取列數：至多 3,000。
   */
  findExamples(text: string, limit: number): Promise<ExampleHit[]>;
  /** 讀取列數：至多 3,000。 */
  search(query: SearchQuery): Promise<SearchResult>;
  /** 資料版本與來源。第一次查別的資料時就會一起讀進來，所以排在查詢之後呼叫，不會多一次往返。 */
  meta(): Promise<Meta>;
}
