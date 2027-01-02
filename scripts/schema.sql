-- 正規化資料表。欄位說明見 docs/02-data.md 第 4 節。
-- ord：詞條的固定排序（詞目類型、常用度、編號）。複製到各索引表，讓查詢依序只讀需要的列數。

CREATE TABLE source (
  id            TEXT PRIMARY KEY,
  name          TEXT NOT NULL,
  license       TEXT NOT NULL,
  license_url   TEXT NOT NULL,
  upstream      TEXT NOT NULL,
  version       TEXT NOT NULL,
  is_moe        INTEGER NOT NULL
);

CREATE TABLE entry (
  id            INTEGER PRIMARY KEY,
  han           TEXT NOT NULL,
  han_key       TEXT NOT NULL,
  is_substitute INTEGER NOT NULL,
  type          TEXT NOT NULL,
  categories    TEXT,
  freq          INTEGER NOT NULL,
  ord           INTEGER NOT NULL,
  source_id     TEXT NOT NULL REFERENCES source(id)
);
CREATE INDEX entry_han_key ON entry(han_key, ord);
CREATE UNIQUE INDEX entry_ord ON entry(ord);

CREATE TABLE reading (
  id            INTEGER PRIMARY KEY,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  seq           INTEGER NOT NULL,
  kind          TEXT NOT NULL CHECK (kind IN ('main', 'alt', 'colloquial', 'contracted')),
  register      TEXT NOT NULL CHECK (register IN ('', '文', '白', '俗')),
  tl            TEXT NOT NULL,
  note          TEXT,
  key_tonal     TEXT NOT NULL,
  key_toneless  TEXT NOT NULL,
  syl_count     INTEGER NOT NULL,
  ord           INTEGER NOT NULL
);
CREATE INDEX reading_tonal ON reading(key_tonal, ord);
CREATE INDEX reading_toneless ON reading(key_toneless, ord);
CREATE INDEX reading_entry ON reading(entry_id, seq);

CREATE TABLE sense (
  id            INTEGER PRIMARY KEY,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  seq           INTEGER NOT NULL,
  pos           TEXT,
  definition    TEXT NOT NULL
);
CREATE INDEX sense_entry ON sense(entry_id, seq);

CREATE TABLE example (
  id            INTEGER PRIMARY KEY,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  sense_id      INTEGER NOT NULL REFERENCES sense(id),
  seq           INTEGER NOT NULL,
  han           TEXT NOT NULL,
  tl            TEXT NOT NULL,
  mandarin      TEXT
);
CREATE INDEX example_entry ON example(entry_id);

CREATE TABLE han_variant (
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  seq           INTEGER NOT NULL,
  han           TEXT NOT NULL,
  han_key       TEXT NOT NULL,
  ord           INTEGER NOT NULL
);
CREATE INDEX han_variant_han ON han_variant(han_key, ord);
CREATE INDEX han_variant_entry ON han_variant(entry_id);

CREATE TABLE relation (
  kind            TEXT NOT NULL CHECK (kind IN ('synonym', 'antonym')),
  entry_id        INTEGER NOT NULL REFERENCES entry(id),
  sense_id        INTEGER REFERENCES sense(id),
  target_entry_id INTEGER NOT NULL REFERENCES entry(id),
  target_sense_id INTEGER REFERENCES sense(id)
);
CREATE INDEX relation_entry ON relation(entry_id);

-- 對應華語：獨立來源。INCLUDE_MANDARIN_GLOSS 關閉時是空的，查詢就不必先問有沒有這張表。
CREATE TABLE mandarin_gloss (
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  seq           INTEGER NOT NULL,
  term          TEXT NOT NULL,
  source_id     TEXT NOT NULL REFERENCES source(id)
);
CREATE INDEX mandarin_gloss_entry ON mandarin_gloss(entry_id);

-- 每個詞條的完整內容（JSON，結構見 src/store/types.ts 的 EntryDoc）。
-- 由上面各表組成，文字相同；查詞條時每筆只讀一列。
CREATE TABLE entry_doc (
  entry_id      INTEGER PRIMARY KEY REFERENCES entry(id),
  data          TEXT NOT NULL
);

-- 二字組倒排表。欄位代號：han 詞目與異用字、gloss 對應華語、def 釋義、ex 例句漢字、exm 例句華語。
-- han 與 gloss 另存單字，供單字查詢。帶著 ord，依序取用時不必回詞條表。
CREATE TABLE gram (
  field         TEXT NOT NULL CHECK (field IN ('han', 'gloss', 'def', 'ex', 'exm')),
  gram          TEXT NOT NULL,
  ord           INTEGER NOT NULL,
  entry_id      INTEGER NOT NULL,
  PRIMARY KEY (field, gram, ord)
) WITHOUT ROWID;

-- 常見的二字組（詞條數達門檻的才列），供較長的查詢挑最少見的字組當起點
CREATE TABLE gram_common (
  field         TEXT NOT NULL,
  gram          TEXT NOT NULL,
  entries       INTEGER NOT NULL,
  PRIMARY KEY (field, gram)
) WITHOUT ROWID;

-- 華語詞 → 詞條，供「用華語找台語」。只存查詢鍵，回傳的文字一律取原文。
-- kind：gloss 對應華語、common 與 local 是「詞彙比較」工作表裡半數以上、不到半數腔調的說法、
-- def 釋義裡獨立成句的短語、char 對應華語但詞條是「單字不成詞者」、
-- usage 對應華語只是包含這個華語詞，但辭典例句多半用它來說（scripts/lib/usage.ts）。
-- seq 是同一個華語詞之下的順序。
CREATE TABLE mandarin_term (
  term_key      TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  kind          TEXT NOT NULL CHECK (kind IN ('gloss', 'common', 'usage', 'def', 'local', 'char')),
  dialects      INTEGER NOT NULL, -- 「詞彙比較」的十個腔調裡有幾個這樣說，沒有調查到是 0
  example_id    INTEGER REFERENCES example(id), -- 只有 usage 有：佐證的例句裡最短的一句，搜尋結果拿它當依據
  PRIMARY KEY (term_key, seq)
) WITHOUT ROWID;

-- 沒有單一詞條可以對應的華語說法（「放在」），辭典例句多半怎麼寫（囥佇）；從例句擷取的片段，照原文
CREATE TABLE example_phrase (
  term_key      TEXT PRIMARY KEY,
  han           TEXT NOT NULL,
  times         INTEGER NOT NULL, -- 幾句這樣寫
  sentences     INTEGER NOT NULL, -- 這個華語說法出現在幾句的華語翻譯裡
  parts         TEXT NOT NULL,    -- 這個寫法依序是哪幾個詞條（JSON 陣列），對不到詞條的字略過
  example_id    INTEGER NOT NULL REFERENCES example(id) -- 佐證的例句裡最短的一句
) WITHOUT ROWID;

-- 「詞彙比較」工作表裡，用這個詞條來說的華語詞，存原文
CREATE TABLE dialect_term (
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  term          TEXT NOT NULL,
  PRIMARY KEY (entry_id, term)
) WITHOUT ROWID;

-- 「詞彙比較」工作表裡，一個華語詞的每一種說法，含不是詞目的；漢字與羅馬字照原文。
-- 同一個華語詞的各種說法，越多腔調這樣說的 seq 越小
CREATE TABLE dialect_word (
  term_key      TEXT NOT NULL,
  seq           INTEGER NOT NULL,
  term          TEXT NOT NULL,
  han           TEXT NOT NULL,
  tl            TEXT NOT NULL,    -- 最多腔調用的讀音
  dialects      INTEGER NOT NULL, -- 十個腔調裡有幾個這樣說
  is_headword   INTEGER NOT NULL,
  PRIMARY KEY (term_key, seq)
) WITHOUT ROWID;

-- 辭典以外的詞，每列一個讀音；readings 是同一筆資料的全部讀音（JSON 字串陣列）。
-- 來源是教育部學科術語（moe-terms，教育部的對譯，但不是辭典詞目）與擴充詞庫（公視、地名、iTaigi、台華線頂），
-- 用 source_id 分開。只收 docs/02-data.md 第 5、6 節的條件都符合的。gloss 是來源附的華語解釋，只有學科術語有。
CREATE TABLE ext_entry (
  id            INTEGER PRIMARY KEY,
  source_id     TEXT NOT NULL REFERENCES source(id),
  upstream_id   TEXT NOT NULL,
  han           TEXT NOT NULL,
  han_key       TEXT NOT NULL,
  tl            TEXT NOT NULL,
  readings      TEXT NOT NULL,
  key_tonal     TEXT NOT NULL,
  key_toneless  TEXT NOT NULL,
  mandarin      TEXT,
  mandarin_key  TEXT,
  gloss         TEXT,
  moe_entry_id  INTEGER REFERENCES entry(id),
  -- 擴充詞庫的詞，教育部自己的文字（別的詞目、學科術語、例句）裡怎麼唸：OfficialReading 的 JSON 陣列
  official      TEXT,
  -- 其他辭典的詞，用字和教育部不同的地方：Spelling 的 JSON；相同的是空值。han 照原書，不改
  spelling      TEXT,
  -- 用正字寫的查詢鍵；原書寫的就是正字時是空值
  proper_key    TEXT
);
CREATE INDEX ext_han ON ext_entry(han_key);
CREATE INDEX ext_proper ON ext_entry(proper_key) WHERE proper_key IS NOT NULL;
CREATE INDEX ext_tonal ON ext_entry(key_tonal);
CREATE INDEX ext_toneless ON ext_entry(key_toneless);
CREATE INDEX ext_mandarin ON ext_entry(mandarin_key);

-- 俗寫對照表（data/variants/seed.csv）
CREATE TABLE variant (
  id            INTEGER PRIMARY KEY,
  variant       TEXT NOT NULL UNIQUE,
  type          TEXT NOT NULL CHECK (type IN ('homophone', 'semantic', 'variant')),
  scan_safe     INTEGER NOT NULL,
  also_mandarin INTEGER NOT NULL,
  note          TEXT,
  source_id     TEXT NOT NULL REFERENCES source(id)
);

-- 對照表每一列的正字；由多個詞組成時每個成分一列
CREATE TABLE variant_target (
  variant_id    INTEGER NOT NULL REFERENCES variant(id),
  seq           INTEGER NOT NULL,
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  han           TEXT NOT NULL,
  tl            TEXT NOT NULL,
  PRIMARY KEY (variant_id, seq)
) WITHOUT ROWID;
