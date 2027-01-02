/**
 * 來源檔 → build/taigi.sqlite、build/lexicon.json（記憶體詞表）、build/extended.tsv（學科術語與擴充詞庫的詞表）、
 * build/hanzi-pinyin.json（漢字的華語拼音）、build/report.json 與 build/site.json（說明頁，另在 build/site/ 放一份方便打開來看）。
 *
 * 環境變數：
 *   INCLUDE_MANDARIN_GLOSS=0  不建對應華語（預設建）
 *   INCLUDE_EXTENDED=0        不納入擴充詞庫（預設納入）。教育部學科術語的檔案在版本庫裡，一律納入
 *   BUILD_DIR                 輸出目錄（預設 build）
 */
import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { packExtended } from '../src/core/extended.ts';
import { surveyTerms } from '../src/core/mandarin.ts';
import { mandarinKey, searchKey } from '../src/core/text.ts';
import { SERVER_INFO } from '../src/mcp/server.ts';
import { type GlossData, loadMandarinGloss } from './adapters/chhoetaigi-moe.ts';
import {
  type ChhoeTaigiSource,
  EXTENDED_SOURCES,
  type ExtendedData,
  type ExtendedSource,
  loadExtended,
} from './adapters/extended.ts';
import { loadMoe } from './adapters/moe.ts';
import { loadTerms } from './adapters/moe-terms.ts';
import { loadPlaces } from './adapters/places.ts';
import { loadPtsWords } from './adapters/pts-taigi.ts';
import type { MoeData } from './adapters/types.ts';
import { loadSingles, loadVariants, type VariantRow } from './adapters/variants.ts';
import { findCandidates } from './lib/candidates.ts';
import { writeCsv } from './lib/csv.ts';
import { buildEntryDocs } from './lib/docs.ts';
import { buildGramIndex, COMMON_GRAM } from './lib/grams.ts';
import {
  buildExtended,
  buildLexicon,
  flaggedElsewhere,
  otherSpellings,
  wordsElsewhere,
} from './lib/lexicon.ts';
import { officialReadings } from './lib/official.ts';
import { examplePhrases } from './lib/phrases.ts';
import { buildPinyinTable } from './lib/pinyin.ts';
import { writeSite } from './lib/site.ts';
import { withOfficialSpelling } from './lib/spelling.ts';
import { buildMandarinTerms, type MandarinTerm, usageExamples } from './lib/terms.ts';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
const SOURCES = join(ROOT, 'data/sources');
const MOE_FILE = join(SOURCES, 'moe-official/kautian.ods');
const TERMS_FILE = join(SOURCES, EXTENDED_SOURCES['moe-terms'].file);
const PTS_FILE = join(SOURCES, EXTENDED_SOURCES['pts-taigi'].file);
const PLACES_FILE = join(SOURCES, EXTENDED_SOURCES.places.file);
const CHHOETAIGI: ChhoeTaigiSource[] = ['itaigi', 'taihoa'];
const VARIANTS_FILE = join(ROOT, 'data/variants/seed.csv');
const SINGLES_FILE = join(ROOT, 'data/variants/singles.csv');
const GLOSS_FILE = 'chhoetaigi/ChhoeTaigiDatabase/ChhoeTaigi_KauiokpooTaigiSutian.csv';

const LICENSE_ND = {
  license: 'CC BY-ND 3.0 TW',
  licenseUrl: 'https://creativecommons.org/licenses/by-nd/3.0/tw/',
};

export interface BuildReport {
  data_version: string;
  sources: Record<string, string>;
  /** 官方檔各工作表的列數 */
  sheets: Record<string, number>;
  entry_types: Record<string, number>;
  entries_with_reading: number;
  readings: {
    total: number;
    parse_failures: number;
    /** 官方檔寫出的文白註記數 */
    register_marks: Record<string, number>;
    /** 註記套用到同一格全部讀法之後，各類讀音的筆數 */
    registers: Record<string, number>;
  };
  relations: Record<string, number>;
  /** 「詞彙比較」的說法：對到詞條的、漢字相同但讀音對不上的、不是詞目的 */
  dialect_words: MoeData['dialectWords'];
  mandarin_gloss: null | {
    rows: number;
    with_gloss: number;
    mapped: number;
    mapped_rate: number;
    entries: number;
    unmapped: string[];
  };
  /** 擴充詞庫各來源收了幾列、濾掉幾列與原因 */
  /** 俗寫候選的筆數，依有沒有相同的意思分 */
  variant_candidates: Record<string, number>;
  extended: Record<
    string,
    { rows: number; kept: number; dropped: Record<string, number>; same_as_moe: number }
  >;
  /** 記憶體詞表 */
  lexicon: { entries: number; readings: number; syllables: number; bytes: number };
  /** 資料庫各表的列數 */
  tables: Record<string, number>;
  problems: string[];
}

function tally<T>(items: Iterable<T>, key: (item: T) => string): Record<string, number> {
  const out: Record<string, number> = {};
  for (const item of items) out[key(item)] = (out[key(item)] ?? 0) + 1;
  return out;
}

/** 快照的來源資訊；雜湊值不符就停止，避免用到被改過的檔案。version 只有檔名帶日期的學科術語有 */
function readSnapshot(file: string, bytes: Uint8Array): { downloaded: string; url: string; version: string } {
  const text = readFileSync(join(file, '../SNAPSHOT.txt'), 'utf8');
  const field = (name: string) => new RegExp(`^${name}\\s+(.+)$`, 'm').exec(text)?.[1]?.trim() ?? '';
  const actual = createHash('sha256').update(bytes).digest('hex');
  if (actual !== field('sha256')) throw new Error(`${field('file')} 的雜湊值與 SNAPSHOT.txt 不符`);
  return { downloaded: field('downloaded'), url: field('url'), version: field('version') };
}

/** ChhoeTaigi 來源檔鎖定的提交 */
function readPinnedCommit(): string {
  const line = readFileSync(join(SOURCES, 'SOURCES.tsv'), 'utf8')
    .split('\n')
    .find((l) => l.includes(GLOSS_FILE));
  const commit = /ChhoeTaigiDatabase\/([0-9a-f]{40})\//.exec(line ?? '')?.[1];
  if (!commit) throw new Error('SOURCES.tsv 裡找不到對應華語來源檔的提交');
  return commit;
}

function writeDatabase(
  path: string,
  moe: MoeData,
  gloss: GlossData | null,
  terms: readonly MandarinTerm[],
  variants: readonly VariantRow[],
  extended: readonly [ExtendedSource, ExtendedData][],
  sources: {
    moe: { downloaded: string; url: string };
    terms: string;
    words: string;
    places: string;
    glossCommit: string;
    variants: string;
  },
): Record<string, number> {
  rmSync(path, { force: true });
  const db = new DatabaseSync(path);
  const schema = (file: string) => readFileSync(join(ROOT, 'scripts', file), 'utf8');
  db.exec('PRAGMA journal_mode = OFF; PRAGMA synchronous = OFF; PRAGMA page_size = 4096;');
  db.exec(schema('schema.sql'));

  type Value = string | number | null;
  const inserter = (table: string, columns: number) => {
    const statement = db.prepare(`INSERT INTO ${table} VALUES (${Array(columns).fill('?').join(', ')})`);
    return (...values: Value[]) => void statement.run(...values);
  };

  db.exec('BEGIN');
  const source = inserter('source', 7);
  source(
    'moe',
    '教育部《臺灣台語常用詞辭典》',
    LICENSE_ND.license,
    LICENSE_ND.licenseUrl,
    sources.moe.url,
    sources.moe.downloaded,
    1,
  );
  if (gloss) {
    source(
      'moe-gloss',
      '教育部辭典舊版之對應華語（ChhoeTaigi 整理）',
      LICENSE_ND.license,
      LICENSE_ND.licenseUrl,
      'https://github.com/ChhoeTaigi/ChhoeTaigiDatabase',
      sources.glossCommit,
      1,
    );
  }

  for (const [id] of extended) {
    const { name, license, licenseUrl, upstream, isMoe } = EXTENDED_SOURCES[id];
    const snapshots: Partial<Record<ExtendedSource, string>> = {
      'moe-terms': sources.terms,
      'pts-taigi': sources.words,
      places: sources.places,
    };
    const version = snapshots[id] ?? sources.glossCommit;
    source(id, name, license, licenseUrl, upstream, version, isMoe ? 1 : 0);
  }

  source(
    'variants',
    '本專案編寫的俗寫對照表',
    'CC BY-SA 4.0',
    'https://creativecommons.org/licenses/by-sa/4.0/',
    'https://github.com/ksliao0314/taigi-sutian-mcp',
    sources.variants,
    0,
  );

  const entry = inserter('entry', 9);
  const reading = inserter('reading', 11);
  const variant = inserter('han_variant', 5);
  let readingId = 0;
  for (const e of moe.entries.values()) {
    entry(
      e.id,
      e.han,
      searchKey(e.han),
      Number(e.isSubstitute),
      e.type,
      e.categories || null,
      e.freq,
      e.ord,
      'moe',
    );
    e.readings.forEach((r, i) => {
      reading(
        ++readingId,
        e.id,
        i + 1,
        r.kind,
        r.register,
        r.tl,
        r.note,
        r.keyTonal,
        r.keyToneless,
        r.sylCount,
        e.ord,
      );
    });
    e.hanVariants.forEach((han, i) => {
      variant(e.id, i + 1, han, searchKey(han), e.ord);
    });
  }
  const sense = inserter('sense', 5);
  for (const s of moe.senses) sense(s.id, s.entryId, s.seq, s.pos || null, s.definition);
  const example = inserter('example', 7);
  moe.examples.forEach((x, i) => {
    example(i + 1, x.entryId, x.senseId, x.seq, x.han, x.tl, x.mandarin || null);
  });
  const relation = inserter('relation', 5);
  for (const r of moe.relations) {
    relation(r.kind, r.entryId, r.senseId, r.targetEntryId, r.targetSenseId);
  }
  const doc = inserter('entry_doc', 2);
  for (const d of buildEntryDocs(moe)) doc(d.id, JSON.stringify(d));
  if (gloss) {
    const term = inserter('mandarin_gloss', 4);
    for (const [entryId, terms] of gloss.terms) {
      terms.forEach((t, i) => {
        term(entryId, i + 1, t, 'moe-gloss');
      });
    }
  }
  const dialect = inserter('dialect_term', 2);
  for (const t of moe.dialectTerms) dialect(t.entryId, t.term);
  const spoken = inserter('dialect_word', 7);
  const byTerm = Map.groupBy(
    moe.dialectSpoken.flatMap((w) => surveyTerms(w.term).map((key) => ({ key, ...w }))),
    ({ key }) => key,
  );
  for (const [key, words] of byTerm) {
    words
      .sort((a, b) => b.dialects - a.dialects)
      .forEach((w, i) => {
        spoken(key, i + 1, w.term, w.han, w.tl, w.dialects, Number(w.isHeadword));
      });
  }
  const mandarin = inserter('mandarin_term', 6);
  const shown = usageExamples(moe, terms);
  for (const t of terms) mandarin(t.key, t.seq, t.entryId, t.kind, t.dialects, shown.get(t) ?? null);
  const listed = new Set(terms.map(({ key }) => key));
  const phrase = inserter('example_phrase', 6);
  for (const p of examplePhrases(moe, terms)) {
    phrase(p.key, p.han, p.times, p.sentences, JSON.stringify(p.parts), p.example);
    // 例句的寫法剛好是詞目（這個 → 這个）：直接列那個詞條
    if (p.isEntry && !listed.has(p.key)) mandarin(p.key, 1, p.parts[0] ?? null, 'usage', 0, p.example);
  }
  const spelling = inserter('variant', 7);
  const target = inserter('variant_target', 5);
  variants.forEach((v, i) => {
    spelling(i + 1, v.variant, v.type, v.scanSafe, v.alsoMandarin, v.note, 'variants');
    v.targets.forEach((t, seq) => {
      target(i + 1, seq + 1, t.entryId, t.han, t.tl);
    });
  });
  const extra = inserter('ext_entry', 16);
  const official = officialReadings(
    moe,
    extended.map(([, data]) => data),
  );
  let extraId = 0;
  for (const e of extended.flatMap(([, data]) => data.entries)) {
    const all = JSON.stringify(e.readings.map((r) => r.tl));
    const proper = e.spelling?.han ?? null;
    const spoken = EXTENDED_SOURCES[e.sourceId].isMoe ? undefined : official.get(searchKey(proper ?? e.han));
    for (const r of e.readings) {
      extra(
        ++extraId,
        e.sourceId,
        e.upstreamId,
        e.han,
        searchKey(e.han),
        r.tl,
        all,
        r.keyTonal,
        r.keyToneless,
        e.mandarin,
        e.mandarinKey ?? (e.mandarin && mandarinKey(e.mandarin)),
        e.gloss ?? null,
        e.moeEntryId,
        spoken ? JSON.stringify(spoken) : null,
        e.spelling ? JSON.stringify(e.spelling) : null,
        proper && searchKey(proper),
      );
    }
  }
  const gram = inserter('gram', 4);
  const common = inserter('gram_common', 3);
  for (const [field, byGram] of buildGramIndex(moe, gloss)) {
    for (const [text, ids] of byGram) {
      for (const id of ids) gram(field, text, moe.entries.get(id)?.ord ?? 0, id);
      if (ids.size >= COMMON_GRAM) common(field, text, ids.size);
    }
  }
  db.exec('COMMIT');
  db.exec('VACUUM;');

  const tables = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
  const counts = Object.fromEntries(
    tables.map((name) => [name, Number(db.prepare(`SELECT count(*) AS n FROM ${name}`).get()?.n)]),
  );
  db.close();
  return counts;
}

/** 建置時的資料驗證（docs/08-testing.md 第 1 節）。不通過就不產出資料庫。 */
function verify(moe: MoeData, gloss: GlossData | null, variantProblems: readonly string[]): void {
  const failures = [...moe.problems, ...variantProblems];
  if (gloss && gloss.mapped / gloss.withGloss < 0.99) failures.push('對應華語的對應率低於 99%');
  if (failures.length > 0) throw new Error(`資料驗證失敗：\n${failures.slice(0, 20).join('\n')}`);
}

export interface BuildOptions {
  outDir: string;
  includeMandarinGloss: boolean;
  includeExtended: boolean;
  /** 俗寫對照表的位置；測試用壞掉的對照表時才會指定 */
  variantsFile?: string;
  singlesFile?: string;
  /** 只留下哪些例句（依序從 0 算）；整句考試要把當考題的那一半拿掉時才會指定 */
  keepExample?: (index: number) => boolean;
}

/** 官方檔與對應華語。成績單的「用華語找台語」也要從這裡重算 */
export function loadDictionary(includeMandarinGloss = true) {
  const bytes = readFileSync(MOE_FILE);
  const moe = loadMoe(bytes);
  const gloss = includeMandarinGloss
    ? loadMandarinGloss(readFileSync(join(SOURCES, GLOSS_FILE), 'utf8'), moe.entries)
    : null;
  return { bytes, moe, gloss };
}

export function build({
  variantsFile = VARIANTS_FILE,
  singlesFile = SINGLES_FILE,
  ...options
}: BuildOptions): BuildReport {
  const { bytes, moe, gloss } = loadDictionary(options.includeMandarinGloss);
  if (options.keepExample) moe.examples = moe.examples.filter((_, i) => options.keepExample?.(i));
  const snapshot = readSnapshot(MOE_FILE, bytes);
  const termsBytes = readFileSync(TERMS_FILE);
  const termsSnapshot = readSnapshot(TERMS_FILE, termsBytes);
  const wordsBytes = readFileSync(PTS_FILE);
  const wordsSnapshot = readSnapshot(PTS_FILE, wordsBytes);
  const placesBytes = readFileSync(PLACES_FILE);
  const placesSnapshot = readSnapshot(PLACES_FILE, placesBytes);
  const glossCommit = readPinnedCommit();
  const variantsCsv = readFileSync(variantsFile, 'utf8');
  const { variants, problems } = loadVariants(variantsCsv, moe.entries);
  const single = loadSingles(readFileSync(singlesFile, 'utf8'), moe.entries);
  verify(moe, gloss, [...problems, ...single.problems]);
  const others = (options.includeExtended ? CHHOETAIGI : []).map((id): [ExtendedSource, ExtendedData] => [
    id,
    loadExtended(id, readFileSync(join(SOURCES, EXTENDED_SOURCES[id].file), 'utf8'), moe.entries),
  ]);
  const modern: [ExtendedSource, ExtendedData][] = options.includeExtended
    ? [
        ['pts-taigi', loadPtsWords(wordsBytes.toString('utf8'), moe.entries)],
        ['places', loadPlaces(placesBytes.toString('utf8'), moe.entries)],
      ]
    : [];
  // 順序和 EXTENDED_SOURCES 相同：同一個寫法，教育部的學科術語排在擴充詞庫前面
  const sources: [ExtendedSource, ExtendedData][] = [
    ['moe-terms', loadTerms(termsBytes, moe.entries)],
    ...modern,
    ...others,
  ];

  mkdirSync(options.outDir, { recursive: true });
  const database = join(options.outDir, 'taigi.sqlite');
  const terms = buildMandarinTerms(moe, gloss);
  // 其他辭典的詞改用教育部的正字；俗寫候選（findCandidates）要看原書怎麼寫，所以用改之前的
  const proper = withOfficialSpelling(
    moe,
    terms,
    sources.map(([, data]) => data),
    ({ sourceId }) => (EXTENDED_SOURCES[sourceId].isMoe ? 'moe' : sourceId === 'places' ? 'place' : 'word'),
  );
  const extended = sources.map(([id, data], i): [ExtendedSource, ExtendedData] => [id, proper[i] ?? data]);
  const tables = writeDatabase(`${database}.tmp`, moe, gloss, terms, variants, extended, {
    moe: snapshot,
    terms: termsSnapshot.version,
    words: wordsSnapshot.version,
    places: placesSnapshot.version,
    glossCommit,
    variants: createHash('sha256').update(variantsCsv).digest('hex').slice(0, 12),
  });
  renameSync(`${database}.tmp`, database);
  const pinyin = buildPinyinTable();
  const spoken = (source: ExtendedSource) =>
    extended.flatMap(([id, { entries }]) =>
      id === source ? entries.flatMap(({ han, readings }) => readings.map(({ tl }) => ({ han, tl }))) : [],
    );
  const lexicon = buildLexicon(
    moe,
    gloss,
    terms,
    variants,
    single.singles,
    pinyin,
    spoken('moe-terms'),
    spoken('places'),
  );
  lexicon.proper = otherSpellings(
    moe,
    extended.flatMap(([id, { entries }]) => (EXTENDED_SOURCES[id].isMoe ? [] : entries)),
  );
  lexicon.elsewhere = flaggedElsewhere(
    lexicon,
    pinyin,
    wordsElsewhere(moe, extended),
    new Set(
      wordsElsewhere(
        moe,
        extended.filter(([id]) => id === 'pts-taigi' || id === 'places'),
      ),
    ),
  );
  const lexiconText = JSON.stringify(lexicon);
  writeFileSync(join(options.outDir, 'lexicon.json'), lexiconText);
  const extraFile = join(options.outDir, 'extended.tsv');
  writeFileSync(extraFile, packExtended(buildExtended(extended)));
  // 俗寫候選只看群眾與舊辭典的詞庫：學科術語是教育部自己的寫法，公視照教育部的用字原則
  const candidateFile = join(options.outDir, 'variant-candidates.csv');
  const candidates = findCandidates(others, moe, gloss, variants);
  if (options.includeExtended) writeFileSync(candidateFile, writeCsv(candidates));
  else rmSync(candidateFile, { force: true });
  writeFileSync(join(options.outDir, 'hanzi-pinyin.json'), JSON.stringify(pinyin));

  const entries = [...moe.entries.values()];
  const readings = entries.flatMap((e) => e.readings);
  const report: BuildReport = {
    data_version: `moe@${snapshot.downloaded}`,
    sources: {
      moe: snapshot.downloaded,
      'moe-terms': termsSnapshot.version,
      ...(options.includeExtended
        ? { 'pts-taigi': wordsSnapshot.version, places: placesSnapshot.version }
        : {}),
      ...(gloss ? { 'moe-gloss': glossCommit } : {}),
    },
    sheets: moe.sheetCounts,
    entry_types: tally(entries, (e) => e.type),
    entries_with_reading: entries.filter((e) => e.readings.length > 0).length,
    readings: {
      total: readings.length,
      parse_failures: moe.problems.filter((p) => p.includes('無法解析')).length,
      register_marks: moe.registerMarks,
      registers: tally(readings, (r) => r.register || '無'),
    },
    relations: tally(moe.relations, (r) => r.kind),
    dialect_words: moe.dialectWords,
    mandarin_gloss: gloss && {
      rows: gloss.rows,
      with_gloss: gloss.withGloss,
      mapped: gloss.mapped,
      mapped_rate: Number((gloss.mapped / gloss.withGloss).toFixed(4)),
      entries: gloss.terms.size,
      unmapped: gloss.unmapped,
    },
    extended: Object.fromEntries(
      extended.map(([id, { rows, entries: kept, dropped, sameAsMoe }]) => [
        id,
        // 公視的一個詞有幾種華語說法時是好幾列，這裡算詞
        {
          rows,
          kept: new Set(kept.map(({ upstreamId, han }) => `${upstreamId} ${han}`)).size,
          dropped,
          same_as_moe: sameAsMoe,
        },
      ]),
    ),
    variant_candidates: tally(candidates, (c) => c.shared_meaning),
    lexicon: {
      entries: lexicon.entries.length,
      readings: lexicon.entries.reduce((sum, [, , , , , list]) => sum + list.length, 0),
      syllables: lexicon.syllables.length,
      bytes: Buffer.byteLength(lexiconText),
    },
    tables,
    problems: moe.problems,
  };
  writeFileSync(join(options.outDir, 'report.json'), `${JSON.stringify(report, null, 2)}\n`);
  writeSite(options.outDir, {
    DATA_DATE: snapshot.downloaded,
    DATA_VERSION: report.data_version,
    SERVER_VERSION: SERVER_INFO.version,
    ENTRIES: entries.length.toLocaleString('en-US'),
    VARIANTS: String(variants.length),
  });
  return report;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const outDir = resolve(process.env.BUILD_DIR ?? join(ROOT, 'build'));
  const report = build({
    outDir,
    includeMandarinGloss: process.env.INCLUDE_MANDARIN_GLOSS !== '0',
    includeExtended: process.env.INCLUDE_EXTENDED !== '0',
  });
  console.log(`資料版本 ${report.data_version}，輸出到 ${outDir}`);
  console.table(report.tables);
}
