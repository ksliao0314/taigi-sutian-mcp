import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { INSTRUCTIONS, SERVER_INFO } from '../../src/mcp/server.ts';
import { convertTool } from '../../src/mcp/tools/convert.ts';
import { lookupTool } from '../../src/mcp/tools/lookup.ts';
import { searchTool } from '../../src/mcp/tools/search.ts';
import { soundMatchTool } from '../../src/mcp/tools/sound-match.ts';

function* sourceFiles(dir: string): Generator<string> {
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* sourceFiles(path);
    else if (path.endsWith('.ts')) yield path;
  }
}

test('core 不依賴任何平台或輸入輸出模組', () => {
  for (const file of sourceFiles('src/core')) {
    const text = readFileSync(file, 'utf8');
    expect(text, file).not.toMatch(/from ['"](node:|cloudflare:|\.\.\/store|\.\.\/mcp)/);
  }
});

test('只有登入流程會對外連線，而且只連到 Google', () => {
  const login = 'src/account/google.ts';
  for (const file of sourceFiles('src')) {
    const text = readFileSync(file, 'utf8');
    // 前面有點、async 或左大括號的，是方法的宣告或呼叫，不是對外連線
    const outbound = /(?<!\.|async |\{ )\bfetch\s*\(|globalThis|node:https?['"]|WebSocket|XMLHttpRequest/g;
    if (file === login) {
      expect(text.match(outbound)).toHaveLength(1);
      expect(text).toContain("const TOKEN_URL = 'https://oauth2.googleapis.com/token'");
      expect(text).toContain('fetch(env.GOOGLE_TOKEN_URL ?? TOKEN_URL,');
    } else expect(text, file).not.toMatch(outbound);
  }
  // 換掉 Google 的網址只給測試用，正式設定不可以有
  expect(readFileSync('wrangler.jsonc', 'utf8')).not.toContain('GOOGLE_TOKEN_URL');
});

test('文字檔都是完整的 UTF-8，沒有存壞的字', () => {
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const folders = ['docs', 'site', 'skills', 'src', 'scripts', 'tests', 'reference', '.github'];
  const files = folders.flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' }).map((name) => join(dir, name)),
  );
  for (const file of [...files, ...readdirSync('.')]) {
    if (!/\.(md|ts|py|jsonl?|jsonc|html|css|csv|txt|srt|sh|yml)$/.test(file)) continue;
    const text = () => decoder.decode(readFileSync(file));
    expect(text, file).not.toThrow();
    expect(text(), file).not.toContain('\uFFFD');
  }
});

test('規格裡的使用說明與工具說明，和程式送出去的相同', () => {
  const spec = readFileSync('docs/05-tools.md', 'utf8');
  expect(spec).toContain(`\`\`\`\n${INSTRUCTIONS}\n\`\`\``);
  // 整段檢查的說明很長，規格只列重點
  for (const tool of [lookupTool, searchTool, soundMatchTool, convertTool]) {
    expect(spec, tool.name).toContain(`**說明（給呼叫端）**：${tool.description}\n`);
  }
});

test('線上顯示的版本和 package.json 一致', () => {
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  expect(SERVER_INFO.version).toBe(version);
  // 上線後自動發布 Release，說明從這裡來
  const sections = readFileSync('CHANGELOG.md', 'utf8').split(/^## /m);
  const notes = sections.find((section) => section.startsWith(`${version}\n`));
  expect(notes).toMatch(/^.+\n\n教育部資料版本：moe@\d{4}-\d\d-\d\d\n\n- /);
});

test('登錄到 MCP 官方登錄處的資料（server.json）和這一版一致', () => {
  const listing = JSON.parse(readFileSync('server.json', 'utf8'));
  const { version } = JSON.parse(readFileSync('package.json', 'utf8')) as { version: string };
  // 登錄過的版本不能再改內容，所以每一版都要換版本號
  expect(listing.version).toBe(version);
  const origin = /"PUBLIC_ORIGIN": "([^"]+)"/.exec(readFileSync('wrangler.jsonc', 'utf8'))?.[1];
  expect(listing.remotes).toEqual([{ type: 'streamable-http', url: `${origin}/mcp` }]);
  // 名稱的前半段要和 GitHub 帳號一致，登錄處才會收
  expect(`https://github.com/${listing.name.replace(/^io\.github\./, '')}`).toBe(listing.repository.url);
  for (const text of [listing.title, listing.description]) expect(text.length).toBeLessThanOrEqual(100);
  const files = readdirSync('site');
  for (const url of [listing.websiteUrl, ...listing.icons.map((icon: { src: string }) => icon.src)]) {
    expect(url.startsWith(`${origin}/`)).toBe(true);
    const name = url.slice(origin?.length).slice(1);
    expect(files).toContain(name.includes('.') ? name : `${name}.html`);
  }
  const png = readFileSync('site/icon.png');
  expect(listing.icons[0].sizes).toEqual([`${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`]);
});
