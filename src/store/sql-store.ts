/** DictStore 的 SQL 實作。SQLite 檔與 D1 共用，差別只在 SqlRunner。 */
import {
  type ExtEntry,
  extendedReadings,
  type OfficialReading,
  type Spelling,
  spelled,
} from '../core/extended.ts';
import { isPlainer, pieces, simpler, split } from '../core/mandarin.ts';
import { gramWeights, pickSimilar } from '../core/similar.ts';
import {
  bigrams,
  excerpt,
  mandarinKey,
  mandarinText,
  searchKey,
  searchText,
  stripHanMarks,
} from '../core/text.ts';
import type {
  DictStore,
  Entry,
  EntryDoc,
  ExampleHit,
  ExamplePhrase,
  ExtendedHit,
  ExtendedKey,
  MandarinMatch,
  MatchedIn,
  Meta,
  SearchHit,
  SearchQuery,
  SearchResult,
  SearchScope,
  Source,
  SurveyedWord,
} from './types.ts';

export type SqlValue = string | number | null;
export type SqlRow = Record<string, SqlValue>;
export interface Statement {
  sql: string;
  params: readonly SqlValue[];
}
export interface SqlRunner {
  /** 一次往返執行多個查詢，依序回傳各自的結果列 */
  batch(statements: readonly Statement[]): Promise<SqlRow[][]>;
}

/** 搜尋的欄位代號。survey 是「詞彙比較」的華語詞，只比對完全相同的；其餘與 gram.field 相同 */
type Field = 'han' | 'gloss' | 'survey' | 'def' | 'ex' | 'exm';

interface Posting {
  id: number;
  ord: number;
}

/** 一組倒排表最多取幾列。目前最長的是單字「仔」1,560 筆、二字組「附錄」1,175 筆。 */
const POSTING_ROWS = 1_600;
/** 較長的查詢，每個欄位最多核對幾個詞條的原文 */
const VERIFY_ENTRIES = 150;
/** 擴充詞庫一次最多讀幾列。目前最多的是去調讀音 ki，41 列 */
export const EXTENDED_ROWS = 60;

const EXTENDED_MATCH: Record<ExtendedKey, string> = {
  /** 原書的寫法與正字都找得到 */
  han: '(han_key = ?1 OR proper_key = ?1)',
  tonal: 'key_tonal = ?1',
  toneless: 'key_toneless = ?1',
  mandarin: 'mandarin_key = ?1',
};

const FIELDS_OF_SCOPE: Record<SearchScope, readonly Field[]> = {
  mandarin: ['gloss', 'def', 'exm'],
  headword: ['han'],
  definition: ['def'],
  example: ['ex'],
  all: ['gloss', 'han', 'def', 'ex', 'exm'],
};

const MATCHED_IN: Record<Field, MatchedIn> = {
  gloss: 'mandarin',
  survey: 'mandarin',
  han: 'headword',
  def: 'definition',
  ex: 'example',
  exm: 'mandarin',
};

/**
 * 完全相同的層級，數字越小越前面（docs/05-tools.md 第 2 節）。common 與 local 是「詞彙比較」裡半數以上、
 * 不到半數腔調的說法；term 是教育部學科術語的對譯剛好是辭典詞條的，辭典沒收的對譯緊接在這一層後面；
 * shared 是擴充詞庫的華語指到的教育部詞條；char 是「單字不成詞者」，不能單獨用，所以排在包含查詢字串的詞後面
 */
const EXACT_TIER = {
  phrase: 0,
  gloss: 1,
  common: 1,
  usage: 1,
  han: 2,
  term: 2.5,
  def: 3,
  local: 4,
  shared: 5,
  char: 8,
} as const;
/** 查詢本身沒有完全相同的，去掉「很」「了」之後才有 */
const SIMPLER_TIER = 6;
/** 包含查詢字串的層級 */
const CONTAINS_TIER: Record<Field, number> = { han: 7, gloss: 7, survey: 7, def: 9, ex: 10, exm: 10 };
/** 一個華語詞最多取幾個詞條。目前最多的是「死」，不到這個數 */
const TERM_ROWS = 200;
/** 拆開來找時，每一段最多列幾個詞條 */
const PIECE_ROWS = 5;
/** 拆開來找的結果 */
interface Pieces {
  terms: string[];
  rows: TermRow[];
  /** 教育部的詞拆不開的地方，其他辭典與學科術語的詞；leads 是該先列的幾個 */
  words: SearchHit[];
  leads: SearchHit[];
  /** 其他辭典的那個詞，漢字與讀音和教育部詞條相同的 */
  shared: { ord: number; hit: SearchHit }[];
}

/** 教育部沒有這個華語詞時，列幾筆拆開來找的，就穿插幾筆擴充詞庫整個詞相同的 */
const EARLY_EXTENDED = 2;

/** 學科術語與擴充詞庫只比對完全相同的華語與漢字；沒有例句，釋義也不拿來找 */
const EXTENDED_OF_SCOPE: Record<SearchScope, ExtendedKey[]> = {
  mandarin: ['mandarin'],
  headword: ['han'],
  definition: [],
  example: [],
  all: ['mandarin', 'han'],
};

const TEXT_SQL: Record<Field, string> = {
  han: `SELECT e.id AS id, e.han AS text FROM json_each(?1) j CROSS JOIN entry e ON e.id = j.value
        UNION ALL
        SELECT v.entry_id, v.han FROM json_each(?1) j CROSS JOIN han_variant v ON v.entry_id = j.value`,
  gloss: `SELECT m.entry_id AS id, m.term AS text, m.seq AS seq FROM json_each(?1) j
          CROSS JOIN mandarin_gloss m ON m.entry_id = j.value`,
  survey: `SELECT d.entry_id AS id, d.term AS text FROM json_each(?1) j
           CROSS JOIN dialect_term d ON d.entry_id = j.value`,
  def: `SELECT s.entry_id AS id, s.definition AS text FROM json_each(?1) j
        CROSS JOIN sense s ON s.entry_id = j.value`,
  ex: `SELECT x.entry_id AS id, x.han AS text FROM json_each(?1) j
       CROSS JOIN example x ON x.entry_id = j.value`,
  exm: `SELECT x.entry_id AS id, x.mandarin AS text FROM json_each(?1) j
        CROSS JOIN example x ON x.entry_id = j.value WHERE x.mandarin IS NOT NULL`,
};

/** 挑出詞條的查詢，要有 id 與 ord（排在第幾）兩欄；接著在同一次往返裡讀這些詞條的內容 */
interface Picking {
  sql: string;
  params: readonly SqlValue[];
}
const pickIds = (ids: readonly number[]): Picking => ({
  sql: 'SELECT j.value AS id, j.key AS ord FROM json_each(?1) j',
  params: [JSON.stringify(ids)],
});
const PICK_HAN = 'SELECT id, ord FROM entry WHERE han_key = ?1 ORDER BY ord LIMIT ?2';
/** 詞目自己也這樣寫的不算 */
const PICK_HAN_VARIANT = `SELECT entry_id AS id, ord FROM han_variant
  WHERE han_key = ?1 AND entry_id NOT IN (SELECT id FROM entry WHERE han_key = ?1)
  GROUP BY ord ORDER BY ord LIMIT ?2`;
/** 同一個詞條可能有兩個讀音去調後相同，用 GROUP BY 併成一筆 */
/** 好幾個讀音時照給的順序（連著寫的拼音，最可能的切法在前），同一個讀音照辭典的順序 */
const pickReading = (column: string) =>
  `SELECT r.entry_id AS id, min(j.key * 1000000 + r.ord) AS ord FROM json_each(?1) j
   CROSS JOIN reading r ON r.${column} = j.value GROUP BY r.entry_id ORDER BY 2 LIMIT ?2`;
const PICK_READING = {
  tonal: pickReading('key_tonal'),
  toneless: pickReading('key_toneless'),
};
/** 一個挑出詞條的查詢 → 讀內容的兩個查詢 */
const contentStatements = ({ sql, params }: Picking): Statement[] => [
  {
    sql: `SELECT p.ord AS ord, d.data AS data FROM (${sql}) p CROSS JOIN entry_doc d ON d.entry_id = p.id`,
    params,
  },
  {
    sql: `SELECT m.entry_id AS id, m.term AS text, m.seq AS seq FROM (${sql}) p
          CROSS JOIN mandarin_gloss m ON m.entry_id = p.id`,
    params,
  },
];
/**
 * 原文裡有某串字的例句。先挑這串字裡最少見的二字組（不在 gram_common 裡的就是少見的），
 * 再到有它的詞條裡逐句核對原文；找到夠了就停。
 */
const PICK_EXAMPLES = `
  SELECT x.entry_id AS id, x.han AS han, x.tl AS tl, x.mandarin AS mandarin,
         (SELECT e.han FROM entry e WHERE e.id = x.entry_id) AS headword
  FROM gram p CROSS JOIN example x ON x.entry_id = p.entry_id AND instr(x.han, ?2) > 0
  WHERE p.field = 'ex' AND p.gram = (
    SELECT j.value FROM json_each(?1) j
    ORDER BY (SELECT c.entries FROM gram_common c WHERE c.field = 'ex' AND c.gram = j.value) LIMIT 1)
  LIMIT ?3`;
/** 整句話沒有詞條可以對應時，列幾句最像的例句；超過 12 個字的多列兩句 */
const sentenceCount = (query: string) => ([...query].length > 12 ? 5 : 3);
/** 找最像的例句時，最多讀幾列倒排表、核對幾個詞條的例句 */
const SENTENCE_POSTINGS = 1_500;
const SENTENCE_ENTRIES = 60;
/** 華語翻譯裡有這些字組的例句：先挑字組分數加起來最高的詞條，再讀它們的例句 */
const PICK_SENTENCES = `
  SELECT x.entry_id AS id, x.han AS han, x.tl AS tl, x.mandarin AS mandarin,
         (SELECT e.han FROM entry e WHERE e.id = x.entry_id) AS headword
  FROM (SELECT g.entry_id AS id FROM json_each(?1) j
        CROSS JOIN gram g ON g.field = 'exm' AND g.gram = j.value ->> 0
        GROUP BY g.entry_id ORDER BY sum(j.value ->> 1) DESC, g.ord LIMIT ?2) p
  CROSS JOIN example x ON x.entry_id = p.id
  WHERE x.mandarin IS NOT NULL`;
const SOURCES: Statement = { sql: 'SELECT * FROM source', params: [] };

/** 找例句的查詢。太常見的字組只拿來算有多像，不拿來找 */
function sentenceStatement(
  weights: ReadonlyMap<string, number>,
  common: ReadonlyMap<string, number>,
): Statement {
  let rows = 0;
  const grams = [...weights]
    .sort(([, a], [, b]) => b - a)
    .filter(([gram], i) => {
      rows += common.get(`exm ${gram}`) ?? 0;
      return i === 0 || rows <= SENTENCE_POSTINGS;
    });
  return { sql: PICK_SENTENCES, params: [JSON.stringify(grams), SENTENCE_ENTRIES] };
}

const normalize = (field: Field, text: string) =>
  field === 'han' ? searchKey(text) : field === 'ex' ? searchText(text) : mandarinText(text);
const isPosting = (row: SqlRow): Posting => ({ id: Number(row.id), ord: Number(row.ord) });

/** 華語詞完全相同的詞條 */
const termStatement = (terms: readonly string[], rows: number): Statement => ({
  sql: `SELECT m.term_key AS term, m.seq AS ord, m.entry_id AS id, m.kind AS kind, x.mandarin AS said
        FROM json_each(?1) j CROSS JOIN mandarin_term m ON m.term_key = j.value AND m.seq <= ?2
        LEFT JOIN example x ON x.id = m.example_id`,
  params: [JSON.stringify(terms), rows],
});

/** 「詞彙比較」裡，華語詞完全相同的每一種說法 */
const surveyStatement = (terms: readonly string[]): Statement => ({
  sql: `SELECT w.term_key AS key, w.seq AS seq, w.term AS term, w.han AS han, w.tl AS tl, w.dialects AS dialects,
               w.is_headword AS is_headword
        FROM json_each(?1) j CROSS JOIN dialect_word w ON w.term_key = j.value`,
  params: [JSON.stringify(terms)],
});

/** 沒有單一詞條可以對應的華語說法，例句多半怎麼寫；只看查詢本身，不看換過的說法 */
const phraseStatement = ([term = '']: readonly string[]): Statement => ({
  sql: `SELECT p.han AS han, p.times AS times, p.sentences AS sentences, p.parts AS parts, x.mandarin AS said
        FROM example_phrase p LEFT JOIN example x ON x.id = p.example_id WHERE p.term_key = ?`,
  params: [term],
});

const toPhrase = (row: SqlRow | undefined): ExamplePhrase | null =>
  row
    ? {
        han: String(row.han),
        times: Number(row.times),
        sentences: Number(row.sentences),
        parts: JSON.parse(String(row.parts)) as number[],
      }
    : null;

/** 排進結果的一筆。term 是實際命中的華語詞；shared 是擴充詞庫指到這個詞條的那一筆 */
interface Ranked {
  ord: number;
  tier: number;
  field: Field;
  /** 用來找到它的說法和查詢不同時才有 */
  term?: string | undefined;
  /** 照例句的用法找到的：佐證的例句的華語翻譯 */
  said?: string | undefined;
  shared?: SearchHit;
}

export class SqlDictStore implements DictStore {
  readonly #runner: SqlRunner;
  #meta: Meta | undefined;

  constructor(runner: SqlRunner) {
    this.#runner = runner;
  }

  /** 每次讀資料庫都經過這裡。還沒讀過來源資料時，附在第一次往返裡一起讀 */
  async #batch(statements: readonly Statement[]): Promise<SqlRow[][]> {
    if (this.#meta) return this.#runner.batch(statements);
    const results = await this.#runner.batch([...statements, SOURCES]);
    // 只留住讀到的結果，不留住進行中的查詢：失敗時下次會重試，也不會跨請求等待
    this.#meta = readMeta(results.pop() ?? []);
    return results;
  }

  /** 先查別的再呼叫，就不必多一次往返 */
  /** 這個來源是不是教育部的。來源資料在第一次查詢時就一起讀進來了 */
  #isMoe(sourceId: string | null | undefined): boolean {
    return sourceId ? this.#meta?.sources.get(sourceId)?.isMoe === true : false;
  }

  async meta() {
    if (!this.#meta) await this.#batch([]);
    if (!this.#meta) throw new Error('source table is empty');
    return this.#meta;
  }

  /** 挑出詞條並讀內容，一次往返。每個查詢各回傳一組，依各自的順序 */
  async #entries(...picks: Picking[]): Promise<Entry[][]> {
    const results = await this.#batch(picks.flatMap(contentStatements));
    return picks.map((_, i) => {
      const [docs = [], terms = []] = results.slice(2 * i);
      // 在這裡排序：交給資料庫排的話，D1 會把每一列多算一次
      const mandarin = groupTexts([...terms].sort((a, b) => Number(a.seq) - Number(b.seq)));
      return [...docs]
        .sort((a, b) => Number(a.ord) - Number(b.ord))
        .map(({ data }) => {
          const doc = JSON.parse(String(data)) as EntryDoc;
          return { ...doc, mandarin: mandarin.get(doc.id) ?? [] };
        });
    });
  }

  async getEntries(ids: readonly number[]): Promise<Entry[]> {
    if (ids.length === 0) return [];
    const [entries = []] = await this.#entries(pickIds(ids));
    return entries;
  }

  async findByHan(key: string, limit: number) {
    const params = [key, limit];
    const [same = [], variants = []] = await this.#entries(
      { sql: PICK_HAN, params },
      { sql: PICK_HAN_VARIANT, params },
    );
    return { same, variants };
  }

  async findByReading(by: 'tonal' | 'toneless', keys: readonly string[], limit: number): Promise<Entry[]> {
    const params = [JSON.stringify(keys), limit];
    const [entries = []] = await this.#entries({ sql: PICK_READING[by], params });
    return entries;
  }

  async findByMandarin(term: string, limit: number): Promise<MandarinMatch> {
    const terms = [mandarinKey(term.trim()), ...simpler(term)];
    const [found = [], [said] = []] = await this.#batch([
      termStatement(terms, limit),
      phraseStatement(terms),
    ]);
    const rows = found.map(isTermRow);
    const match = terms.find((t) => rows.some((r) => r.term === t));
    const hits = rows
      .filter((r) => r.term === match)
      .sort((a, b) => a.ord - b.ord)
      .map((r) => ({ id: r.id, term: r.term, inDefinition: r.kind === 'def' }));
    return { hits, phrase: toPhrase(said) };
  }

  async findExtended(by: ExtendedKey, key: string): Promise<ExtendedHit[]> {
    const [rows = []] = await this.#batch([extendedStatement(by, key)]);
    return groupExtended(rows);
  }

  async findExamples(text: string, limit: number): Promise<ExampleHit[]> {
    const grams = [...bigrams(searchText(text))];
    if (grams.length === 0) return [];
    const [rows = []] = await this.#batch([
      { sql: PICK_EXAMPLES, params: [JSON.stringify(grams), text, limit] },
    ]);
    return rows.map(toExample);
  }

  async search(options: SearchQuery): Promise<SearchResult> {
    const { query, scope, limit, offset, includeExtended, snippets = true } = options;
    // 學科術語是教育部的對譯，一律查；includeExtended 管的是教育部以外的詞庫
    const wanted = (hit: { sourceId: string }) => includeExtended || this.#isMoe(hit.sourceId);
    const fields = FIELDS_OF_SCOPE[scope];
    const byMandarin = scope === 'mandarin' || scope === 'all';

    const trimmed = query.trim();
    const best = new Map<number, Ranked>();
    const offer = (id: number, hit: Ranked) => {
      const known = best.get(id);
      if (!known || hit.tier < known.tier) best.set(id, hit);
    };

    // 詞目排在對應華語前面：同一層兩邊都命中時，標示為詞目命中
    const plans = planFields(
      [...fields].sort((a, b) => Number(b === 'han') - Number(a === 'han')),
      trimmed,
    );
    const alternatives = byMandarin ? simpler(trimmed) : [];
    const { terms, surveys, phrase, phraseSaid, names, extended, common } = await this.#exactMatches(
      trimmed,
      alternatives,
      plans,
      {
        byMandarin,
        byName: fields.includes('han'),
        extended: EXTENDED_OF_SCOPE[scope],
      },
    );
    const own = mandarinKey(trimmed);
    // 例句多半怎麼寫（他的 → 伊的），先列那幾個詞。有合適的詞條時不會有這一項
    phrase?.parts.forEach((id, ord) => {
      offer(id, { ord, tier: EXACT_TIER.phrase, field: 'gloss', said: phraseSaid });
    });
    for (const { id, ord, kind, term, said } of terms) {
      if (term === own) offer(id, { ord, tier: EXACT_TIER[kind], field: FIELD_OF_KIND[kind], said });
    }
    for (const { id, ord } of names) offer(id, { ord, tier: EXACT_TIER.han, field: 'han' });
    const { shared, words } = extendedHits(
      extended.map(({ by, hits }) => ({ by, hits: hits.filter(wanted) })),
      trimmed,
      (sourceId) => this.#isMoe(sourceId),
    );
    shared.forEach((hit, ord) => {
      const tier = this.#isMoe(hit.snippetSource) ? EXACT_TIER.term : EXACT_TIER.shared;
      offer(Number(hit.id), { ord, tier, field: 'gloss', shared: hit });
    });
    const official = ({ extended: word }: SearchHit) => this.#isMoe(word?.sourceId);
    const translations = words.filter(official);
    let others = words.filter((hit) => !official(hit));
    const whole = new Set(others);

    // 查詢本身就是詞的，看詞條就好；不是的（整句話、「好喝」），附上最像的例句
    const isWord =
      translations.length > 0 ||
      [...best.values()].some(({ tier }) => tier > EXACT_TIER.phrase && tier <= EXACT_TIER.term);
    let relaxed: string[] = [];
    let placed: SearchResult['placed'] = 'only';
    if (translations.length > 0) {
      // 學科術語有這個詞，就不再換別的說法找
    } else if (best.size === 0) {
      const found = alternatives.find((t) => terms.some((row) => row.term === t)) ?? alternatives.at(-1);
      for (const { id, ord, kind, term, said } of terms) {
        const tier = kind === 'char' ? EXACT_TIER.char : SIMPLER_TIER;
        if (term === found) offer(id, { ord, tier, field: FIELD_OF_KIND[kind], term, said });
      }
      if (found) relaxed = [found];
    } else if (!isWord) {
      // 只在釋義之類的地方找到（「很快」只有釋義寫「很快」的嗄）：別的說法有對應華語的也列，排在後面（緊）
      const direct = ({ kind }: TermRow) => EXACT_TIER[kind] === EXACT_TIER.gloss;
      const found = alternatives.find(
        (t) => isPlainer(trimmed, t) && terms.some((row) => row.term === t && direct(row)),
      );
      for (const row of terms) {
        if (row.term !== found || !direct(row)) continue;
        const { id, ord, kind, said } = row;
        offer(id, { ord, tier: SIMPLER_TIER, field: FIELD_OF_KIND[kind], term: found, said });
      }
      if (found) relaxed = [found];
      if (found) placed = 'after';
    }

    // 查詢本身找不到、改用別的說法時，對應華語也找包含那個說法的：「很累」→「累」→ 對應華語是「疲累」的忝
    const wider = placed === 'after' ? [] : relaxed.flatMap((term) => planFields(['gloss'], term));
    const weights = byMandarin && !isWord && offset === 0 ? gramWeights(trimmed, common) : new Map();
    const { matches, complete, sentences } = await this.#containing(
      wider.length > 0 ? [...plans.filter(({ field }) => field !== 'gloss'), ...wider] : plans,
      common,
      weights.size > 0 ? [sentenceStatement(weights, common)] : [],
    );
    for (const [field, postings] of matches) {
      const term = field === 'gloss' && wider.length > 0 ? relaxed[0] : undefined;
      for (const { id, ord } of postings) offer(id, { ord, tier: CONTAINS_TIER[field], field, term });
    }
    // 換了說法還是只有原本的字串找得到（例句裡的整句話），就不說換過
    if (![...best.values()].some(({ term }) => term)) relaxed = [];
    if (relaxed.length === 0) placed = 'only';

    // 查詢本身沒有調查過，才看改用的說法有沒有
    const instead = relaxed.length > 0 ? relaxed : best.size === 0 ? alternatives : [];
    const surveyed = [own, ...instead].map((term) => surveys.get(term)).find(Boolean) ?? [];

    // 對應華語沒有這個詞：拆開來找（「吃飯」→ 吃、飯），排在只是釋義、例句剛好提到它的詞條（食菜）前面
    const isMentioned = best.size > 0;
    /** 拆開來找的，其他辭典的詞裡該先列的 */
    let leads: SearchHit[] = [];
    // 只有擴充詞庫對到的（吃飯 → 扒飯）也拆，接在它後面
    const isWeak = ![...best.values()].some(({ tier }) => tier <= SIMPLER_TIER && tier !== EXACT_TIER.shared);
    if (byMandarin && isWeak && relaxed.length === 0 && translations.length === 0) {
      const parts = await this.#byPieces(trimmed, isMentioned, includeExtended);
      relaxed = parts.terms;
      others = [...others, ...parts.words];
      leads = parts.leads;
      if (isMentioned && relaxed.length > 0) placed = 'before';
      parts.rows.forEach(({ id, kind, term, said }, ord) => {
        offer(id, { ord, tier: SIMPLER_TIER, field: FIELD_OF_KIND[kind], term, said });
      });
      for (const { ord, hit } of parts.shared) {
        offer(Number(hit.id), { ord, tier: SIMPLER_TIER, field: 'gloss', shared: hit });
      }
    }

    const ranked = [...best].sort(([, a], [, b]) => a.tier - b.tier || a.ord - b.ord);
    // 學科術語的對譯排在完全相同的詞條後面、其餘的前面
    const after = ranked.findIndex(([, { tier }]) => tier > EXACT_TIER.term);
    const cut = after < 0 ? ranked.length : after;
    // 教育部沒有這個詞，只有拆開來的（英、國）或剛好提到它的：擴充詞庫整個詞相同的先穿插幾筆，其餘照樣排在最後
    const loose = ranked.findIndex(([, { tier }]) => tier > EXACT_TIER.shared);
    const split = Math.max(cut, loose < 0 ? ranked.length : loose);
    const sameSpelling = others.filter(
      ({ extended: word }) => word && searchKey(word.han) === searchKey(trimmed),
    );
    const mixes = byMandarin && isWeak && translations.length === 0;
    // 教育部的詞條都只是釋義、例句裡提到它（有些 → 上、暢）：整個詞相同的先列完再列那些
    const [leading] = ranked;
    const onlyMentioned =
      byMandarin &&
      leading !== undefined &&
      leading[1].tier >= CONTAINS_TIER.def &&
      translations.length === 0;
    const between = onlyMentioned ? 0 : EARLY_EXTENDED;
    // 整個詞相同的排在片段前面：「霧茫茫」先列「茫霧」，再列「茫茫」
    const fits = leads.length > 0 ? others.filter((hit) => whole.has(hit)).slice(0, EARLY_EXTENDED) : [];
    const front = mixes ? [...new Set([...sameSpelling.slice(0, 1), ...fits, ...leads])] : [];
    const rest = others.filter((hit) => !front.includes(hit));
    const early = mixes ? rest.slice(0, EARLY_EXTENDED) : [];
    const listed = [
      ...ranked.slice(0, cut),
      ...translations,
      ...ranked.slice(cut, split),
      ...front,
      ...ranked.slice(split, split + between),
      ...early,
      ...ranked.slice(split + between),
      ...rest.slice(early.length),
    ];
    const page = listed.slice(offset, offset + limit);
    const found = await this.#withSnippets(
      page.filter((item) => Array.isArray(item)),
      trimmed,
      snippets,
    );
    const hits = page.flatMap((item) => (Array.isArray(item) ? (found.shift() ?? []) : item));
    return {
      hits,
      surveyed,
      phrase,
      sentences: pickSimilar(sentences, weights, sentenceCount(trimmed)),
      total: complete ? listed.length : null,
      extendedTotal: others.filter((hit) => !official(hit)).length,
      extendedFrom: listed.length - rest.length + early.length,
      extendedEarly: [...front, ...early].filter((hit) => !official(hit)).length,
      extendedWhole: [...front, ...early].filter((hit) => whole.has(hit)).length,
      sameSpelling: sameSpelling.flatMap(({ extended: word }) => word ?? []),
      relaxed,
      placed,
      onlyMentioned,
    };
  }

  /** 華語詞、詞目（含異用字）、擴充詞庫，與查詢完全相同的；連同字組的常見程度，一次來回查完 */
  async #exactMatches(
    query: string,
    alternatives: readonly string[],
    plans: readonly FieldPlan[],
    wanted: { byMandarin: boolean; byName: boolean; extended: readonly ExtendedKey[] },
  ) {
    const pairs = plans.filter((p) => p.grams.length > 1).flatMap((p) => p.grams.map((g) => [p.field, g]));
    const name = [searchKey(query), POSTING_ROWS];
    const keys = [mandarinKey(query), ...alternatives];
    const statements: Statement[] = [
      ...(wanted.byMandarin
        ? [termStatement(keys, TERM_ROWS), surveyStatement(keys), phraseStatement(keys)]
        : []),
      ...(wanted.byName
        ? [
            { sql: 'SELECT id, ord FROM entry WHERE han_key = ? ORDER BY ord LIMIT ?', params: name },
            {
              sql: 'SELECT entry_id AS id, ord FROM han_variant WHERE han_key = ? ORDER BY ord LIMIT ?',
              params: name,
            },
          ]
        : []),
      ...wanted.extended.map((by) =>
        extendedStatement(by, by === 'han' ? searchKey(query) : mandarinKey(query)),
      ),
      ...(pairs.length > 0
        ? [
            {
              sql: `SELECT c.field, c.gram, c.entries FROM json_each(?1) j
                    CROSS JOIN gram_common c ON c.field = j.value ->> 0 AND c.gram = j.value ->> 1`,
              params: [JSON.stringify(pairs)],
            },
          ]
        : []),
    ];
    const results = statements.length > 0 ? await this.#batch(statements) : [];
    const next = () => results.shift() ?? [];
    const terms = wanted.byMandarin ? next().map(isTermRow) : [];
    const surveys = wanted.byMandarin ? groupSurveyed(next()) : new Map<string, SurveyedWord[]>();
    const [said] = wanted.byMandarin ? next() : [];
    const phrase = toPhrase(said);
    const phraseSaid = said ? String(said.said ?? '') : undefined;
    const names = wanted.byName ? [...next(), ...next()].map(isPosting) : [];
    const extended = wanted.extended.map((by) => ({ by, hits: groupExtended(next()) }));
    /** 常見的字組各在幾個詞條出現；不在裡面的就是少見的 */
    const common = new Map(next().map((r) => [`${r.field} ${r.gram}`, Number(r.entries)]));
    return { terms, surveys, phrase, phraseSaid, names, extended, common };
  }

  /** 對應華語沒有整串時，拆成幾個查得到的華語詞。isWritten 是辭典的文字裡有整串 */
  async #byPieces(query: string, isWritten: boolean, includeExtended: boolean): Promise<Pieces> {
    const candidates = pieces(query);
    if (candidates.length === 0) return { terms: [], rows: [], words: [], leads: [], shared: [] };
    // 兩個字以上的每一段，也看其他辭典怎麼說：教育部拆不開的（吃漢堡 → 漢堡、買隨身碟 → 隨身碟）才有得列
    const long = includeExtended ? candidates.filter((piece) => [...piece].length > 1) : [];
    const [found = [], extra = []] = await this.#batch([
      termStatement(candidates, PIECE_ROWS),
      ...(long.length > 0 ? [extendedPieces(long)] : []),
    ]);
    const rows = found.map(isTermRow);
    const known = new Set(rows.map((r) => r.term));
    const others = new Map(
      [...Map.groupBy(extra, (row) => String(row.mandarin_key))].flatMap(([term, list]) => {
        const hits = groupExtended(list);
        return hits.length > 0
          ? [[term, extendedHits([{ by: 'mandarin', hits }], term, (id) => this.#isMoe(id))]]
          : [];
      }),
    );
    const terms = split(query, new Set([...known, ...others.keys()]), isWritten);
    // 長的先列：「量子電腦」最有用的是「電腦」。每一段輪流列，第一頁才看得到每一段怎麼說
    const lists = [...terms]
      .sort((a, b) => [...b].length - [...a].length)
      .map((term) => rows.filter((r) => r.term === term).sort((a, b) => a.ord - b.ord));
    const turns = Array.from({ length: PIECE_ROWS }, (_, turn) => lists.flatMap((list) => list[turn] ?? []));
    const elsewhere = terms.flatMap((term) => others.get(term) ?? []);
    const longest = Math.max(0, ...terms.map((term) => (others.has(term) ? 0 : [...term].length)));
    return {
      terms,
      rows: turns.flat(),
      words: elsewhere.flatMap(({ words }) => words),
      // 最長的一段只有其他辭典有的，先列它；不是最長的，照樣排在教育部的幾個後面
      leads: terms.flatMap((term) =>
        !known.has(term) && [...term].length >= longest
          ? (others.get(term)?.words.slice(0, EARLY_EXTENDED) ?? [])
          : [],
      ),
      shared: elsewhere.flatMap(({ shared }) => shared.map((hit, ord) => ({ ord, hit }))),
    };
  }

  /**
   * 各欄位裡包含查詢字串的詞條。用二字組找候選，查詢超過兩個字時再回原文核對。
   * beside 是找例句的查詢，和候選同一趟讀回來
   */
  async #containing(
    plans: readonly FieldPlan[],
    common: ReadonlyMap<string, number>,
    beside: readonly Statement[],
  ) {
    const matches = new Map<Field, Posting[]>();
    let complete = true;

    if (plans.length === 0) return { matches, complete, sentences: [] };

    // 挑最少見的字組當起點。少見的用一個就夠；都常見時用兩個取交集。
    const lookups = plans.flatMap(({ field, grams }) => {
      const frequency = (gram: string) => common.get(`${field} ${gram}`) ?? 0;
      const [first = '', second] = [...grams].sort((a, b) => frequency(a) - frequency(b));
      return (second && frequency(first) > 0 ? [first, second] : [first]).map((gram) => ({ field, gram }));
    });
    const postings = await this.#batch([
      ...lookups.map(({ field, gram }) => ({
        sql: 'SELECT entry_id AS id, ord FROM gram WHERE field = ? AND gram = ? ORDER BY ord LIMIT ?',
        params: [field, gram, POSTING_ROWS],
      })),
      ...beside,
    ]);
    const sentences = postings.slice(lookups.length).flat().map(toExample);

    const candidates = new Map<Field, Posting[]>();
    lookups.forEach(({ field }, i) => {
      const rows = (postings[i] ?? []).map(isPosting);
      if (rows.length === POSTING_ROWS) complete = false;
      const earlier = candidates.get(field);
      const ids = new Set(rows.map((p) => p.id));
      candidates.set(field, earlier ? earlier.filter((p) => ids.has(p.id)) : rows);
    });

    const unverified: { field: Field; pattern: string; rows: Posting[] }[] = [];
    for (const { field, pattern, exact } of plans) {
      const rows = candidates.get(field) ?? [];
      if (exact) matches.set(field, rows);
      else if (rows.length > 0) {
        if (rows.length > VERIFY_ENTRIES) complete = false;
        unverified.push({ field, pattern, rows: rows.slice(0, VERIFY_ENTRIES) });
      }
    }
    const texts = await this.#texts(
      unverified.map(({ field, rows }) => ({ field, ids: rows.map((p) => p.id) })),
    );
    unverified.forEach(({ field, pattern, rows }, i) => {
      const has = (id: number) => texts[i]?.get(id)?.some((t) => normalize(field, t).includes(pattern));
      matches.set(
        field,
        rows.filter((p) => has(p.id)),
      );
    });
    return { matches, complete, sentences };
  }

  /** 各欄位、各詞條的原文 */
  async #texts(wanted: readonly { field: Field; ids: number[] }[]): Promise<Map<number, string[]>[]> {
    if (wanted.length === 0) return [];
    const results = await this.#batch(
      wanted.map(({ field, ids }) => ({ sql: TEXT_SQL[field], params: [JSON.stringify(ids)] })),
    );
    return results.map(groupTexts);
  }

  async #withSnippets(
    page: readonly [number, Ranked][],
    query: string,
    wanted: boolean,
  ): Promise<SearchHit[]> {
    const own = wanted ? page.filter(([, hit]) => !hit.shared) : [];
    const fields = [...new Set(own.map(([, hit]) => hit.field))];
    const texts = await this.#texts(
      fields.map((field) => ({ field, ids: own.filter(([, h]) => h.field === field).map(([id]) => id) })),
    );
    return page.map(([id, { field, term, said, shared }]) => {
      if (shared) return shared;
      const pattern = normalize(field, term ?? query);
      const candidates = texts[fields.indexOf(field)]?.get(id) ?? [];
      const text =
        candidates.find((t) => normalize(field, t) === pattern) ??
        candidates.find((t) => normalize(field, t).includes(pattern)) ??
        '';
      const whole = field === 'han' || field === 'gloss' || field === 'survey';
      return {
        id,
        extended: null,
        snippetSource: null,
        matchedIn: MATCHED_IN[field],
        snippet:
          whole && text
            ? stripHanMarks(text)
            : excerpt(text || (said ?? ''), pattern, undefined, (t) => normalize(field, t)),
      };
    });
  }
}

function readMeta(rows: readonly SqlRow[]): Meta | undefined {
  if (rows.length === 0) return undefined;
  const sources = new Map(
    rows.map((row): [string, Source] => [
      String(row.id),
      {
        id: String(row.id),
        name: String(row.name),
        license: String(row.license),
        licenseUrl: String(row.license_url),
        upstream: String(row.upstream),
        version: String(row.version),
        isMoe: row.is_moe === 1,
      },
    ]),
  );
  return { dataVersion: `moe@${sources.get('moe')?.version ?? ''}`, sources };
}

/** 一個欄位要怎麼找：正規化過的查詢字串，和拿來查索引的字組 */
interface FieldPlan {
  field: Field;
  pattern: string;
  grams: string[];
  /** 字組就是整個查詢字串，不必再核對原文 */
  exact: boolean;
}

function planFields(fields: readonly Field[], query: string): FieldPlan[] {
  return fields.flatMap((field) => {
    const pattern = normalize(field, query);
    const single = [...pattern].length === 1 && (field === 'han' || field === 'gloss');
    const grams = single ? [pattern] : [...bigrams(pattern)];
    return grams.length > 0 ? [{ field, pattern, grams, exact: [...pattern].length <= 2 }] : [];
  });
}

type TermKind = keyof typeof FIELD_OF_KIND;
interface TermRow extends Posting {
  term: string;
  kind: TermKind;
  /** 照例句補的（usage）才有：佐證的例句的華語翻譯，辭典文字裡沒有這個詞時當作命中處 */
  said?: string;
}
/** 華語詞索引的每一種來源要到哪一欄找摘要 */
const FIELD_OF_KIND = {
  gloss: 'gloss',
  common: 'survey',
  // 辭典例句多半用它來說這個華語詞；對應華語包含這個詞的（小孩子）顯示對應華語，不然顯示例句的華語翻譯
  usage: 'gloss',
  def: 'def',
  local: 'survey',
  char: 'gloss',
} as const;

const toExample = (row: SqlRow): ExampleHit => ({
  entryId: Number(row.id),
  headword: String(row.headword),
  han: String(row.han),
  tl: String(row.tl),
  mandarin: row.mandarin === null ? null : String(row.mandarin),
});

const isTermRow = (row: SqlRow): TermRow => ({
  ...isPosting(row),
  term: String(row.term),
  kind: row.kind as TermKind,
  ...(row.said && { said: String(row.said) }),
});

/** 其他辭典裡，對應華語是這幾個片段的詞 */
const extendedPieces = (terms: readonly string[]): Statement => ({
  sql: `SELECT e.source_id, e.han, e.readings, e.mandarin, e.mandarin_key, e.gloss, e.moe_entry_id, e.official, e.spelling
        FROM json_each(?1) j CROSS JOIN ext_entry e ON e.mandarin_key = j.value LIMIT ?2`,
  params: [JSON.stringify(terms), EXTENDED_ROWS],
});

function extendedStatement(by: ExtendedKey, key: string): Statement {
  return {
    sql: `SELECT source_id, han, readings, mandarin, gloss, moe_entry_id, official, spelling FROM ext_entry WHERE ${EXTENDED_MATCH[by]} LIMIT ?2`,
    params: [key, EXTENDED_ROWS],
  };
}

/**
 * 學科術語與擴充詞庫的命中結果。漢字與讀音都和教育部詞條相同時，換成那個詞條（shared）；
 * 其餘是辭典沒收的詞（words）。
 */
function extendedHits(
  found: readonly { by: ExtendedKey; hits: ExtendedHit[] }[],
  query: string,
  isMoe: (sourceId: string) => boolean,
) {
  const official = new Map<number, SearchHit>();
  const others = new Map<string, SearchHit>();
  /** 學科術語已經有的寫法與讀音：擴充詞庫同一個寫法、同一個讀音的不再列一次 */
  const spoken = ({ han, readings }: ExtEntry) => readings.map((r) => `${searchKey(han)} ${r.tl}`);
  const translated = new Set(
    found.flatMap(({ hits }) => hits.filter((hit) => isMoe(hit.sourceId)).flatMap(spoken)),
  );
  for (const { by, hits } of found) {
    for (const { moeEntryId, ...extended } of hits) {
      if (!isMoe(extended.sourceId) && spoken(extended).some((word) => translated.has(word))) continue;
      const hit: Pick<SearchHit, 'matchedIn' | 'snippet' | 'snippetSource'> = {
        matchedIn: by === 'han' ? 'headword' : 'mandarin',
        snippet: by === 'han' ? extended.han : (extended.mandarin[0] ?? query),
        snippetSource: extended.sourceId,
      };
      if (moeEntryId === null) {
        const word = `${extended.han} ${extended.readings.map((r) => r.tl).join('/')}`;
        if (!others.has(word)) others.set(word, { id: null, extended, ...hit });
      } else if (!official.has(moeEntryId)) {
        official.set(moeEntryId, { id: moeEntryId, extended: null, ...hit });
      }
    }
  }
  // 有字沒辦法用教育部的寫法核對的排後面；寫法和華語相同的（漢堡）最常用
  const own = searchKey(query);
  const rank = ({ extended: word }: SearchHit) =>
    word && isMoe(word.sourceId) ? 0 : word?.unlisted.length ? 3 : searchKey(word?.han ?? '') === own ? 1 : 2;
  const words = [...others.values()].sort((a, b) => rank(a) - rank(b));
  return { shared: [...official.values()], words };
}

/** 漢字與讀音都相同的併成一筆；兩個來源都有的，只留先出現的那個來源 */
function groupExtended(rows: readonly SqlRow[]): ExtendedHit[] {
  const hits = new Map<string, ExtendedHit>();
  for (const row of rows) {
    const written = spelled(
      String(row.han),
      row.spelling ? (JSON.parse(String(row.spelling)) as Spelling) : null,
    );
    const key = `${searchKey(written.han)} ${row.readings}`;
    const sourceId = String(row.source_id);
    let hit = hits.get(key);
    if (!hit) {
      hit = {
        id: null,
        ...written,
        readings: extendedReadings(JSON.parse(String(row.readings))),
        mandarin: [],
        gloss: row.gloss === null || row.gloss === undefined ? null : String(row.gloss),
        official: row.official === null ? [] : (JSON.parse(String(row.official)) as OfficialReading[]),
        sourceId,
        moeEntryId: row.moe_entry_id === null ? null : Number(row.moe_entry_id),
      };
      hits.set(key, hit);
    }
    const mandarin = row.mandarin === null ? null : String(row.mandarin);
    if (hit.sourceId === sourceId && mandarin !== null && !hit.mandarin.includes(mandarin)) {
      hit.mandarin.push(mandarin);
    }
  }
  return [...hits.values()];
}

/** 華語詞 → 每一種說法。在這裡排序：交給資料庫排的話，D1 會把每一列多算一次 */
function groupSurveyed(rows: readonly SqlRow[]): Map<string, SurveyedWord[]> {
  const out = new Map<string, SurveyedWord[]>();
  for (const row of [...rows].sort((a, b) => Number(a.seq) - Number(b.seq))) {
    const key = String(row.key);
    const list = out.get(key) ?? [];
    out.set(key, list);
    list.push({
      term: String(row.term),
      han: String(row.han),
      tl: String(row.tl),
      dialects: Number(row.dialects),
      isHeadword: row.is_headword === 1,
    });
  }
  return out;
}

function groupTexts(rows: readonly SqlRow[]): Map<number, string[]> {
  const out = new Map<number, string[]>();
  for (const row of rows) {
    const id = Number(row.id);
    const list = out.get(id);
    if (list) list.push(String(row.text));
    else out.set(id, [String(row.text)]);
  }
  return out;
}
