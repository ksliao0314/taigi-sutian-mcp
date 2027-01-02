/**
 * 從純文字、SRT、WebVTT 取出要檢查的文字與位置。規格：docs/05-tools.md 第 4 節「字幕檔」。
 * 時間碼、序號、檔頭、註解與行內標籤都不會出現在結果裡。
 */

export type TextFormat = 'plain' | 'srt' | 'vtt';

/** 一行文字。位置都從 1 起算，「第幾個字」以原始那一行的字元計。 */
export interface TextLine {
  /** 第幾句字幕；純文字是 null */
  cue: number | null;
  /** 句內第幾行；純文字是全文的行號 */
  line: number;
  /** 去掉行內標籤之後的字元 */
  chars: string[];
  /** 每個字元在原始那一行的位置；沒有標籤時是 null，位置就是索引加 1 */
  columns: number[] | null;
}

export interface ParsedText {
  format: TextFormat;
  /** 字幕句數；純文字是 0 */
  cues: number;
  /** 有內容的文字行 */
  lines: TextLine[];
}

/** 時間碼行。只認開頭的時間與箭頭，後半與設定值不管，寫壞了也不會被當成字幕文字 */
const TIMING = /^\s*\d+:[\d:.,\s]*-->/;
/** 自動判斷時看前幾行 */
const DETECT_LINES = 20;
const INDEX = /^\s*\d+\s*$/;
/** WebVTT 裡整塊略過的區塊 */
const VTT_BLOCK = /^(NOTE|STYLE|REGION)(\s|$)/;
/** 從網頁複製來的文字裡看不見的字元，夾在詞的中間就認不出那個詞 */
const INVISIBLE = /[\u200b\u200c\u2060\ufeff]/g;
/** 看不見的字元，以及行內標籤：<i>、</font>、<v 名字>、<00:00:01.000>、{\an8}。「<笑>」這類不是標籤 */
const TAG = /[\u200b\u200c\u2060\ufeff]|<\/?[a-zA-Z][^<>]*>|<\d[\d:.,]*>|<\/>|\{\\[^{}]*\}/g;

export function parseText(text: string, format: TextFormat | 'auto'): ParsedText {
  // 一份文字裡同一個字會出現幾百、幾萬次，共用一個字串：三十萬字的文字少佔好幾 MB，查表也比較快
  const known = new Map<string, string>();
  const shared = (char: string): string => {
    const same = known.get(char);
    if (same === undefined) known.set(char, char);
    return same ?? char;
  };
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  const detected = format === 'auto' ? detect(lines) : format;
  // 說是字幕檔、卻沒有一行時間碼：多半是只送了文字行，照純文字檢查，不能說「沒有找到」
  const resolved = lines.some((line) => TIMING.test(line)) ? detected : 'plain';
  if (resolved === 'plain') {
    const content = lines.flatMap((line, i) =>
      line.trim() ? [toLine(null, i + 1, line, false, shared)] : [],
    );
    return { format: resolved, cues: 0, lines: content };
  }

  const vtt = resolved === 'vtt';
  /** 序號或字幕代號：後面緊接著時間碼 */
  const isLabel = (i: number, startsBlock: boolean): boolean => {
    let next = i + 1;
    if (INDEX.test(lines[i] ?? '')) while (next < lines.length && lines[next]?.trim() === '') next++;
    else if (!vtt || !startsBlock) return false;
    return TIMING.test(lines[next] ?? '');
  };

  const content: TextLine[] = [];
  let cue = 0;
  let lineInCue = 0;
  let startsBlock = true;
  let skipping = false;
  lines.forEach((line, i) => {
    if (TIMING.test(line)) {
      cue++;
      lineInCue = 0;
      startsBlock = false;
      skipping = false;
      return;
    }
    if (line.trim() === '') {
      startsBlock = true;
      skipping = false;
      return;
    }
    const first = startsBlock;
    startsBlock = false;
    if (vtt && first && VTT_BLOCK.test(line)) skipping = true;
    // 第一個時間碼之前是檔頭。句子中間多了空行時，後面的文字仍算同一句，免得漏檢查
    if (skipping || cue === 0 || isLabel(i, first)) return;
    content.push(toLine(cue, ++lineInCue, line, true, shared));
  });
  return { format: resolved, cues: cue, lines: content };
}

function detect(lines: readonly string[]): TextFormat {
  if (/^WEBVTT(\s|$)/.test(lines.find((l) => l.trim() !== '') ?? '')) return 'vtt';
  return lines.slice(0, DETECT_LINES).some((l) => TIMING.test(l)) ? 'srt' : 'plain';
}

function toLine(
  cue: number | null,
  line: number,
  raw: string,
  stripTags: boolean,
  shared: (char: string) => string,
): TextLine {
  const tags = [...raw.matchAll(stripTags ? TAG : INVISIBLE)];
  if (tags.length === 0) return { cue, line, chars: Array.from(raw, shared), columns: null };
  const chars: string[] = [];
  const columns: number[] = [];
  let column = 0;
  let at = 0;
  for (const tag of [...tags, { 0: '', index: raw.length }]) {
    for (const char of raw.slice(at, tag.index)) {
      chars.push(shared(char));
      columns.push(++column);
    }
    column += [...tag[0]].length;
    at = tag.index + tag[0].length;
  }
  return { cue, line, chars, columns };
}

/** 第 index 個字元在原始那一行的位置，從 1 起算 */
export function columnOf(line: TextLine, index: number): number {
  return line.columns?.[index] ?? index + 1;
}
