import { DatabaseSync } from 'node:sqlite';
import { describe, expect, inject, test } from 'vitest';
import type { LexiconFile } from '../../src/core/lexicon.ts';
import { halfWidth, hanKey, searchKey, searchText } from '../../src/core/text.ts';
import { keyTonal } from '../../src/core/tl.ts';
import type { EntryDoc } from '../../src/store/types.ts';
import { loadLexicon, readBuilt } from '../support/lexicon.ts';

const lexicon = loadLexicon();
const db = new DatabaseSync(inject('database'), { readOnly: true });
const count = (table: string) => Number(db.prepare(`SELECT count(*) AS n FROM ${table}`).get()?.n);
const at = (id: number) => lexicon.entry(lexicon.indexOf(id) ?? -1);

describe('記憶體詞表與資料庫一致', () => {
  test('詞條數與讀法數', () => {
    const { lexicon: counts } = inject('report');
    expect(lexicon.size).toBe(count('entry'));
    expect(counts.entries).toBe(count('entry'));
    expect(counts.readings).toBe(count('reading'));
  });

  test('每個詞條的詞目、讀音（含文白註記）、釋義、對應華語都相同', () => {
    const glosses = new Map<number, string[]>();
    for (const row of db.prepare('SELECT entry_id, term FROM mandarin_gloss ORDER BY entry_id, seq').all()) {
      const id = Number(row.entry_id);
      glosses.set(id, [...(glosses.get(id) ?? []), String(row.term)]);
    }
    const different: number[] = [];
    for (const row of db.prepare('SELECT data FROM entry_doc').all()) {
      const doc = JSON.parse(String(row.data)) as EntryDoc;
      const entry = at(doc.id);
      const expected = {
        id: doc.id,
        han: doc.han,
        isSubstitute: doc.isSubstitute,
        type: doc.type,
        categories: doc.categories,
        readings: doc.readings,
        senses: doc.senses.map(({ definition }) => ({ definition })),
        mandarin: glosses.get(doc.id) ?? [],
        sourceId: doc.sourceId,
      };
      if (JSON.stringify(entry) !== JSON.stringify(expected)) different.push(doc.id);
    }
    expect(different).toEqual([]);
  });

  test('音節序號還原後與資料庫的帶調查詢鍵相同', () => {
    const { entries } = readBuilt<{ entries: [number, ...unknown[]][] }>('lexicon.json');
    const keys = db
      .prepare('SELECT entry_id, key_tonal FROM reading ORDER BY entry_id, seq')
      .all()
      .map((row) => `${row.entry_id} ${row.key_tonal}`);
    const restored = entries.flatMap(([id, , , , , readings]) =>
      (readings as [string, number, string, string | null, number[]][]).map(([, , , , ids]) => {
        const syllables = ids.flatMap((i) => lexicon.syllables[i] ?? []);
        return `${id} ${keyTonal(syllables)}`;
      }),
    );
    expect(restored).toEqual(keys);
  });
});

describe('查詢', () => {
  const ids = (owners: readonly number[]) => owners.map((i) => lexicon.entry(i).id);

  test('詞目：台、臺視為同一字', () => {
    expect(ids(lexicon.byHan('毋通'))).toContain(1060);
    expect(ids(lexicon.byHan('台北故事館'))).toEqual([20595]);
    expect(lexicon.byHan('母湯')).toEqual([]);
  });

  test('異用字與對應華語', () => {
    const variant = db.prepare('SELECT entry_id, han FROM han_variant LIMIT 1').get();
    expect(ids(lexicon.byHanVariant(String(variant?.han)))).toContain(Number(variant?.entry_id));
    const words = lexicon.byMandarin('不好意思').map((i) => lexicon.entry(i).han);
    expect(words).toContain('歹勢');
  });

  test('這裡排不出順序的華語詞：和資料庫（用華語找台語）的順序相同', () => {
    const { usage } = readBuilt('lexicon.json') as { usage: [string, number[]][] };
    expect(usage.length).toBeGreaterThan(1200);
    const ordered = db.prepare(
      "SELECT entry_id FROM mandarin_term WHERE term_key = ? AND kind IN ('gloss', 'common', 'usage', 'char') ORDER BY seq",
    );
    const defined = db.prepare("SELECT entry_id FROM mandarin_term WHERE term_key = ? AND kind = 'def'");
    const different = usage.filter(([term, entryIds]) => {
      const wanted = ordered.all(term).map((row) => Number(row.entry_id));
      const got = ids(lexicon.byMandarin(term));
      if (got.join() !== entryIds.join()) return true;
      // 只有釋義這樣寫的，例句也這樣說的才列，順序看例句
      const known = new Set(defined.all(term).map((row) => Number(row.entry_id)));
      return wanted.length > 0 ? got.join() !== wanted.join() : !got.every((id) => known.has(id));
    });
    expect(different.map(([term]) => term)).toEqual([]);
    // 對應華語是「房子」的有房屋、厝；例句幾乎都用厝
    expect(lexicon.byMandarin('房子').map((i) => lexicon.entry(i).han)[0]).toBe('厝');
    // 沒有調整過的照舊
    expect(usage.some(([term]) => term === '不好意思')).toBe(false);
  });

  test('意思提示比對對應華語與釋義', () => {
    const owner = lexicon.indexOf(1060) ?? -1;
    expect(lexicon.means(owner, searchText('不可'))).toBe(true);
    expect(lexicon.means(owner, searchText('勸說'))).toBe(true);
    expect(lexicon.means(owner, searchText('蘋果'))).toBe(false);
  });
});

test('查詢鍵：只有一般漢字的走捷徑，結果和完整的步驟相同', () => {
  const texts = [
    'SELECT han FROM entry',
    'SELECT han FROM han_variant',
    'SELECT term FROM mandarin_gloss',
    'SELECT han FROM ext_entry',
    'SELECT mandarin FROM ext_entry WHERE mandarin IS NOT NULL',
  ].flatMap((sql) =>
    db
      .prepare(sql)
      .all()
      .map((row) => String(Object.values(row)[0])),
  );
  const fold = (text: string) => halfWidth(text).replaceAll('台', '臺');
  expect(texts.filter((t) => searchKey(t) !== hanKey(fold(t)))).toEqual([]);
  expect(texts.filter((t) => searchText(t) !== fold(t.normalize('NFC')).toLowerCase())).toEqual([]);
});

test('詞條照編號由小到大排，每個編號都找得到自己的位置；沒有的編號找不到', () => {
  const ids = Array.from({ length: lexicon.size }, (_, owner) => lexicon.entry(owner).id);
  expect(ids.every((id, i) => i === 0 || id > (ids[i - 1] ?? 0))).toBe(true);
  expect(ids.every((id, owner) => lexicon.indexOf(id) === owner)).toBe(true);
  const known = new Set(ids);
  const missing = [0, -1, (ids.at(-1) ?? 0) + 1, ...ids.map((id) => id + 1).filter((id) => !known.has(id))];
  expect(missing.every((id) => lexicon.indexOf(id) === undefined)).toBe(true);
});

test('前後字的每一行都查得到；沒有的詞是 null', () => {
  const lines = readBuilt<LexiconFile>('lexicon.json').singles.around.split('\n');
  expect(lines.length).toBeGreaterThan(10_000);
  const wrong = lines.filter((line) => {
    const [word = '', times, before, after] = line.split('\t');
    const found = lexicon.singles.around(word);
    return !found || found.times !== Number(times) || found.before !== before || found.after !== after;
  });
  expect(wrong).toEqual([]);
  for (const word of ['', '\u0000', '沒有這個詞', '\uffff']) expect(lexicon.singles.around(word)).toBeNull();
});
