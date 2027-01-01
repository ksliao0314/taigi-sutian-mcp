/** 說明頁：數字與辭典文字要和資料一致，而且不載入任何外部資源。 */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { expect, inject, test } from 'vitest';
import { DAILY_LIMIT, USAGE_DAYS } from '../../src/account/accounts.ts';
import { CONTACT } from '../../src/account/pages.ts';
import { CHARS_PER_POINT } from '../../src/mcp/tool.ts';
import { openSqliteStore } from '../../src/store/sqlite.ts';

const read = (name: string) => readFileSync(join(dirname(inject('database')), 'site', name), 'utf8');
const page = read('index.html');
const privacy = read('privacy.html');
const english = read('en.html');
const privacyEnglish = read('privacy-en.html');

test('樣板都填好了，資料日期與筆數來自建置結果', () => {
  expect(page).not.toMatch(/\{\{|undefined|NaN/);
  const { data_version, tables } = inject('report');
  expect(page).toContain(`資料版本 ${data_version}`);
  expect(page).toContain(`${tables.entry?.toLocaleString('en-US')} 個詞目`);
  expect(page).toContain(`${tables.variant} 個常見借音寫法`);
  expect(english).not.toMatch(/\{\{|undefined|NaN/);
  expect(english).toContain(`Data version ${data_version}`);
  expect(english).toContain(`${tables.entry?.toLocaleString('en-US')} entries`);
  expect(english).toContain(`${tables.variant} common spellings`);
});

test('頁面上引用的辭典內容與官方資料逐字相同', async () => {
  const entries = await openSqliteStore(inject('database')).getEntries([1060, 5571, 5570]);
  const [mthang, literary, colloquial] = entries;
  expect(page).toContain(`>${mthang?.han}</b>`);
  expect(page).toContain(`>${mthang?.readings[0]?.tl}</i>`);
  expect(page).toContain(`<p>${mthang?.senses[0]?.definition}</p>`);
  // 英文版照放中文原文，不翻譯辭典的釋義（禁止改作）
  expect(english).toContain(`>${mthang?.han}</b><i lang="nan-Latn-TW">${mthang?.readings[0]?.tl}</i>`);
  expect(english).toContain(`<p lang="zh-Hant-TW">${mthang?.senses[0]?.definition}</p>`);
  for (const entry of [literary, colloquial])
    expect(english).toContain(`>${entry?.readings[0]?.tl}</span> in the`);
  expect([literary?.han, colloquial?.han].map((h) => h?.replace('【替】', ''))).toEqual(['食', '食']);
  expect([literary?.readings[0]?.register, colloquial?.readings[0]?.register]).toEqual(['文', '白']);
  expect(page).toContain(
    `「食」的文讀是 ${literary?.readings[0]?.tl}，白讀是 ${colloquial?.readings[0]?.tl}。`,
  );
});

test('沒有執行指令碼時，頁面上的連線網址就是正式網址', () => {
  const origin = /"PUBLIC_ORIGIN": "([^"]+)"/.exec(readFileSync('wrangler.jsonc', 'utf8'))?.[1];
  for (const text of [page, english]) {
    const shown = [...text.matchAll(/data-endpoint>([^<]+)</g)].map((m) => m[1]);
    expect(shown).toEqual(Array(3).fill(`${origin}/mcp`));
  }
});

test('分享預覽圖用正式網址，尺寸和標示的一致', () => {
  const origin = /"PUBLIC_ORIGIN": "([^"]+)"/.exec(readFileSync('wrangler.jsonc', 'utf8'))?.[1];
  const og = (name: string) => new RegExp(`<meta property="og:${name}" content="([^"]+)">`).exec(page)?.[1];
  expect(og('url')).toBe(`${origin}/`);
  expect(og('image')).toBe(`${origin}/share.png`);
  const image = readFileSync(join(dirname(inject('database')), 'site/share.png'));
  expect(image.toString('latin1', 1, 4)).toBe('PNG');
  expect([image.readUInt32BE(16), image.readUInt32BE(20)].map(String)).toEqual([
    og('image:width'),
    og('image:height'),
  ]);
});

test('標示著作權人與各來源的授權，不載入外部資源', () => {
  expect(page).toContain('著作權屬於教育部');
  expect(english).toContain('Copyright belongs to the Ministry of Education');
  for (const license of ['CC BY-ND 3.0 TW', 'CC0 1.0', 'CC BY-SA 4.0']) {
    expect(page).toContain(license);
    expect(english).toContain(license);
  }
  for (const text of [page, privacy, english, privacyEnglish, read('style.css')]) {
    expect(text).not.toMatch(/<(script|img|link|iframe)[^>]*\b(src|href)="(?!\/)/);
    expect(text).not.toMatch(/@import|url\(/);
  }
});

test('說明頁、隱私權說明與登入頁寫的內容和程式一致', () => {
  const limits = [...readFileSync('wrangler.jsonc', 'utf8').matchAll(/"limit": (\d+)/g)].map((m) => m[1]);
  expect(page).toContain(`每天 ${DAILY_LIMIT.toLocaleString('en-US')} 點，每分鐘 ${limits[1]} 點`);
  expect(page).toContain(`每滿 ${CHARS_PER_POINT.toLocaleString('en-US')} 字多算 1 點`);
  expect(privacy).toContain(`保存 ${USAGE_DAYS} 天。`);
  // 三處用同一個稱呼與信箱（docs/09-decisions.md D31）
  expect(privacy).toContain('本服務蒐集帳號資料只有一個目的');
  for (const text of [page, privacy, english, privacyEnglish]) expect(text).toContain(CONTACT);
  const signIn = readFileSync('src/account/pages.ts', 'utf8');
  expect(signIn).toContain('本服務會保存代表你 Google 帳號的代碼');

  expect(english).toContain(
    `${DAILY_LIMIT.toLocaleString('en-US')} points a day and ${limits[1]} points a minute`,
  );
  expect(english).toContain(`every ${CHARS_PER_POINT.toLocaleString('en-US')} characters`);
  expect(privacyEnglish).toContain(`Kept for ${USAGE_DAYS} days.`);
  // 登入頁只有中文，英文版說明按鈕是什麼意思，所以要和登入頁寫的一樣
  for (const button of ['用 Google 登入', '取消']) {
    expect(signIn).toContain(`>${button}</button>`);
    expect(english).toContain(`「${button}」`);
  }
});

test('英文版和中文版互相連結，隱私權說明的段落與日期也對得上', () => {
  expect(page).toContain('href="/en"');
  expect(privacy).toContain('href="/privacy-en"');
  expect(english).toContain('href="/privacy-en"');
  expect(privacyEnglish).toContain('href="/privacy"');
  // 中文版多一段或少一條時，英文版要跟著改
  for (const tag of ['<h2', '<dt>', '<dd>', '<li>', '<p>']) {
    expect(privacyEnglish.split(tag).length, tag).toBe(privacy.split(tag).length);
  }
  const [, year, month, day] = /(\d+) 年 (\d+) 月 (\d+) 日版/.exec(privacy) ?? [];
  const name = new Date(Number(year), Number(month) - 1).toLocaleString('en', { month: 'long' });
  expect(privacyEnglish).toContain(`Version of ${day} ${name} ${year}.`);
});

test('英文版列出全部工具', () => {
  const listed = [...english.matchAll(/<dt><code>(\w+)<\/code>/g)].map((m) => m[1]);
  const readme = [...readFileSync('README.md', 'utf8').matchAll(/^\| `(taigi_\w+)` \|/gm)].map((m) => m[1]);
  expect(listed).toEqual(readme);
});

test('贊助頁面的網址，說明頁、README 與 GitHub 的贊助按鈕一致', () => {
  const link = 'https://www.taiwandreamer.com.tw/sponsorship/';
  expect(readFileSync('.github/FUNDING.yml', 'utf8')).toBe(`custom: ["${link}"]\n`);
  expect(readFileSync('README.md', 'utf8')).toContain(`](${link})`);
  expect(page.split(`href="${link}"`)).toHaveLength(3);
});

test('網站圖示與網站地圖：檔案都在，頁面有標出來，網址是正式網址', () => {
  const origin = /"PUBLIC_ORIGIN": "([^"]+)"/.exec(readFileSync('wrangler.jsonc', 'utf8'))?.[1];
  const link = '<link rel="icon" href="/favicon.svg" type="image/svg+xml">';
  for (const text of [page, privacy, english, privacyEnglish, readFileSync('src/account/pages.ts', 'utf8')]) {
    expect(text).toContain(link);
  }
  expect(read('favicon.svg')).toContain('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">');
  expect(readFileSync(join(dirname(inject('database')), 'site/favicon.ico')).readUInt16LE(2)).toBe(1);
  const locations = [...read('sitemap.xml').matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  expect(locations).toEqual(['/', '/privacy', '/en', '/privacy-en'].map((path) => `${origin}${path}`));
  expect(read('robots.txt')).toBe(`Sitemap: ${origin}/sitemap.xml\n`);
});
