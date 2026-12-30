/** npm run deploy 之前自動執行：缺了建置產物或設定就停下來。 */
import { existsSync, readFileSync } from 'node:fs';

const problems: string[] = [];
if (!existsSync('build/site/index.html')) problems.push('沒有建置產物。請先執行 npm run data:build。');
const config = readFileSync('wrangler.jsonc', 'utf8');
if (/"0{8}-?(0{4}-?){3}0{12}"/.test(config)) {
  problems.push('wrangler.jsonc 還有 database_id 或 KV 的 id 沒有填。');
}
if (/"GOOGLE_CLIENT_ID": ""/.test(config)) problems.push('wrangler.jsonc 還沒有填 GOOGLE_CLIENT_ID。');
if (problems.length > 0) {
  console.error(`還不能部署：\n${problems.map((p) => `- ${p}`).join('\n')}\n步驟見 docs/10-deploy.md。`);
  process.exit(1);
}
