/** 擴充詞庫的華語欄就是這個寫法，而且它的台語和某個教育部詞條的漢字、讀音都相同（剉冰 → 礤冰）。規格：docs/05-tools.md 第 1 節。 */
import { mandarinKey, stripHanMarks } from '../core/text.ts';
import type { ToolContext } from './tool.ts';

/** 最多列幾個詞條 */
const MAX_LINKED = 5;

export interface Linked {
  /** 教育部詞條的編號，不重複 */
  ids: number[];
  /** 依據是哪個來源。對應關係是它整理的，不是教育部，所以一定要寫明 */
  evidence: string;
}

/** 擴充詞庫把這個華語寫法對到哪些教育部詞條；沒有時是 null */
export async function linkedEntries({ store, lexicon }: ToolContext, query: string): Promise<Linked | null> {
  const [hits, { sources }] = await Promise.all([
    store.findExtended('mandarin', mandarinKey(query)),
    store.meta(),
  ]);
  const links = hits.flatMap(({ moeEntryId, sourceId }) => {
    const owner = moeEntryId === null ? undefined : lexicon.indexOf(moeEntryId);
    const source = sources.get(sourceId);
    if (moeEntryId === null || owner === undefined || !source || source.isMoe) return [];
    return [{ id: moeEntryId, han: stripHanMarks(lexicon.entry(owner).han), source }];
  });
  const ids = [...new Set(links.map(({ id }) => id))].slice(0, MAX_LINKED);
  if (ids.length === 0) return null;
  const listed = links.filter(({ id }) => ids.includes(id));
  const words = [...new Set(listed.map(({ han }) => `「${han}」`))].join('');
  const from = [
    ...new Set(listed.map(({ source }) => `${source.name}（${source.license}）${source.upstream}`)),
  ];
  return {
    ids,
    evidence: `擴充詞庫把「${query}」對到教育部詞條${words}，這個對應不是教育部整理的，請確認意思相符再用。出自${from.join('、')} 。`,
  };
}
