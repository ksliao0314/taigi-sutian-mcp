/** 辭典沒有收的詞怎麼唸：教育部別的地方的唸法，和人名、專有名詞的文讀。規格：docs/05-tools.md 第 1 節 */
import { annotateHan } from '../core/annotate.ts';
import type { ExtEntry, OfficialReading } from '../core/extended.ts';
import { type ProperName, properName } from '../core/names.ts';
import { searchKey, stripHanMarks } from '../core/text.ts';
import { type WholeWord, wholeWords } from '../core/whole.ts';
import { formatReading } from './format.ts';
import type { ToolContext } from './tool.ts';

const WHERE = { entry: '詞條', term: '學科術語', example: '例句' } as const;
/** 一次最多說明幾個詞 */
const WORDS = 3;
/** 標音的文字比較長，可以多說明幾個 */
const WHOLE_WORDS = 20;

/**
 * 擴充詞庫的詞，教育部自己的文字裡怎麼唸。擴充詞庫的讀音常和教育部不同：
 * iTaigi 的「斷層」是 tn̄g-tsân，教育部的「斷層海岸」唸 tuān-tsân
 */
export function officialSpoken(words: readonly ExtEntry[], entryUrlTemplate: string): string {
  const cite = ([tl, times, where, kind, id]: OfficialReading) => {
    const url = id === null ? '' : ` ${entryUrlTemplate.replace('{id}', String(id))} `;
    return `${tl}（教育部${WHERE[kind]}「${stripHanMarks(where)}」${url}${times > 1 ? `等 ${times} 處` : ''}）`;
  };
  const byHan = Map.groupBy(words, ({ han }) => searchKey(han));
  const notes = [...byHan.values()].flatMap((same) => {
    const [word] = same;
    const official = word?.official ?? [];
    if (!word || official.length === 0) return [];
    const others = new Set(same.flatMap(({ readings }) => readings.map(({ tl }) => tl)));
    const spoken = new Set(official.map(([tl]) => soundKey(tl)));
    const wrong = [...others].filter((tl) => !spoken.has(soundKey(tl)));
    const unsure = wrong.length > 0 ? `其他辭典標的 ${wrong.join('、')} 和教育部的讀音不同。` : '';
    return [`「${word.han}」的讀音請照教育部的：${official.map(cite).join('、')}。${unsure}`];
  });
  return notes.slice(0, WORDS).join('');
}

/**
 * 標音的文字裡，整個詞的唸法和逐段標的不同的詞（src/core/whole.ts）。
 * 地名不是教育部的資料，也只有當地名時才那樣唸，所以分開說
 */
export function wholeSpoken(
  words: readonly WholeWord[],
  entryUrlTemplate: string,
  spell: (tl: string) => string = (tl) => tl,
): string {
  const shown = words.slice(0, WHOLE_WORDS);
  const cite = ({ kind, where, entryId }: WholeWord) => {
    const url = entryId === null ? '' : ` ${entryUrlTemplate.replace('{id}', String(entryId))} `;
    return kind === 'place' ? '' : `（教育部${WHERE[kind]}${where && `「${where}」`}${url}）`;
  };
  const list = (isPlace: boolean) =>
    shown
      .filter(({ kind }) => (kind === 'place') === isPlace)
      .map((word) => `「${word.han}」${spell(word.tl)}${cite(word)}`)
      .join('、');
  const official = list(false);
  const places = list(true);
  const rest =
    words.length > shown.length ? `還有 ${words.length - shown.length} 個詞沒有列，請分段送。` : '';
  return (
    (official && `這些詞要照整個詞唸，和逐字標的不同，請改成教育部的文字裡的唸法：${official}。`) +
    (places && `如果是地名，照地名的唸法（出自台灣地名的讀音資料，不是教育部的）：${places}。`) +
    rest
  );
}

const soundKey = (tl: string) =>
  tl
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\s-]+/g, '-');

/** 短的漢字可能是人名或專有名詞時，文讀的唸法；不像、或和標音的結果相同時是空的 */
export function properSpoken(
  { lexicon }: Pick<ToolContext, 'lexicon'>,
  text: string,
  spell: (tl: string) => string = (tl) => tl,
): string {
  if (!/^\p{Script=Han}+$/u.test(text.trim())) return '';
  const { lines } = annotateHan(lexicon, text.trim());
  const name = lines.length === 1 ? properName(lexicon, lines[0] ?? []) : null;
  return name ? explain(name, spell) : '';
}

/** 查的詞辭典沒有收，別處有整個詞的唸法時 */
export function unlistedSpoken({ lexicon, entryUrlTemplate }: ToolContext, query: string): string {
  const han = query.trim();
  const { words } = wholeWords(lexicon, han, annotateHan(lexicon, han));
  return wholeSpoken(
    words.filter((word) => word.han === han),
    entryUrlTemplate,
  );
}

function explain({ kind, parts }: ProperName, spell: (tl: string) => string): string {
  const shown = parts
    .map(({ han, tl, register, isSurname }) =>
      isSurname
        ? `${han} ${spell(tl)}（辭典附錄的姓氏）`
        : `${han} ${formatReading({ tl: tl.split('／').map(spell).join('／'), register, note: null })}`,
    )
    .join('＋');
  return kind === 'person'
    ? `如果是人名：姓照辭典附錄的讀音，名字通常唸文讀，是${shown}。`
    : `如果是專有名詞：廟名這一類多半唸文讀，照文讀是${shown}；地名和術語文讀、白讀都有，不確定時請照實說。`;
}
