/**
 * 健康檢查實際做的事：照查詢會走的路走一次，不經過任何使用者內容。
 *
 * 取對照表的第一列（詞表），到辭典資料庫讀它的正字那一筆，詞目要相同；再到帳號資料庫讀一列。
 * 這樣才分得出三種故障：詞表載不起來、辭典資料庫查不到或和詞表不是同一份資料、帳號資料庫不能用。
 */
import type { Lexicon } from './core/lexicon.ts';
import { searchKey } from './core/text.ts';
import type { DictStore } from './store/types.ts';

export type HealthPart = 'lexicon' | 'dictionary' | 'accounts';

export interface HealthDeps {
  /** 還沒載入的話，這時候才載入 */
  lexicon(): Lexicon;
  store: Pick<DictStore, 'meta' | 'getEntries'>;
  pingAccounts(): Promise<unknown>;
}

export async function checkHealth(
  deps: HealthDeps,
): Promise<{ dataVersion: string } | { failed: HealthPart }> {
  let part: HealthPart = 'lexicon';
  try {
    const [variant] = deps.lexicon().variants.values();
    const target = variant?.targets[0];
    if (!target) throw new Error('empty lexicon');
    part = 'dictionary';
    const [{ dataVersion }, [entry]] = await Promise.all([
      deps.store.meta(),
      deps.store.getEntries([target.entryId]),
    ]);
    if (!entry || searchKey(entry.han) !== searchKey(target.han)) throw new Error('data mismatch');
    part = 'accounts';
    await deps.pingAccounts();
    return { dataVersion };
  } catch {
    return { failed: part };
  }
}
