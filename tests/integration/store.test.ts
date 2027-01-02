/** 資料存取：查詢結果與逐列掃描比對，並檢查讀取列數的上限。 */
import { DatabaseSync } from 'node:sqlite';
import { afterAll, beforeEach, describe, expect, inject, test } from 'vitest';
import { surveyTerms } from '../../src/core/mandarin.ts';
import { mandarinKey, mandarinText, searchKey, searchText } from '../../src/core/text.ts';
import { EXTENDED_ROWS, SqlDictStore } from '../../src/store/sql-store.ts';
import type { Entry, SearchScope } from '../../src/store/types.ts';
import { CountingRunner } from '../support/counting.ts';

const path = inject('database');
const runner = new CountingRunner(path);
const store = new SqlDictStore(runner);
const db = new DatabaseSync(path, { readOnly: true });
const all = (sql: string, ...params: (string | number)[]) => db.prepare(sql).all(...params);

await store.meta();
beforeEach(() => runner.reset());
afterAll(() => {
  runner.close();
  db.close();
});

describe('取詞條', () => {
  test('依傳入順序回傳，不存在的略過，一次往返', async () => {
    const entries = await store.getEntries([1060, 99_999_999, 42, 41]);
    expect(entries.map((e) => e.id)).toEqual([1060, 42, 41]);
    expect(runner.roundTrips).toBe(1);
  });

  test('完整內容與各資料表一致', async () => {
    const ids = all('SELECT id FROM entry WHERE id % 7 = 0').map((r) => Number(r.id));
    const entries = await store.getEntries(ids);
    expect(entries).toHaveLength(ids.length);
    const table = <T>(sql: string, pick: (r: Record<string, unknown>) => T) => {
      const out = new Map<number, T[]>();
      for (const r of all(sql)) {
        const id = Number(r.entry_id);
        out.set(id, [...(out.get(id) ?? []), pick(r)]);
      }
      return (e: Entry) => out.get(e.id) ?? [];
    };
    const readings = table('SELECT * FROM reading ORDER BY entry_id, seq', (r) => [
      r.tl,
      r.kind,
      r.register,
      r.note,
    ]);
    const senses = table('SELECT * FROM sense ORDER BY entry_id, seq', (r) => [r.id, r.pos, r.definition]);
    const examples = table(
      'SELECT x.*, s.seq AS s FROM example x JOIN sense s ON s.id = x.sense_id ORDER BY 2, s, x.seq',
      (r) => [r.sense_id, r.han, r.tl, r.mandarin],
    );
    const variants = table('SELECT * FROM han_variant ORDER BY entry_id, seq', (r) => r.han);
    const terms = table('SELECT * FROM mandarin_gloss ORDER BY entry_id, seq', (r) => r.term);
    const related = table(
      'SELECT DISTINCT entry_id, kind, sense_id, target_entry_id AS t FROM relation ORDER BY 1, 2, 3, 4',
      (r) => `${r.kind} ${r.sense_id} ${r.t}`,
    );
    for (const e of entries) {
      expect(e.readings.map((r) => [r.tl, r.kind, r.register, r.note])).toEqual(readings(e));
      expect(e.senses.map((s) => [s.id, s.pos, s.definition])).toEqual(senses(e));
      expect(e.senses.flatMap((s) => s.examples.map((x) => [s.id, x.han, x.tl, x.mandarin]))).toEqual(
        examples(e),
      );
      expect(e.hanVariants).toEqual(variants(e));
      expect(e.mandarin).toEqual(terms(e));
      const own = [e, ...e.senses].flatMap((o) => {
        const sense = o === e ? null : o.id;
        return [
          ...o.synonyms.map((t) => `synonym ${sense} ${t.id}`),
          ...o.antonyms.map((t) => `antonym ${sense} ${t.id}`),
        ];
      });
      expect(own.sort()).toEqual(related(e).sort());
    }
  });
});

describe('以詞目與讀音找詞條', () => {
  test('依固定排序（類型、常用度、編號）', async () => {
    const ids = (await store.findByReading('toneless', ['kau'], 50)).map((e) => e.id);
    const expected = all(
      'SELECT DISTINCT e.id, e.ord FROM reading r JOIN entry e ON e.id = r.entry_id WHERE key_toneless = ? ORDER BY e.ord LIMIT 50',
      'kau',
    );
    expect(ids).toEqual(expected.map((r) => r.id));
  });

  test('把這個寫法列為異用字的詞條；詞目自己也這樣寫的不重複列', async () => {
    const isHeadword = new Set(all('SELECT han_key FROM entry').map((r) => r.han_key));
    const owners = Map.groupBy(
      all('SELECT DISTINCT entry_id, han_key, ord FROM han_variant ORDER BY ord'),
      (r) => String(r.han_key),
    );
    for (const [key, rows] of [...owners].filter((_, i) => i % 5 === 0)) {
      const { same, variants } = await store.findByHan(key, 21);
      expect(same.length > 0, key).toBe(isHeadword.has(key));
      expect(
        variants.map((e) => e.id),
        key,
      ).toEqual(rows.map((r) => r.entry_id).filter((id) => !same.some((e) => e.id === id)));
    }
  });

  test('找詞條與讀內容一次往返，剛啟動時也一樣', async () => {
    const cold = new SqlDictStore(runner);
    const { same } = await cold.findByHan('毋通', 21);
    expect(same.map((e) => [e.han, e.mandarin])).toEqual([['毋通', ['不可', '不要']]]);
    expect((await cold.meta()).dataVersion).toMatch(/^moe@/);
    expect(runner.roundTrips).toBe(1);
    await cold.findByReading('tonal', ['m7-thang1'], 6);
    expect(runner.roundTrips).toBe(2);
  });
});

/** 逐列掃描的標準答案 */
const corpus = {
  han: all('SELECT id, han_key AS t FROM entry UNION ALL SELECT entry_id, han_key FROM han_variant'),
  gloss: all('SELECT entry_id AS id, term AS t FROM mandarin_gloss'),
  def: all('SELECT entry_id AS id, definition AS t FROM sense'),
  ex: all('SELECT entry_id AS id, han AS t FROM example'),
  exm: all('SELECT entry_id AS id, mandarin AS t FROM example WHERE mandarin IS NOT NULL'),
};
const foldOf = (field: string) => (field === 'han' || field === 'ex' ? searchText : mandarinText);
const folded = Object.fromEntries(
  Object.entries(corpus).map(([f, rows]) => [
    f,
    // 華語文字的異體字互通（佈施、布施），台語的照原樣
    rows.map((r) => ({ id: Number(r.id), t: foldOf(f)(String(r.t)) })),
  ]),
) as Record<keyof typeof corpus, { id: number; t: string }[]>;
const scan = (query: string, fields: readonly (keyof typeof corpus)[]) => {
  const ids = new Set<number>();
  for (const f of fields) {
    const pattern = f === 'han' ? searchKey(query) : foldOf(f)(query);
    for (const { id, t } of folded[f]) if (t.includes(pattern)) ids.add(id);
  }
  return ids;
};
/** 學科術語的對譯剛好是辭典詞條的：術語或寫法完全相同時，那個詞條也算命中 */
const translated = all(
  "SELECT moe_entry_id AS id, mandarin_key AS term, han_key AS han FROM ext_entry WHERE source_id = 'moe-terms' AND moe_entry_id IS NOT NULL",
).map((r) => ({ id: Number(r.id), term: String(r.term), han: String(r.han) }));
/** 「詞彙比較」只比對完全相同的華語詞 */
const surveyed = all('SELECT entry_id AS id, term AS t FROM dialect_term').map((r) => ({
  id: Number(r.id),
  terms: surveyTerms(String(r.t)),
}));
/** 沒有單一詞條可以對應的說法（他已經）：例句多半怎麼寫，寫法裡的每一個詞也列 */
const phrased = new Map(
  all('SELECT term_key, parts FROM example_phrase').map((r) => [
    String(r.term_key),
    JSON.parse(String(r.parts)) as number[],
  ]),
);
const SCOPES: [SearchScope, readonly (keyof typeof corpus)[]][] = [
  ['mandarin', ['gloss', 'def', 'exm']],
  ['headword', ['han']],
  ['definition', ['def']],
  ['example', ['ex']],
  ['all', ['han', 'gloss', 'def', 'ex', 'exm']],
];
/** 從真實文字裡等距取出的片段 */
const fragments = (['han', 'gloss', 'def', 'ex', 'exm'] as const).flatMap((f) =>
  [2, 3, 4, 6].flatMap((n) => {
    const texts = folded[f]
      .map((r) => /[\p{Script=Han}]{2,}/u.exec(r.t)?.[0] ?? '')
      .filter((t) => [...t].length >= n);
    return [1, 2, 3, 4, 5, 6].map((i) =>
      [...(texts[Math.floor((texts.length * i) / 7)] ?? '')].slice(0, n).join(''),
    );
  }),
);

const ALL = { scope: 'all', offset: 0, includeExtended: true } as const;
const OFFICIAL = { ...ALL, includeExtended: false };

describe('搜尋', () => {
  test.each(SCOPES)('範圍 %s：結果與逐列掃描相同', async (scope, fields) => {
    const queries = [
      ...new Set([...fragments, '不要', '臺灣', '台灣', '不可以', '歇後語', '的意思', '小孩子', 'X光']),
    ];
    for (const query of queries) {
      const found = await store.search({ ...OFFICIAL, query, scope, limit: 10_000 });
      // 辭典沒收的學科術語對譯（沒有編號）另外算，這裡只核對辭典詞條
      const hits = found.hits.filter((h) => h.id !== null);
      const total = found.total === null ? null : found.total - (found.hits.length - hits.length);
      const { relaxed } = found;
      const expected = scan(query, fields);
      if (fields.includes('gloss')) {
        for (const { id, terms } of surveyed) if (terms.includes(mandarinKey(query))) expected.add(id);
        for (const { id, term } of translated) if (term === mandarinKey(query)) expected.add(id);
        for (const id of phrased.get(mandarinKey(query)) ?? []) expected.add(id);
      }
      if (fields.includes('han')) {
        for (const { id, han } of translated) if (han === searchKey(query)) expected.add(id);
      }
      if (relaxed.length > 0) {
        // 改用別的華語詞找到的另外列；包含查詢字串的一樣不可以少。太多時不會全部列，總數是 null
        const ids = new Set(hits.map((h) => h.id));
        for (const id of total === null ? [] : expected) expect(ids.has(id), `${scope} ${query}`).toBe(true);
      } else if (total === null) {
        for (const h of hits) expect(expected.has(Number(h.id)), `${scope} ${query}`).toBe(true);
      } else {
        expect(new Set(hits.map((h) => h.id)), `${scope} ${query}`).toEqual(expected);
        expect(total).toBe(expected.size);
      }
    }
  });

  test('翻頁不重複、不遺漏', async () => {
    const whole = await store.search({ ...ALL, query: '不要', limit: 60 });
    const pages = await Promise.all(
      [0, 20, 40].map((offset) => store.search({ ...ALL, query: '不要', limit: 20, offset })),
    );
    expect(pages.flatMap((p) => p.hits)).toEqual(whole.hits);
  });

  test('摘錄是原文的一段，並含查詢字串', async () => {
    const { hits } = await store.search({ ...OFFICIAL, query: '臺灣', scope: 'definition', limit: 50 });
    const texts = corpus.def.map((r) => String(r.t));
    for (const { snippet } of hits) {
      expect(snippet).toContain('臺灣');
      const body = snippet.replace(/^…|…$/g, '');
      expect(
        texts.some((t) => t.includes(body)),
        snippet,
      ).toBe(true);
    }
  });
});

test('擴充詞庫：任何查詢鍵的列數都在上限內，沒有被截掉的', () => {
  for (const column of ['han_key', 'key_tonal', 'key_toneless', 'mandarin_key']) {
    const [most] = all(
      `SELECT count(*) AS n FROM ext_entry WHERE ${column} IS NOT NULL GROUP BY ${column} ORDER BY n DESC LIMIT 1`,
    );
    expect(Number(most?.n), column).toBeLessThanOrEqual(EXTENDED_ROWS);
  }
});

describe('找例句', () => {
  test('和逐句比對的結果一致，「台」「臺」分開', async () => {
    const sentences = all('SELECT entry_id, han FROM example ORDER BY id');
    for (const text of ['無代誌', '毋免客氣', '的時陣', '食飽', '臺灣', '台灣', '沒有這句']) {
      const wanted = sentences.filter((r) => String(r.han).includes(text));
      const found = await store.findExamples(text, 10_000);
      expect(found.map((x) => x.han).sort(), text).toEqual(wanted.map((r) => String(r.han)).sort());
      for (const x of found.slice(0, 5)) {
        expect(wanted.some((r) => r.entry_id === x.entryId && r.han === x.han)).toBe(true);
        expect(all('SELECT han FROM entry WHERE id = ?', x.entryId)[0]?.han).toBe(x.headword);
      }
      expect(await store.findExamples(text, 2)).toHaveLength(Math.min(2, wanted.length));
    }
    runner.reset();
    expect(await store.findExamples('食', 5)).toEqual([]);
    expect(runner.roundTrips).toBe(0);
  });
});

describe('讀取列數上限', () => {
  test('取 20 個最大的詞條', async () => {
    const ids = all('SELECT entry_id FROM entry_doc ORDER BY length(data) DESC LIMIT 20').map((r) =>
      Number(r.entry_id),
    );
    await store.getEntries(ids);
    expect(runner.rows).toBeLessThanOrEqual(156);
  });

  test('以詞目、異用字、讀音查詢', async () => {
    const [worst] = all('SELECT key_toneless AS k FROM reading GROUP BY 1 ORDER BY count(*) DESC LIMIT 1');
    await store.findByReading('toneless', [String(worst?.k)], 21);
    // 查詞的預算是 200 列（docs/06-architecture.md 第 6 節）
    expect(runner.rows).toBeLessThanOrEqual(150);
    let most = 0;
    for (const { han_key } of all(
      'SELECT DISTINCT han_key FROM entry UNION SELECT han_key FROM han_variant',
    )) {
      runner.reset();
      await store.findByHan(String(han_key), 21);
      most = Math.max(most, runner.rows);
    }
    console.info(`以漢字查詞讀取最多：${most} 列`);
    expect(most).toBeLessThanOrEqual(100);
  });

  test('搜尋：最常見的字組與它們的組合', async () => {
    const pairs = all('SELECT gram FROM gram_common GROUP BY gram ORDER BY sum(entries) DESC LIMIT 60').map(
      (r) => String(r.gram),
    );
    const longer = pairs.flatMap((a) =>
      pairs.filter((b) => a !== b && b.startsWith(a.slice(1))).map((b) => a + b.slice(1)),
    );
    let most = { rows: 0, query: '' };
    for (const query of [...pairs, ...longer, ...fragments, '附錄地名', '臺灣的地名']) {
      runner.reset();
      await store.search({ ...ALL, query, limit: 50 });
      if (runner.rows > most.rows) most = { rows: runner.rows, query };
      expect(runner.roundTrips).toBeLessThanOrEqual(5);
    }
    for (const query of ['仔', '頭', '子', '不']) {
      for (const scope of ['headword', 'mandarin'] as const) {
        runner.reset();
        await store.search({ ...ALL, query, scope, limit: 50 });
        if (runner.rows > most.rows) most = { rows: runner.rows, query };
      }
    }
    console.info(`搜尋讀取最多的查詢：「${most.query}」${most.rows} 列`);
    expect(most.rows).toBeLessThanOrEqual(3_000);
  });

  test('搜尋：最費力的長句', async () => {
    // 把最常見的字組、對應最多詞條的華語詞接成 50 個字（查詢長度的上限）
    const common = all(
      "SELECT gram AS text FROM gram_common WHERE field = 'exm' ORDER BY entries DESC LIMIT 400",
    );
    const words = all(
      'SELECT term_key AS text FROM mandarin_term WHERE length(term_key) <= 2 GROUP BY 1 ORDER BY count(*) DESC LIMIT 400',
    );
    let most = { rows: 0, query: '' };
    for (const pool of [common, words]) {
      for (let from = 0; from < pool.length; from += 16) {
        const texts = [...pool.slice(from), ...pool].slice(0, 50).map((r) => String(r.text));
        for (const mark of ['', '，']) {
          const query = [...texts.join(mark)].slice(0, 50).join('');
          runner.reset();
          await store.search({ ...ALL, query, limit: 50 });
          if (runner.rows > most.rows) most = { rows: runner.rows, query };
          expect(runner.roundTrips).toBeLessThanOrEqual(5);
        }
      }
    }
    console.info(`長句讀取最多：「${most.query}」${most.rows} 列`);
    expect(most.rows).toBeLessThanOrEqual(3_000);
  });

  test('找例句：不論查什麼，都只看最少見的那個字組出現的詞條', () => {
    // 沒有找到的時候才會全部看完：索引的每一列，加上那些詞條的每一句例句（索引與原文各一列）
    const [worst] = all(`SELECT p.gram, count(*) + 2 * sum(
        (SELECT count(*) FROM example x WHERE x.entry_id = p.entry_id)) AS reads
      FROM gram p WHERE p.field = 'ex' GROUP BY p.gram ORDER BY reads DESC LIMIT 1`);
    console.info(`找例句讀取最多：「${worst?.gram}」${worst?.reads} 列`);
    expect(Number(worst?.reads)).toBeLessThanOrEqual(3_000);
  });

  test('沒有任何查詢會掃整張表', () => {
    expect(runner.statements.size).toBeGreaterThan(10);
    for (const sql of runner.statements) {
      if (sql === 'SELECT * FROM source') continue;
      const plan = db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .all()
        .map((r) => String(r.detail));
      // j 是傳進去的編號清單；p 是已經用索引挑出來、至多幾十筆的詞條
      const scans = plan.filter((d) => /^SCAN (?![jp]\b)/.test(d));
      expect(scans, sql).toEqual([]);
    }
  });
});
