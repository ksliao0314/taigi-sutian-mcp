-- 對應華語：獨立來源，INCLUDE_MANDARIN_GLOSS 關閉時整張表不建。
CREATE TABLE mandarin_gloss (
  entry_id      INTEGER NOT NULL REFERENCES entry(id),
  seq           INTEGER NOT NULL,
  term          TEXT NOT NULL,
  term_key      TEXT NOT NULL,
  ord           INTEGER NOT NULL,
  source_id     TEXT NOT NULL REFERENCES source(id)
);
CREATE INDEX mandarin_gloss_term ON mandarin_gloss(term_key, ord);
CREATE INDEX mandarin_gloss_entry ON mandarin_gloss(entry_id);
