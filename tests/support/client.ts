/** 透過 MCP 協定呼叫工具的測試用連線。以 vitest.worker.config.ts 執行時，改連本機執行環境裡的雲端版。 */
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { inject } from 'vitest';
import { createServer, DEFAULT_ENTRY_URL } from '../../src/mcp/server.ts';
import type { ToolEvent } from '../../src/mcp/tool.ts';
import { openSqliteStore } from '../../src/store/sqlite.ts';
import type { DictStore } from '../../src/store/types.ts';
import { loadExtended, loadLexicon } from './lexicon.ts';
import { sender } from './worker.ts';

export interface ToolReply {
  isError: boolean;
  text: string;
  // biome-ignore lint/suspicious/noExplicitAny: 測試直接取用各工具的輸出欄位
  data: any;
}

/** 正在測雲端版。雲端版的資料與設定是固定的，換資料來源的測試只在本機版跑 */
export const onWorker = inject('workerUrl') !== undefined;

/** 直接在行程內建立伺服器，不經過網路 */
export async function connectTo(store: DictStore, { extended = true, record }: Options = {}) {
  const context = {
    store,
    lexicon: loadLexicon(),
    extended: extended ? loadExtended() : null,
    entryUrlTemplate: DEFAULT_ENTRY_URL,
    ...(record && { record }),
  };
  const handler = createMcpHandler(() => createServer(context), { responseMode: 'json' });
  return open(
    new StreamableHTTPClientTransport(new URL('http://test.local/mcp'), {
      fetch: (url, init) => handler.fetch(new Request(url, init)),
    }),
    () => handler.close(),
  );
}
interface Options {
  extended?: boolean;
  record?: (event: ToolEvent) => void;
}

/** 目前要測的版本，用完整的資料 */
export async function connect() {
  const url = inject('workerUrl');
  if (url === undefined) return connectTo(openSqliteStore(inject('database')));
  const send = sender(url);
  const tokens = inject('workerTokens') ?? [];
  // 輪流用不同的帳號，測試才不會碰到每分鐘的上限
  let next = Math.floor(Math.random() * tokens.length);
  return open(
    new StreamableHTTPClientTransport(new URL('/mcp', url), {
      fetch: (_, init) => {
        const headers = new Headers(init?.headers);
        headers.set('Authorization', `Bearer ${tokens[next++ % tokens.length]}`);
        return send('/mcp', { ...init, headers });
      },
    }),
  );
}

async function open(transport: StreamableHTTPClientTransport, onClose = async () => {}) {
  const client = new Client({ name: 'test', version: '0' }, { versionNegotiation: { mode: 'auto' } });
  await client.connect(transport);
  return {
    client,
    async call(name: string, args: Record<string, unknown>): Promise<ToolReply> {
      const result = await client.callTool({ name, arguments: args });
      const [block] = result.content;
      return {
        isError: result.isError === true,
        text: block?.type === 'text' ? block.text : '',
        data: result.structuredContent,
      };
    },
    async close() {
      await client.close();
      await onClose();
    },
  };
}
