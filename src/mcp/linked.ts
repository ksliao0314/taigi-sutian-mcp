/** 擴充詞庫的華語欄就是這個寫法，而且它的台語和某個教育部詞條的漢字、讀音都相同（剉冰 → 礤冰）。規格：docs/05-tools.md 第 1 節。 */
import type { ExtEntry } from '../core/extended.ts';
import { mandarinKey, stripHanMarks } from '../core/text.ts';
import type { ToolContext } from './tool.ts';

/** 最多列幾個詞條 */
const MAX_LINKED = 5;

export interface Linked {
  /** 教育部詞條的編號，不重複 */
  ids: number[];
  /** 教育部沒有收、其他辭典有的說法 */
  words: ExtEntry[];
  /** ids 的依據是哪個來源；沒有 ids 時是空字串。對應關係是它整理的，不是教育部，所以一定要寫明 */
  evidence: string;
}

/** 其他辭典把這個華語寫法對到哪些教育部詞條，或教育部沒有收的詞；都沒有時是 null */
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
  // 同一個寫法只列一次；每個字教育部都有的先列
  const others = hits
    .filter(({ moeEntryId, sourceId }) => moeEntryId === null && sources.get(sourceId)?.isMoe === false)
    .sort((a, b) => Number(a.unlisted.length > 0) - Number(b.unlisted.length > 0));
  const words = [...Map.groupBy(others, ({ han }) => han).values()]
    .flatMap(([first]) => first ?? [])
    .slice(0, MAX_LINKED);
  if (ids.length === 0) return words.length > 0 ? { ids, words, evidence: '' } : null;
  const listed = links.filter(({ id }) => ids.includes(id));
  const names = [...new Set(listed.map(({ han }) => `「${han}」`))].join('');
  const from = [
    ...new Set(listed.map(({ source }) => `${source.name}（${source.license}）${source.upstream}`)),
  ];
  return {
    ids,
    words,
    evidence: `其他台語辭典把「${query}」對到教育部詞條${names}，這個對應不是教育部整理的，請確認意思相符再用。出自${from.join('、')} 。`,
  };
}
