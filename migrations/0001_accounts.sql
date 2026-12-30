-- 帳號、用量與登入中的狀態（docs/11-accounts.md 第 3 節）。和辭典資料庫分開，更新辭典時不會動到這裡。
-- 日期一律是台灣時間的 YYYY-MM-DD。

CREATE TABLE account (
  code        TEXT PRIMARY KEY,            -- Google 帳號編號經過帶密鑰的雜湊，無法反推
  created     TEXT NOT NULL,               -- 第一次登入
  last_day    TEXT NOT NULL,               -- 最近一次登入或使用
  daily_limit INTEGER,                     -- 個別調整的每日上限；沒有則用預設值
  disabled    INTEGER NOT NULL DEFAULT 0,
  deleting    INTEGER NOT NULL DEFAULT 0   -- 使用者要求刪除，隔天清除
) STRICT, WITHOUT ROWID;

-- account 是空字串的那一列，是整個服務當天的合計
CREATE TABLE usage (
  account TEXT NOT NULL,
  day     TEXT NOT NULL,
  calls   INTEGER NOT NULL DEFAULT 0,
  points  INTEGER NOT NULL DEFAULT 0,
  refused INTEGER NOT NULL DEFAULT 0,      -- 因為超過每日上限而沒有回答的次數
  logins  INTEGER NOT NULL DEFAULT 0,      -- 登入與換發憑證的次數
  PRIMARY KEY (account, day)
) STRICT, WITHOUT ROWID;

CREATE INDEX usage_day ON usage (day);

-- 登記過的 AI 工具，以及登入到一半的狀態（已加密）。不屬於任何帳號
CREATE TABLE login_state (
  key     TEXT PRIMARY KEY,
  value   TEXT NOT NULL,
  expires INTEGER NOT NULL                 -- 1970 年起的秒數
) STRICT, WITHOUT ROWID;

-- 每分鐘有多少人開始登入，不分來源
CREATE TABLE login_rate (
  minute INTEGER PRIMARY KEY,
  count  INTEGER NOT NULL
) STRICT;
