/** 帳號、每日用量與登入次數。只有帳號代碼、日期、次數，沒有查詢內容，也沒有電子郵件（docs/11-accounts.md 第 3 節）。 */
import type { Admission, Refusal } from '../mcp/tool.ts';
import type { D1Database } from '../store/d1.ts';
import type { SqlValue } from '../store/sql-store.ts';

export const DAILY_LIMIT = 5_000;
/**
 * 整個服務今天的總點數到了左邊的數字，每個帳號當天的上限就降為右邊的數字（docs/09-decisions.md D32）。
 * 有人用很多帳號灌量時，費用不會失控，一般人（一天幾十點）仍然能用。個別調整過上限的帳號不受影響。
 */
export const BUSY_LIMITS = [
  { total: 100_000, limit: 100 },
  { total: 50_000, limit: 500 },
];
/** 每個帳號每天登入與換發憑證的次數。每個 AI 工具每小時換發一次，正常不會超過幾十次 */
export const DAILY_LOGINS = 200;
/**
 * 整個服務每分鐘能做幾次，不分來源：開始登入、登記工具、不認識的工具換發憑證。
 * 分開算，灌其中一種不會害別人不能做另外兩種。都是沒登入就能造成的資料庫寫入（docs/11-accounts.md 第 4 節）
 */
export const PER_MINUTE = { login: 150, register: 50, token: 50 } as const;
export type PublicStep = keyof typeof PER_MINUTE;
/** login_rate 的鍵：分鐘數，加上每一種步驟各自的位移。分鐘數要到西元 3871 年才會超過 */
const STEP_OFFSET: Record<PublicStep, number> = { login: 0, register: 1e9, token: 2e9 };
/** 使用者在 /account 看得到的天數，也是用量保存的天數 */
export const USAGE_DAYS = 90;
const ACCOUNT_DAYS = 365;
/** 擋下之後，這段時間內不再查資料庫；解除停用或調高上限後，最慢這麼久生效 */
const REFUSAL_TTL = 60_000;
/** 記憶體裡最多記幾個被擋下的帳號，滿了就整份重來 */
const MAX_REMEMBERED = 1_000;
/** 資料庫超過這個時間沒有回應，就當成不能用 */
const TIMEOUT = 3_000;
const MINUTE = 60_000;

/** 整個服務的合計記在這個「帳號」底下 */
const EVERYONE = '';
/** 帳號 ?1 在 ?2 這天的上限 */
const LIMIT = `coalesce((SELECT daily_limit FROM account WHERE code = ?1), CASE
  ${BUSY_LIMITS.map(({ total, limit }) => `WHEN (SELECT points FROM usage WHERE account = '${EVERYONE}' AND day = ?2) >= ${total} THEN ${limit}`).join('\n  ')}
  ELSE ${DAILY_LIMIT} END)`;
const DISABLED = 'coalesce((SELECT disabled FROM account WHERE code = ?1), 0)';

export interface Usage {
  day: string;
  calls: number;
  points: number;
  refused: number;
  /** 登入與換發憑證的次數 */
  logins: number;
}

export interface Account {
  code: string;
  /** 第一次登入、最近一次使用的日期 */
  created: string;
  lastDay: string;
  limit: number;
  /** 整個服務用量特別大，上限暫時調低 */
  busy: boolean;
  disabled: boolean;
  usage: Usage[];
}

/** 台灣時間的日期；offset 是往前或往後幾天 */
export function taiwanDay(offset = 0): string {
  return new Date(Date.now() + (offset * 24 + 8) * 3_600_000).toISOString().slice(0, 10);
}

export class Accounts {
  readonly #db: D1Database;
  readonly #refusals = new Map<string, { until: number; refusal: Refusal }>();
  /** 登入與換發憑證的次數已滿的帳號，什麼時候再查一次資料庫 */
  readonly #fullLogins = new Map<string, { day: string; until: number }>();
  /** 每一種步驟已經額滿的那一分鐘 */
  readonly #fullMinute = new Map<PublicStep, number>();

  constructor(db: D1Database) {
    this.#db = db;
  }

  /**
   * 有人要開始登入、登記新的 AI 工具，或用不認識的工具換發憑證。還不知道是誰，所以只能算整個服務的次數；
   * 已經登入的人不受影響。
   */
  async take(step: PublicStep): Promise<boolean> {
    const minute = Math.floor(Date.now() / MINUTE);
    if (this.#fullMinute.get(step) === minute) return false;
    const [rows] = await this.#run([
      `INSERT INTO login_rate (minute, count) VALUES (?, 1)
       ON CONFLICT DO UPDATE SET count = count + 1 RETURNING count`,
      [minute + STEP_OFFSET[step]],
    ]);
    if (Number(rows?.[0]?.count) <= PER_MINUTE[step]) return true;
    this.#fullMinute.set(step, minute);
    return false;
  }

  /** Google 確認身分之後呼叫 */
  async signIn(code: string): Promise<'ok' | 'disabled' | 'too_many'> {
    if (!(await this.countLogin(code))) return 'too_many';
    const today = taiwanDay();
    const [rows] = await this.#run([
      `INSERT INTO account (code, created, last_day) VALUES (?1, ?2, ?2)
       ON CONFLICT DO UPDATE SET last_day = excluded.last_day, deleting = 0,
         created = iif(deleting = 1, excluded.created, created) RETURNING disabled`,
      [code, today],
    ]);
    return rows?.[0]?.disabled === 0 ? 'ok' : 'disabled';
  }

  /** 記一次登入或換發憑證，回傳能不能繼續。每次都要寫 KV，不能讓一個帳號無限次地換 */
  async countLogin(code: string): Promise<boolean> {
    // 已經滿了的，一分鐘內不再寫資料庫；換日就重新計算
    const today = taiwanDay();
    const full = this.#fullLogins.get(code);
    if (full?.day === today && full.until > Date.now()) return false;
    this.#fullLogins.delete(code);
    const [rows] = await this.#run([
      `INSERT INTO usage (account, day, logins) VALUES (?, ?, 1)
       ON CONFLICT DO UPDATE SET logins = logins + 1 RETURNING logins`,
      [code, today],
    ]);
    if (Number(rows?.[0]?.logins) <= DAILY_LOGINS) return true;
    if (this.#fullLogins.size >= MAX_REMEMBERED) this.#fullLogins.clear();
    this.#fullLogins.set(code, { day: today, until: Date.now() + REFUSAL_TTL });
    return false;
  }

  /** 帳號還在、也沒有要刪除。刪除前一刻才連上的工具，刪除時可能漏掉，所以換發憑證時再看一次 */
  async exists(code: string): Promise<boolean> {
    const [rows] = await this.#run(['SELECT 1 FROM account WHERE code = ? AND deleting = 0', [code]]);
    return rows?.length === 1;
  }

  /**
   * 記一次用量，回傳能不能用。寫入資料庫的結果用 confirmed 事後告知，工具可以同時先跑，
   * 一般人不必多等；已經超過上限的帳號則由記憶體裡的紀錄直接擋下，不會白跑。
   */
  admit(code: string, points: number, origin: string): Admission {
    const known = this.#refusals.get(code);
    if (known && known.until > Date.now()) return { refusal: known.refusal };
    this.#refusals.delete(code);
    // 限流是為了防濫用，帳號資料庫不能用時不該讓一般人因此查不了詞
    const recorded = this.#record(code, points, origin).catch((error: unknown) => {
      console.error(`accounts: ${error instanceof Error ? error.name : 'unknown error'}`);
      return null;
    });
    let timer: ReturnType<typeof setTimeout>;
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(resolve, TIMEOUT, null);
    });
    return { confirmed: Promise.race([recorded, timeout]).finally(() => clearTimeout(timer)) };
  }

  async #record(code: string, points: number, origin: string): Promise<Refusal | null> {
    const today = taiwanDay();
    const [used, , rows] = await this.#run(
      [
        `INSERT INTO usage (account, day, calls, points) VALUES (?1, ?2, 1, ?3)
         ON CONFLICT DO UPDATE SET calls = calls + 1, points = points + excluded.points,
           refused = refused + (points + excluded.points > ${LIMIT})
         RETURNING points`,
        [code, today, points],
      ],
      ['UPDATE account SET last_day = ?2 WHERE code = ?1 AND last_day <> ?2', [code, today]],
      [
        `SELECT ${LIMIT} AS "limit", ${DISABLED} AS disabled,
           (SELECT daily_limit FROM account WHERE code = ?1) IS NULL AS usual`,
        [code, today],
      ],
      // 被擋下的不算進整個服務的合計，一個帳號灌再多也不會害到別人
      [
        `INSERT INTO usage (account, day, calls, points) SELECT '${EVERYONE}', ?2, 1, ?3
           WHERE NOT ${DISABLED} AND (SELECT points FROM usage WHERE account = ?1 AND day = ?2) <= ${LIMIT}
         ON CONFLICT DO UPDATE SET calls = calls + 1, points = points + excluded.points`,
        [code, today, points],
      ],
    );
    const { limit, disabled, usual } = rows?.[0] ?? {};
    let refusal: Refusal;
    if (disabled === 1) {
      refusal = {
        reason: 'disabled',
        message: `這個帳號已經停用。如有疑問，請到 ${origin}/account 查看帳號代碼並來信。`,
      };
    } else if (Number(used?.[0]?.points) <= Number(limit)) return null;
    else if (usual === 1 && limit !== DAILY_LIMIT) {
      refusal = {
        reason: 'busy',
        message: `今天整個服務的用量特別大，每個帳號的上限暫時降為 ${format(limit)} 點，這個帳號已經用完。台灣時間午夜恢復。`,
      };
    } else {
      refusal = {
        reason: 'day',
        message: `這個帳號今天的用量已經到上限（${format(limit)} 點），台灣時間午夜重新計算。需要更高的上限，請到 ${origin}/account 查看帳號代碼並來信。`,
      };
    }
    if (this.#refusals.size >= MAX_REMEMBERED) this.#refusals.clear();
    this.#refusals.set(code, { until: Date.now() + REFUSAL_TTL, refusal });
    return refusal;
  }

  async get(code: string): Promise<Account | null> {
    const [accounts, usage] = await this.#run(
      [
        `SELECT ${LIMIT} AS "limit", daily_limit IS NULL AS usual, disabled, created, last_day
           FROM account WHERE code = ?1`,
        [code, taiwanDay()],
      ],
      ['SELECT day, calls, points, refused, logins FROM usage WHERE account = ? ORDER BY day DESC', [code]],
    );
    const account = accounts?.[0];
    if (!account) return null;
    const limit = Number(account.limit);
    return {
      code,
      created: String(account.created),
      lastDay: String(account.last_day),
      limit,
      busy: account.usual === 1 && limit !== DAILY_LIMIT,
      disabled: account.disabled === 1,
      usage: usage as unknown as Usage[],
    };
  }

  /**
   * 使用者要求刪除。當天的用量留到隔天才清除，否則刪除再登入就能繞過每日上限；
   * 被停用或調低上限的帳號，會保留代碼與這項註記，其他資料一樣刪除。
   */
  async delete(code: string): Promise<void> {
    await this.#run(
      ['DELETE FROM usage WHERE account = ? AND day < ?', [code, taiwanDay()]],
      ['UPDATE account SET deleting = 1 WHERE code = ?', [code]],
    );
  }

  /** 每小時執行一次：清除過期的登入狀態。和帳號資料分開，被灌到清不完時才不會連累刪除帳號 */
  async purgeLogins(): Promise<void> {
    await this.#run(
      ['DELETE FROM login_state WHERE expires < ?', [Math.floor(Date.now() / 1000)]],
      ['DELETE FROM login_rate WHERE minute % 1000000000 < ?', [Math.floor(Date.now() / MINUTE)]],
    );
  }

  /** 每天執行一次：清除要求刪除的帳號、過期的用量、很久沒使用的帳號 */
  async purge(): Promise<void> {
    const today = taiwanDay();
    await this.#run(
      ['DELETE FROM usage WHERE day < ?', [taiwanDay(-USAGE_DAYS)]],
      [
        'DELETE FROM usage WHERE day < ? AND account IN (SELECT code FROM account WHERE deleting = 1)',
        [today],
      ],
      [
        `DELETE FROM account WHERE deleting = 1 AND last_day < ?1
           AND disabled = 0 AND coalesce(daily_limit, ?2) >= ?2`,
        [today, DAILY_LIMIT],
      ],
      ['DELETE FROM account WHERE last_day < ?', [taiwanDay(-ACCOUNT_DAYS)]],
    );
  }

  /** 健康檢查用：資料表在不在、讀不讀得到，每天的清除有沒有照做。最多讀兩列 */
  async ping(): Promise<void> {
    const [, overdue] = await this.#run(
      ['SELECT 1 FROM account LIMIT 1', []],
      ['SELECT 1 FROM usage WHERE day < ? LIMIT 1', [taiwanDay(-USAGE_DAYS - 2)]],
    );
    if (overdue?.length) throw new Error('purge overdue');
  }

  async #run(...statements: [sql: string, params: SqlValue[]][]) {
    const results = await this.#db.batch(
      statements.map(([sql, params]) => this.#db.prepare(sql).bind(...params)),
    );
    return results.map((result) => result.results);
  }
}

function format(value: SqlValue | undefined): string {
  return Number(value).toLocaleString('en-US');
}
