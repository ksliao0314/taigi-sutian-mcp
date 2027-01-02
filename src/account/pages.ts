/**
 * 登入與帳號頁面的 HTML，依瀏覽器的語言顯示中文或英文。樣式與說明頁共用 site/style.css。
 * 唯一的指令碼是 ONCE：擋下連按兩次。沒有執行它也能登入。
 */
import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { HTTPS_ONLY } from '../pages.ts';
import type { Account } from './accounts.ts';
import { taiwanDay } from './accounts.ts';

/** 聯絡方式，要和 site/privacy.html 一致 */
// email_off：請 Cloudflare 不要改寫信箱，理由見 site/index.html
export const CONTACT =
  '<!--email_off--><a href="mailto:liao@taiwandreamer.com.tw">liao@taiwandreamer.com.tw</a><!--/email_off-->';

export type Language = 'zh' | 'en';

/** 瀏覽器列出的語言裡有中文就用中文。沒有說明語言的（多半是程式）也用中文 */
export function languageOf(request: Request): Language {
  const wanted = request.headers.get('Accept-Language') ?? '';
  return wanted === '' || /(?:^|,)\s*(?:zh|nan|yue|hak|\*)/i.test(wanted) ? 'zh' : 'en';
}

/** 同一張表單只送一次：同意頁只能用一次，連按兩下的第二次會變成「已經過期」。按上一頁回來時重新算 */
const ONCE =
  "let sent=false;addEventListener('submit',(e)=>{if(sent)e.preventDefault();sent=true});addEventListener('pageshow',()=>{sent=false})";
/** 上面那段文字的 SHA-256。只放行這一段，別的指令碼一律不執行（tests/worker/login.test.ts 會核對） */
export const ONCE_HASH = 'sha256-QWgCvE7A4ExG86vdzr7nHQuMRe7XPkB+I+TumduLJR0=';

export function page(
  title: string,
  body: string,
  status = 200,
  headers = new Headers(),
  language: Language = 'zh',
): Response {
  const en = language === 'en';
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store, no-transform');
  headers.set('Vary', 'Accept-Language');
  // 沒有設 form-action：瀏覽器會連送出後的轉址一起檢查，登入就到不了 Google 和 AI 工具
  headers.set(
    'Content-Security-Policy',
    `default-src 'none'; script-src '${ONCE_HASH}'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'`,
  );
  headers.set('Strict-Transport-Security', HTTPS_ONLY);
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'same-origin');
  const html = `<!doctype html>
<html lang="${en ? 'en' : 'zh-Hant-TW'}">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${safe(title)}${en ? ' | Taigi Dictionary' : '｜台語正字查詢'}</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main>
<h1>${safe(title)}</h1>
${body}
</main>
<footer><p class="soft">${
    en
      ? '<a href="/en">How to use</a> · <a href="/privacy-en">Privacy</a>'
      : '<a href="/">使用說明</a>　<a href="/privacy">隱私權說明</a>'
  }</p></footer>
<script>${ONCE}</script>
</body>
</html>
`;
  return new Response(html, { status, headers });
}

/** 名稱與網域都來自 AI 工具自己提供的資料，一律跳脫後才放進頁面 */
export function consentPage(
  details: ConsentDescription,
  handle: string,
  headers: Headers,
  language: Language,
): Response {
  const domain = safe(details.clientDomain ?? '');
  const host = safe(details.redirectHost);
  const buttons = (approve: string, deny: string) => `<form method="post">
<input type="hidden" name="handle" value="${safe(handle)}">
<div class="actions">
<button name="decision" value="approve">${approve}</button>
<button name="decision" value="deny" class="plain">${deny}</button>
</div>
</form>`;
  if (language === 'en') {
    const publisher = domain
      ? `This tool is provided by <b>${domain}</b>.`
      : 'The tool chose this name itself; it has not been verified.';
    const loopback =
      '<p class="warn"><b>The result goes to a program on your computer.</b> Continue only if you just started signing in from that program.</p>';
    return page(
      `Let “${details.clientName}” use Taigi Dictionary?`,
      `<p class="lead">${publisher} After signing in you return to <b>${host}</b>.</p>
${details.redirectIsLoopback ? loopback : ''}
${buttons('Sign in with Google', 'Cancel')}
<h2>What is stored</h2>
<p>To prevent abuse, this service stores a code that stands for your Google account and how many times you use it each day.</p>
<p>It does not store your email address or name, the words you look up, or the text you send for checking. Google's page says your email address will be shared; that is the minimum Google allows, and this service neither uses nor stores it.</p>
<p>You can see your usage or delete all your data on the <a href="/account">account page</a> at any time. See <a href="/privacy-en">Privacy</a> for the rest.</p>`,
      200,
      headers,
      language,
    );
  }
  const publisher = domain ? `這個工具由 <b>${domain}</b> 提供。` : '這個名稱是工具自己填的，沒有經過查證。';
  const loopback =
    '<p class="warn"><b>登入結果會交給你電腦上的程式。</b>只有剛才是你自己從那個程式開始登入，才繼續。</p>';
  return page(
    `讓「${details.clientName}」使用台語正字查詢？`,
    `<p class="lead">${publisher}登入之後會回到 <b>${host}</b>。</p>
${details.redirectIsLoopback ? loopback : ''}
${buttons('用 Google 登入', '取消')}
<h2>會保存什麼</h2>
<p>為了防止濫用，本服務會保存代表你 Google 帳號的代碼，以及你每天使用的次數。</p>
<p>不保存電子郵件和姓名，也不保存你查的詞和送來檢查的文字。Google 的畫面會說要提供電子郵件，那是 Google 規定的最低項目，本服務收到後不使用、不保存。</p>
<p>你可以隨時到<a href="/account">帳號頁</a>看用量，或刪除全部資料。其他事項見<a href="/privacy">隱私權說明</a>。</p>`,
    200,
    headers,
    language,
  );
}

/** 登入沒有完成的原因。code 是 AI 工具送來的要求哪裡不對 */
const FAILURES = {
  busy: [
    '現在登入的人太多，請等一分鐘再試。',
    'Too many people are signing in right now. Please try again in a minute.',
  ],
  incomplete: ['送出的內容不完整。', 'The form was incomplete.'],
  undecided: ['沒有收到你按的是哪一個按鈕。', 'The browser did not say which button you pressed.'],
  too_many: [
    '這個 Google 帳號今天登入太多次了，請明天再試。',
    'This Google account has signed in too many times today. Please try again tomorrow.',
  ],
  bad_request: ['AI 工具送來的連線要求有問題', 'The request from your AI tool has a problem'],
  expired: [
    '這個登入頁已經過期、用過，或是連線要求不完整。',
    'This sign-in page has expired or was already used, or the request was incomplete.',
  ],
  unknown_client: [
    '暫時無法確認這個 AI 工具的身分。',
    'The identity of this AI tool cannot be confirmed right now.',
  ],
  google: ['Google 沒有確認你的身分。', 'Google did not confirm who you are.'],
  error: ['伺服器發生內部錯誤，請稍後再試。', 'Something went wrong on the server. Please try again later.'],
} as const;

export function loginFailedPage(
  reason: keyof typeof FAILURES,
  status: number,
  language: Language,
  { headers, code }: { headers?: Headers; code?: string } = {},
): Response {
  const [zh, en] = FAILURES[reason];
  return language === 'en'
    ? page(
        'Sign-in was not completed',
        `<p class="lead">${en}${code ? ` (${safe(code)}).` : ''}</p>\n<p>Go back to your AI tool and connect again.</p>`,
        status,
        headers,
        language,
      )
    : page(
        '登入沒有完成',
        `<p class="lead">${zh}${code ? `（${safe(code)}）。` : ''}</p>\n<p>請回到你的 AI 工具，重新連線一次。</p>`,
        status,
        headers,
      );
}

export function disabledPage(code: string, headers: Headers, language: Language): Response {
  return language === 'en'
    ? page(
        'This account is suspended',
        `<p class="lead">This Google account cannot use Taigi Dictionary.</p>
<p>If you have questions, write to ${CONTACT} with your account code, <code>${safe(code)}</code>.</p>`,
        403,
        headers,
        language,
      )
    : page(
        '這個帳號已經停用',
        `<p class="lead">這個 Google 帳號不能使用台語正字查詢。</p>
<p>如有疑問，請寄信到 ${CONTACT}，附上帳號代碼 <code>${safe(code)}</code>。</p>`,
        403,
        headers,
      );
}

const SIGN_IN = {
  start: [
    '用你連接 AI 工具時的 Google 帳號登入，就能看用量或刪除資料。',
    'Sign in with the Google account you used for your AI tool to see your usage or delete your data.',
  ],
  expired: ['登入已經過期，請再登入一次。', 'The sign-in has expired. Please sign in again.'],
  google: [
    'Google 沒有確認你的身分，請再登入一次。',
    'Google did not confirm who you are. Please sign in again.',
  ],
  busy: FAILURES.busy,
} as const;

export function signInPage(language: Language, message: keyof typeof SIGN_IN = 'start'): Response {
  const en = language === 'en';
  return page(
    en ? 'Your account' : '你的帳號',
    `<p class="lead">${SIGN_IN[message][en ? 1 : 0]}</p>
<form method="post" class="actions"><button name="action" value="sign-in">${en ? 'Sign in with Google' : '用 Google 登入'}</button></form>`,
    message === 'busy' ? 429 : 200,
    new Headers(),
    language,
  );
}

/** 帳號頁送來的要求不是這個頁面送的，或內容不完整 */
export function reopenPage(status: number, language: Language): Response {
  return language === 'en'
    ? page('Cannot continue', '<p>Please open the account page again.</p>', status, new Headers(), language)
    : page('無法處理', '<p>請重新開啟帳號頁。</p>', status);
}

export function accountPage(account: Account | null, language: Language): Response {
  const en = language === 'en';
  const title = en ? 'Your account' : '你的帳號';
  const show = (body: string) => page(title, body, 200, new Headers(), language);
  const signOut = `<button name="action" value="sign-out" class="plain">${en ? 'Sign out of this page' : '登出這個頁面'}</button>`;
  if (!account) {
    return show(
      `<p class="lead">${en ? 'There is no data for this Google account.' : '這個 Google 帳號沒有任何資料。'}</p>
<p>${en ? 'If you have not connected an AI tool yet, see <a href="/en#connect">how to connect</a>.' : '還沒連接 AI 工具的話，做法在<a href="/#connect">使用說明</a>。'}</p>
<form method="post" class="actions">${signOut}</form>`,
    );
  }
  const today = number(account.usage.find((row) => row.day === taiwanDay())?.points ?? 0);
  const limit = number(account.limit);
  const code = `<code>${safe(account.code)}</code>`;
  const rows = account.usage
    .map(
      ({ day, calls, points, refused, logins }) =>
        `<tr><td>${day.slice(5)}</td>${[calls, points, refused, logins].map((n) => `<td>${number(n)}</td>`).join('')}</tr>`,
    )
    .join('\n');
  const heads = en
    ? ['Date', 'Uses', 'Points', 'Refused', 'Sign-ins']
    : ['日期', '次數', '點數', '超過上限', '登入'];
  const table = `<div class="table"><table>
<thead><tr>${heads.map((head) => `<th>${head}</th>`).join('')}</tr></thead>
<tbody>
${rows}
</tbody>
</table></div>
<p class="soft">${
    en
      ? '“Sign-ins” also counts the times your AI tools renew their sign-in on their own.'
      : '「登入」也包含 AI 工具自動換發憑證的次數。'
  }</p>`;
  const form = (heading: string, explained: string, button: string) => `<form method="post">
<h2>${heading}</h2>
<p>${explained}</p>
<div class="actions">
<button name="action" value="delete" class="danger">${button}</button>
${signOut}
</div>
</form>`;
  if (en) {
    return show(
      `${account.disabled ? `<p class="warn"><b>This account is suspended.</b> If you have questions, write to ${CONTACT} with the account code below.</p>` : ''}
<p class="lead">You have used ${today} points today. The daily limit is ${limit} points.</p>
${account.busy ? '<p class="warn"><b>The whole service is unusually busy today, so every account has a lower limit for now.</b> It returns to normal at midnight, Taiwan time.</p>' : ''}
<p>Each call from an AI tool costs 1 point, plus 1 point for every 6,000 characters of text sent. The count starts again at midnight, Taiwan time.</p>
<p>If you need a higher limit, write to ${CONTACT} with your account code, ${code}.</p>
<p>First sign-in: ${account.created}. Latest use: ${account.lastDay}.</p>
<h2>Last 90 days</h2>
${rows ? table : '<p>Nothing yet.</p>'}
${form('Delete your data', "This deletes your account code and all usage counts, and signs out every AI tool. Today's count is removed tomorrow, so that deleting cannot be used to get around the limit.", 'Delete my data')}`,
    );
  }
  return show(
    `${account.disabled ? `<p class="warn"><b>這個帳號已經停用。</b>如有疑問，請寄信到 ${CONTACT}，附上下面的帳號代碼。</p>` : ''}
<p class="lead">今天用了 ${today} 點，每天的上限是 ${limit} 點。</p>
${account.busy ? '<p class="warn"><b>今天整個服務的用量特別大，每個帳號的上限暫時調低。</b>台灣時間午夜恢復。</p>' : ''}
<p>AI 工具每查一次算 1 點，送出的文字每滿 6,000 字多算 1 點。台灣時間午夜重新計算。</p>
<p>上限不夠用，請寄信到 ${CONTACT}，附上帳號代碼 ${code}。</p>
<p>第一次登入是 ${account.created}，最近一次使用是 ${account.lastDay}。</p>
<h2>最近 90 天</h2>
${rows ? table : '<p>還沒有使用紀錄。</p>'}
${form('刪除資料', '會刪除帳號代碼和全部的使用次數，並且登出所有 AI 工具。今天的次數要到明天才會清除，以免有人用刪除的方式繞過上限。', '刪除我的資料')}`,
  );
}

export function deletedPage(headers: Headers, language: Language): Response {
  return language === 'en'
    ? page(
        'Your data has been deleted',
        `<p class="lead">All AI tools are signed out. Today's usage count will be removed tomorrow.</p>
<p>To use the service again, sign in from your AI tool.</p>`,
        200,
        headers,
        language,
      )
    : page(
        '資料已經刪除',
        `<p class="lead">所有 AI 工具都已登出。今天的使用次數會在明天清除。</p>
<p>之後想再使用，從 AI 工具重新登入就可以。</p>`,
        200,
        headers,
      );
}

function number(value: number): string {
  return value.toLocaleString('en-US');
}

function safe(text: string): string {
  return text.replace(/[&<>"']/g, (char) => `&#${char.charCodeAt(0)};`);
}
