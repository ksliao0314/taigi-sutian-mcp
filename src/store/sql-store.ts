/** DictStore 的 SQL 實作。SQLite 檔與 D1 共用，差別只在 SqlRunner。 */
import { extendedReadings } from '../core/extended.ts';
import { bigrams, excerpt, searchKey, searchText, stripHanMarks } from '../core/text.ts';
import type {
  DictStore,
  Entry,
  EntryDoc,
  ExtendedHit,
  ExtendedKey,
  MatchedIn,
  SearchHit,
  SearchQuery,
  SearchResult,
  SearchScope,
  Source,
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

/** 搜尋的欄位代號，與 gram.field 相同 */
type Field = 'han' | 'gloss' | 'def' | 'ex' | 'exm';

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

const EXTENDED_COLUMN: Record<ExtendedKey, string> = {
  han: 'han_key',
  tonal: 'key_tonal',
  toneless: 'key_toneless',
  mandarin: 'mandarin_key',
};

const FIELDS_OF_SCOPE: Record<SearchScope, readonly Field[]> = {
  mandarin: ['gloss', 'exm'],
  headword: ['han'],
  definition: ['def'],
  example: ['ex'],
  all: ['gloss', 'han', 'def', 'ex', 'exm'],
};

const MATCHED_IN: Record<Field, MatchedIn> = {
  gloss: 'mandarin',
  han: 'headword',
  def: 'definition',
  ex: 'example',
  exm: 'mandarin',
};

/** 完全相同是 1（對應華語）、2（詞目）；包含的層級如下，數字越小越前面（docs/05-tools.md 第 2 節） */
const CONTAINS_TIER: Record<Field, number> = { han: 3, gloss: 3, def: 4, ex: 5, exm: 5 };

/** 擴充詞庫只比對完全相同的華語與漢字；它沒有釋義與例句 */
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
  def: `SELECT s.entry_id AS id, s.definition AS text FROM json_each(?1) j
        CROSS JOIN sense s ON s.entry_id = j.value`,
  ex: `SELECT x.entry_id AS id, x.han AS text FROM json_each(?1) j
       CROSS JOIN example x ON x.entry_id = j.value`,
  exm: `SELECT x.entry_id AS id, x.mandarin AS text FROM json_each(?1) j
        CROSS JOIN example x ON x.entry_id = j.value WHERE x.mandarin IS NOT NULL`,
};

const normalize = (field: Field, text: string) => (field === 'han' ? searchKey(text) : searchText(text));
const isPosting = (row: SqlRow): Posting => ({ id: Number(row.id), ord: Number(row.ord) });

export class SqlDictStore implements DictStore {
  readonly #runner: SqlRunner;
  #meta: { dataVersion: string; sources: ReadonlyMap<string, Source> } | undefined;

  constructor(runner: SqlRunner) {
    this.#runner = runner;
  }

  async #query(sql: string, ...params: SqlValue[]): Promise<SqlRow[]> {
    const [rows] = await this.#runner.batch([{ sql, params }]);
    return rows ?? [];
  }

  /** 只留住讀到的結果，不留住進行中的查詢：失敗時下次會重試，也不會跨請求等待 */
  async meta() {
    this.#meta ??= await this.#loadMeta();
    return this.#meta;
  }

  async #loadMeta() {
    const sources = new Map<string, Source>();
    for (const row of await this.#query('SELECT * FROM source')) {
      sources.set(String(row.id), {
        id: String(row.id),
        name: String(row.name),
        license: String(row.license),
        licenseUrl: String(row.license_url),
        upstream: String(row.upstream),
        version: String(row.version),
        isMoe: row.is_moe === 1,
      });
    }
    return { dataVersion: `moe@${sources.get('moe')?.version ?? ''}`, sources };
  }

  /** 建置時關閉對應華語，就沒有這個來源與資料表 */
  async #hasGloss(): Promise<boolean> {
    return (await this.meta()).sources.has('moe-gloss');
  }

  async getEntries(ids: readonly number[]): Promise<Entry[]> {
    if (ids.length === 0) return [];
    const list = JSON.stringify(ids);
    const [docs = [], terms = []] = await this.#runner.batch([
      {
        sql: 'SELECT d.data AS data FROM json_each(?1) j CROSS JOIN entry_doc d ON d.entry_id = j.value',
        params: [list],
      },
      ...((await this.#hasGloss()) ? [{ sql: TEXT_SQL.gloss, params: [list] }] : []),
    ]);
    // 在這裡排序：交給資料庫排的話，D1 會把每一列多算一次
    const mandarin = groupTexts([...terms].sort((a, b) => Number(a.seq) - Number(b.seq)));
    const entries = new Map<number, Entry>();
    for (const row of docs) {
      const doc = JSON.parse(String(row.data)) as EntryDoc;
      entries.set(doc.id, { ...doc, mandarin: mandarin.get(doc.id) ?? [] });
    }
    return ids.flatMap((id) => entries.get(id) ?? []);
  }

  async findByHan(key: string, limit: number): Promise<number[]> {
    const rows = await this.#query('SELECT id FROM entry WHERE han_key = ? ORDER BY ord LIMIT ?', key, limit);
    return rows.map((r) => Number(r.id));
  }

  async findByHanVariant(key: string, limit: number): Promise<number[]> {
    const rows = await this.#query(
      'SELECT entry_id AS id FROM han_variant WHERE han_key = ? GROUP BY ord ORDER BY ord LIMIT ?',
      key,
      limit,
    );
    return rows.map((r) => Number(r.id));
  }

  async findByReading(key: string, tonal: boolean, limit: number): Promise<number[]> {
    // 同一個詞條可能有兩個讀音去調後相同，用 GROUP BY 併成一筆
    const column = tonal ? 'key_tonal' : 'key_toneless';
    const rows = await this.#query(
      `SELECT entry_id AS id FROM reading WHERE ${column} = ? GROUP BY ord ORDER BY ord LIMIT ?`,
      key,
      limit,
    );
    return rows.map((r) => Number(r.id));
  }

  async findExtended(by: ExtendedKey, key: string): Promise<ExtendedHit[]> {
    const [rows = []] = await this.#runner.batch([extendedStatement(by, key)]);
    return groupExtended(rows);
  }

  async search(options: SearchQuery): Promise<SearchResult> {
    const { query, scope, limit, offset, includeExtended } = options;
    const hasGloss = await this.#hasGloss();
    let fields = FIELDS_OF_SCOPE[scope].filter((f) => hasGloss || f !== 'gloss');
    // 沒有對應華語時，華語範圍改搜釋義與例句的華語翻譯（docs/02-data.md 第 2 節）
    if (scope === 'mandarin' && !hasGloss) fields = ['def', ...fields];

    const trimmed = query.trim();
    const best = new Map<number, { ord: number; tier: number; field: Field }>();
    const offer = (field: Field, tier: number, postings: Iterable<Posting>) => {
      for (const { id, ord } of postings) {
        const known = best.get(id);
        if (!known || tier < known.tier) best.set(id, { ord, tier, field });
      }
    };

    const exact = await this.#exactMatches(fields, includeExtended ? EXTENDED_OF_SCOPE[scope] : [], trimmed);
    for (const { field, tier, rows } of exact.official) offer(field, tier, rows);
    // 詞目排在對應華語前面：同一層兩邊都命中時，標示為詞目命中
    const ordered = [...fields].sort((a, b) => Number(b === 'han') - Number(a === 'han'));
    const { matches, complete } = await this.#containing(ordered, trimmed);
    for (const field of ordered) offer(field, CONTAINS_TIER[field], matches.get(field) ?? []);

    const ranked = [...best].sort(([, a], [, b]) => a.tier - b.tier || a.ord - b.ord);
    const page = ranked.slice(offset, offset + limit).map(([id, { field }]) => ({ id, field }));
    const hits = await this.#withSnippets(page, trimmed);
    const extra = extendedHits(exact.extended, trimmed, best);
    const others = extra.filter((h) => h.extended !== null).length;
    const from = Math.max(0, offset - ranked.length);
    hits.push(...extra.slice(from, from + limit - hits.length));
    return {
      hits,
      total: complete ? ranked.length + extra.length : null,
      extendedTotal: others,
      extendedFrom: ranked.length + extra.length - others,
    };
  }

  /** 對應華語、詞目（含異用字）、擴充詞庫的華語與漢字，與查詢完全相同的。一次來回查完 */
  async #exactMatches(fields: readonly Field[], extended: readonly ExtendedKey[], query: string) {
    const wanted: { field: Field; tier: number; statement: Statement }[] = [];
    const add = (field: Field, tier: number, sql: string) => {
      const params = [normalize(field, query), POSTING_ROWS];
      if (fields.includes(field)) wanted.push({ field, tier, statement: { sql, params } });
    };
    add('gloss', 1, 'SELECT entry_id AS id, ord FROM mandarin_gloss WHERE term_key = ? ORDER BY ord LIMIT ?');
    add('han', 2, 'SELECT id, ord FROM entry WHERE han_key = ? ORDER BY ord LIMIT ?');
    add('han', 2, 'SELECT entry_id AS id, ord FROM han_variant WHERE han_key = ? ORDER BY ord LIMIT ?');
    const statements = [
      ...wanted.map((w) => w.statement),
      ...extended.map((by) => extendedStatement(by, by === 'han' ? searchKey(query) : searchText(query))),
    ];
    const results = statements.length > 0 ? await this.#runner.batch(statements) : [];
    return {
      official: wanted.map(({ field, tier }, i) => ({
        field,
        tier,
        rows: (results[i] ?? []).map(isPosting),
      })),
      extended: extended.map((by, i) => ({ by, hits: groupExtended(results[wanted.length + i] ?? []) })),
    };
  }

  /** 各欄位裡包含查詢字串的詞條。用二字組找候選，查詢超過兩個字時再回原文核對。 */
  async #containing(fields: readonly Field[], query: string) {
    const matches = new Map<Field, Posting[]>();
    let complete = true;

    const plans = fields.flatMap((field) => {
      const pattern = normalize(field, query);
      const single = [...pattern].length === 1 && (field === 'han' || field === 'gloss');
      const grams = single ? [pattern] : [...bigrams(pattern)];
      return grams.length > 0 ? [{ field, pattern, grams, exact: [...pattern].length <= 2 }] : [];
    });
    if (plans.length === 0) return { matches, complete };

    // 挑最少見的字組當起點。不在 gram_common 裡的就是少見的，用一個就夠；都常見時用兩個取交集。
    const pairs = plans.filter((p) => p.grams.length > 1).flatMap((p) => p.grams.map((g) => [p.field, g]));
    const common = new Map<string, number>();
    if (pairs.length > 0) {
      const rows = await this.#query(
        `SELECT c.field, c.gram, c.entries FROM json_each(?1) j
         CROSS JOIN gram_common c ON c.field = j.value ->> 0 AND c.gram = j.value ->> 1`,
        JSON.stringify(pairs),
      );
      for (const r of rows) common.set(`${r.field} ${r.gram}`, Number(r.entries));
    }
    const lookups = plans.flatMap(({ field, grams }) => {
      const frequency = (gram: string) => common.get(`${field} ${gram}`) ?? 0;
      const [first = '', second] = [...grams].sort((a, b) => frequency(a) - frequency(b));
      return (second && frequency(first) > 0 ? [first, second] : [first]).map((gram) => ({ field, gram }));
    });
    const postings = await this.#runner.batch(
      lookups.map(({ field, gram }) => ({
        sql: 'SELECT entry_id AS id, ord FROM gram WHERE field = ? AND gram = ? ORDER BY ord LIMIT ?',
        params: [field, gram, POSTING_ROWS],
      })),
    );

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
    return { matches, complete };
  }

  /** 各欄位、各詞條的原文 */
  async #texts(wanted: readonly { field: Field; ids: number[] }[]): Promise<Map<number, string[]>[]> {
    if (wanted.length === 0) return [];
    const results = await this.#runner.batch(
      wanted.map(({ field, ids }) => ({ sql: TEXT_SQL[field], params: [JSON.stringify(ids)] })),
    );
    return results.map(groupTexts);
  }

  async #withSnippets(page: readonly { id: number; field: Field }[], query: string): Promise<SearchHit[]> {
    const fields = [...new Set(page.map((h) => h.field))];
    const texts = await this.#texts(
      fields.map((field) => ({ field, ids: page.filter((h) => h.field === field).map((h) => h.id) })),
    );
    return page.map(({ id, field }) => {
      const pattern = normalize(field, query);
      const candidates = texts[fields.indexOf(field)]?.get(id) ?? [];
      const text =
        candidates.find((t) => normalize(field, t) === pattern) ??
        candidates.find((t) => normalize(field, t).includes(pattern)) ??
        '';
      const whole = field === 'han' || field === 'gloss';
      return {
        id,
        extended: null,
        snippetSource: null,
        matchedIn: MATCHED_IN[field],
        snippet: whole ? stripHanMarks(text) : excerpt(text, pattern),
      };
    });
  }
}

function extendedStatement(by: ExtendedKey, key: string): Statement {
  return {
    sql: `SELECT source_id, han, readings, mandarin, moe_entry_id FROM ext_entry WHERE ${EXTENDED_COLUMN[by]} = ? LIMIT ?`,
    params: [key, EXTENDED_ROWS],
  };
}

/**
 * 擴充詞庫的命中結果。漢字與讀音都和教育部詞條相同時，換成那個詞條（還沒列出的才算），排在前面；
 * 其餘是教育部沒收的詞。
 */
function extendedHits(
  found: readonly { by: ExtendedKey; hits: ExtendedHit[] }[],
  query: string,
  listed: ReadonlyMap<number, unknown>,
): SearchHit[] {
  const official = new Map<number, SearchHit>();
  const others = new Map<string, SearchHit>();
  for (const { by, hits } of found) {
    for (const { moeEntryId, ...extended } of hits) {
      const hit: Pick<SearchHit, 'matchedIn' | 'snippet' | 'snippetSource'> = {
        matchedIn: by === 'han' ? 'headword' : 'mandarin',
        snippet: by === 'han' ? extended.han : (extended.mandarin[0] ?? query),
        snippetSource: extended.sourceId,
      };
      if (moeEntryId === null) {
        const word = `${extended.han} ${extended.readings.map((r) => r.tl).join('/')}`;
        if (!others.has(word)) others.set(word, { id: null, extended, ...hit });
      } else if (!listed.has(moeEntryId) && !official.has(moeEntryId)) {
        official.set(moeEntryId, { id: moeEntryId, extended: null, ...hit });
      }
    }
  }
  return [...official.values(), ...others.values()];
}

/** 漢字與讀音都相同的併成一筆；兩個來源都有的，只留先出現的那個來源 */
function groupExtended(rows: readonly SqlRow[]): ExtendedHit[] {
  const hits = new Map<string, ExtendedHit>();
  for (const row of rows) {
    const han = String(row.han);
    const word = `${searchKey(han)} ${row.readings}`;
    const sourceId = String(row.source_id);
    let hit = hits.get(word);
    if (!hit) {
      hit = {
        id: null,
        han,
        readings: extendedReadings(JSON.parse(String(row.readings))),
        mandarin: [],
        sourceId,
        moeEntryId: row.moe_entry_id === null ? null : Number(row.moe_entry_id),
      };
      hits.set(word, hit);
    }
    const mandarin = row.mandarin === null ? null : String(row.mandarin);
    if (hit.sourceId === sourceId && mandarin !== null && !hit.mandarin.includes(mandarin)) {
      hit.mandarin.push(mandarin);
    }
  }
  return [...hits.values()];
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
