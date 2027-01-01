/** 登入與帳號頁面的 HTML。樣式與說明頁共用 site/style.css，沒有指令碼。 */
import type { ConsentDescription } from '@cloudflare/workers-oauth-provider';
import { HTTPS_ONLY } from '../pages.ts';
import type { Account } from './accounts.ts';
import { taiwanDay } from './accounts.ts';

/** 聯絡方式，要和 site/privacy.html 一致 */
// email_off：請 Cloudflare 不要改寫信箱，理由見 site/index.html
export const CONTACT =
  '<!--email_off--><a href="mailto:liao@taiwandreamer.com.tw">liao@taiwandreamer.com.tw</a><!--/email_off-->';

export function page(title: string, body: string, status = 200, headers = new Headers()): Response {
  headers.set('Content-Type', 'text/html; charset=utf-8');
  headers.set('Cache-Control', 'no-store, no-transform');
  // 沒有設 form-action：瀏覽器會連送出後的轉址一起檢查，登入就到不了 Google 和 AI 工具
  headers.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'self'; img-src 'self'; base-uri 'none'; frame-ancestors 'none'",
  );
  headers.set('Strict-Transport-Security', HTTPS_ONLY);
  headers.set('X-Frame-Options', 'DENY');
  headers.set('X-Content-Type-Options', 'nosniff');
  headers.set('Referrer-Policy', 'same-origin');
  const html = `<!doctype html>
<html lang="zh-Hant-TW">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<meta name="color-scheme" content="light dark">
<title>${safe(title)}｜台語正字查詢</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="icon" href="/favicon.ico" sizes="48x48">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<main>
<h1>${safe(title)}</h1>
${body}
</main>
<footer><p class="soft"><a href="/">使用說明</a>　<a href="/privacy">隱私權說明</a></p></footer>
</body>
</html>
`;
  return new Response(html, { status, headers });
}

/** 名稱與網域都來自 AI 工具自己提供的資料，一律跳脫後才放進頁面 */
export function consentPage(details: ConsentDescription, handle: string, headers: Headers): Response {
  const publisher = details.clientDomain
    ? `這個工具由 <b>${safe(details.clientDomain)}</b> 提供。`
    : '這個名稱是工具自己填的，沒有經過查證。';
  const loopback =
    '<p class="warn"><b>登入結果會交給你電腦上的程式。</b>只有剛才是你自己從那個程式開始登入，才繼續。</p>';
  return page(
    `讓「${details.clientName}」使用台語正字查詢？`,
    `<p class="lead">${publisher}登入之後會回到 <b>${safe(details.redirectHost)}</b>。</p>
${details.redirectIsLoopback ? loopback : ''}
<form method="post">
<input type="hidden" name="handle" value="${safe(handle)}">
<div class="actions">
<button name="decision" value="approve">用 Google 登入</button>
<button name="decision" value="deny" class="plain">取消</button>
</div>
</form>
<h2>會保存什麼</h2>
<p>為了防止濫用，本服務會保存代表你 Google 帳號的代碼，以及你每天使用的次數。</p>
<p>不保存電子郵件和姓名，也不保存你查的詞和送來檢查的文字。Google 的畫面會說要提供電子郵件，那是 Google 規定的最低項目，本服務收到後不使用、不保存。</p>
<p>你可以隨時到<a href="/account">帳號頁</a>看用量，或刪除全部資料。其他事項見<a href="/privacy">隱私權說明</a>。</p>`,
    200,
    headers,
  );
}

export function loginFailedPage(reason: string, status: number, headers?: Headers): Response {
  return page(
    '登入沒有完成',
    `<p class="lead">${safe(reason)}</p>\n<p>請回到你的 AI 工具，重新連線一次。</p>`,
    status,
    headers,
  );
}

export function disabledPage(code: string, headers: Headers): Response {
  return page(
    '這個帳號已經停用',
    `<p class="lead">這個 Google 帳號不能使用台語正字查詢。</p>
<p>如有疑問，請寄信到 ${CONTACT}，附上帳號代碼 <code>${safe(code)}</code>。</p>`,
    403,
    headers,
  );
}

export function signInPage(
  message = '用你連接 AI 工具時的 Google 帳號登入，就能看用量或刪除資料。',
): Response {
  return page(
    '你的帳號',
    `<p class="lead">${safe(message)}</p>
<form method="post" class="actions"><button name="action" value="sign-in">用 Google 登入</button></form>`,
  );
}

export function accountPage(account: Account | null): Response {
  const signOut = '<button name="action" value="sign-out" class="plain">登出這個頁面</button>';
  if (!account) {
    return page(
      '你的帳號',
      `<p class="lead">這個 Google 帳號沒有任何資料。</p>
<p>還沒連接 AI 工具的話，做法在<a href="/#connect">使用說明</a>。</p>
<form method="post" class="actions">${signOut}</form>`,
    );
  }
  const today = account.usage.find((row) => row.day === taiwanDay())?.points ?? 0;
  const rows = account.usage
    .map(
      ({ day, calls, points, refused }) =>
        `<tr><td>${day}</td><td>${number(calls)}</td><td>${number(points)}</td><td>${number(refused)}</td></tr>`,
    )
    .join('\n');
  const table = `<div class="table"><table>
<thead><tr><th>日期</th><th>使用次數</th><th>點數</th><th>超過上限</th></tr></thead>
<tbody>
${rows}
</tbody>
</table></div>`;
  return page(
    '你的帳號',
    `${account.disabled ? `<p class="warn"><b>這個帳號已經停用。</b>如有疑問，請寄信到 ${CONTACT}，附上下面的帳號代碼。</p>` : ''}
<p class="lead">今天用了 ${number(today)} 點，每天的上限是 ${number(account.limit)} 點。</p>
${account.busy ? '<p class="warn"><b>今天整個服務的用量特別大，每個帳號的上限暫時調低。</b>台灣時間午夜恢復。</p>' : ''}
<p>AI 工具每查一次算 1 點，送出的文字每滿 6,000 字多算 1 點。台灣時間午夜重新計算。</p>
<p>上限不夠用，請寄信到 ${CONTACT}，附上帳號代碼 <code>${safe(account.code)}</code>。</p>
<h2>最近 90 天</h2>
${rows ? table : '<p>還沒有使用紀錄。</p>'}
<form method="post">
<h2>刪除資料</h2>
<p>會刪除帳號代碼和全部的使用次數，並且登出所有 AI 工具。今天的次數要到明天才會清除，以免有人用刪除的方式繞過上限。</p>
<div class="actions">
<button name="action" value="delete" class="danger">刪除我的資料</button>
${signOut}
</div>
</form>`,
  );
}

export function deletedPage(headers: Headers): Response {
  return page(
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
