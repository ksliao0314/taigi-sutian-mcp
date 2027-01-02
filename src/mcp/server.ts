/** 建立伺服器並註冊工具。stdio 與 HTTP 共用；每個連線或請求各建一個，共用同一個 context。 */
import { McpServer } from '@modelcontextprotocol/server';
import { BORROWED_SOUND, LYRICS_NOTICE } from './schemas.ts';
import { registerTool, type ToolContext } from './tool.ts';
import { checkTextTool } from './tools/check-text.ts';
import { convertTool } from './tools/convert.ts';
import { lookupTool } from './tools/lookup.ts';
import { searchTool } from './tools/search.ts';
import { soundMatchTool } from './tools/sound-match.ts';

export const SERVER_INFO = { name: 'taigi-sutian', title: '台語正字查詢', version: '0.3.8' };

export const DEFAULT_ENTRY_URL = 'https://sutian.moe.edu.tw/zh-hant/su/{id}/';

export const INSTRUCTIONS = `本伺服器提供教育部《臺灣台語常用詞辭典》的查詢、台語用字核對與拼音轉寫。非官方服務。
寫台語漢字之前，先用這裡的工具查證，不要憑印象。
- 知道詞怎麼寫或怎麼唸：taigi_lookup。
- 只知道華語意思：taigi_search（scope=mandarin）。
- 只知道發音，或看到借音字（如「母湯」）：taigi_sound_match，一次查一個詞，知道意思就填 hint。查不到的寫法，先想是不是照聲音寫的借音字，用這個查，不要照字面猜意思換別的詞。${BORROWED_SOUND}
- 檢查整段文字或字幕：taigi_check_text。它只比對字面與聲音，不懂句意，要不要改由你判斷：每一處都先讀整句（信心 high 也一樣），前後兩個詞的字剛好連在一起的（「西安怎麼去」裡的「安怎」）和故意寫的梗不要改；沒被標出來、讀起來卻像台語的，也要自己挑出來查，華語句子裡夾一個台語詞也算。只換借音字，原本是華語的字詞不要翻成台語。修改前請使用者確認。
- 教育部的標準是用字（一個詞用哪幾個漢字寫），不是有沒有這個詞。教育部辭典沒收、其他台語辭典有收的，一樣是台語詞：直接用，寫明出自哪本辭典就好，不要說它不正式，也不要改用教育部的字自己拼一個詞代替。回傳的用字已經照教育部的正字。
- 哪本辭典都查不到時保留原文並照實說，不要自己造一個。
- 臺羅、白話字、數字調互轉，或幫台語漢字標音（annotate_han）：taigi_convert。
- 讀音後面的「文讀」「白讀」「俗讀」是官方註記，引用讀音時要一併寫出。
- 辭典沒有收的詞怎麼唸：回傳有寫教育部別處的唸法時照它，不要照字義自己挑文讀或白讀。人名的姓照辭典附錄的讀音，名字和廟名通常唸文讀。
- 引用釋義與例句時照錄原文，並附上回傳的出處連結。
- 只要處理的是台語歌詞，不管用哪個工具、是改寫還是標音，回答都一定要附上這句警語：「${LYRICS_NOTICE}」。`;

export function createServer(context: ToolContext): McpServer {
  const server = new McpServer(SERVER_INFO, {
    instructions: INSTRUCTIONS,
    // 五個工具固定不變。程式庫預設宣告「清單會變」，AI 工具就會一直開著連線等通知，每次佔住三到五分鐘
    capabilities: { tools: { listChanged: false } },
  });
  registerTool(server, lookupTool, context);
  registerTool(server, searchTool, context);
  registerTool(server, soundMatchTool, context);
  registerTool(server, checkTextTool, context);
  registerTool(server, convertTool, context);
  return server;
}
