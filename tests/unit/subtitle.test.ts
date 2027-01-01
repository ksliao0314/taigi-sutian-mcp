import { describe, expect, test } from 'vitest';
import { columnOf, parseText, type TextFormat } from '../../src/core/subtitle.ts';

/** 每行寫成「句:行 文字」 */
const parse = (text: string, format: TextFormat | 'auto' = 'auto') => {
  const { format: found, cues, lines } = parseText(text, format);
  return { format: found, cues, lines: lines.map((l) => `${l.cue ?? '-'}:${l.line} ${l.chars.join('')}`) };
};

const SRT = `1
00:00:01,000 --> 00:00:03,000
這樣真的母湯

2
00:00:03,500 --> 00:00:05,000
拍謝
打擾了
`;
const SRT_LINES = ['1:1 這樣真的母湯', '2:1 拍謝', '2:2 打擾了'];

describe('自動判斷格式', () => {
  test('有時間碼是字幕檔，有 WEBVTT 檔頭是 WebVTT，其餘是純文字', () => {
    expect(parse(SRT).format).toBe('srt');
    expect(parse('00:01.000 --> 00:02.000\n母湯').format).toBe('srt');
    expect(parse('WEBVTT\n\n00:01.000 --> 00:02.000\n母湯').format).toBe('vtt');
    expect(parse('會議 10:30 --> 改到下午').format).toBe('plain');
    expect(parse('').format).toBe('plain');
  });

  test('只看前 20 行', () => {
    const timing = '00:00:01,000 --> 00:00:03,000';
    expect(parse(`${'字\n'.repeat(19)}${timing}`).format).toBe('srt');
    expect(parse(`${'字\n'.repeat(20)}${timing}`).format).toBe('plain');
  });

  test('可以指定格式', () => {
    expect(parse(SRT, 'plain').lines).toHaveLength(7);
  });

  test.each(['srt', 'vtt'] as const)('說是 %s、卻沒有時間碼：當成純文字，不能漏掉', (format) => {
    expect(parse('這樣真的母湯\n拍謝', format)).toEqual({
      format: 'plain',
      cues: 0,
      lines: ['-:1 這樣真的母湯', '-:2 拍謝'],
    });
  });
});

test('純文字：行號是全文的行號，空行略過但仍計數', () => {
  expect(parse('母湯\n\n拍謝')).toEqual({ format: 'plain', cues: 0, lines: ['-:1 母湯', '-:3 拍謝'] });
});

describe('SRT', () => {
  test('句、行的位置', () => {
    expect(parse(SRT)).toEqual({ format: 'srt', cues: 2, lines: SRT_LINES });
  });

  test.each([
    ['檔頭有 BOM', `\ufeff${SRT}`],
    ['Windows 換行', SRT.replaceAll('\n', '\r\n')],
    ['舊 Mac 換行', SRT.replaceAll('\n', '\r')],
    ['缺序號', SRT.replaceAll(/^\d\n/gm, '')],
    ['句與句之間多空行', SRT.replaceAll('\n\n', '\n\n\n\n')],
    ['檔案開頭多空行', `\n\n${SRT}`],
    ['時間碼後面多空行', SRT.replaceAll(/(-->.*)\n/g, '$1\n\n')],
    ['序號與時間碼之間多空行', SRT.replaceAll(/^(\d)\n/gm, '$1\n\n')],
    ['句與句之間沒有空行', SRT.replaceAll('\n\n', '\n')],
    ['同一句的兩行之間多空行', SRT.replace('拍謝\n', '拍謝\n\n')],
    ['結尾沒有換行', SRT.trimEnd()],
    ['時間碼用句點', SRT.replaceAll(/(\d),(\d{3})/g, '$1.$2')],
    ['時間碼沒有毫秒', SRT.replaceAll(/,\d{3}/g, '')],
    ['時間碼後面有座標', SRT.replaceAll(/(-->.*)/g, '$1 X1:100 X2:200')],
  ])('%s：結果相同', (_, text) => {
    expect(parse(text)).toEqual({ format: 'srt', cues: 2, lines: SRT_LINES });
  });

  test('只有數字的字幕不會被當成序號', () => {
    const text = '1\n00:00:01,000 --> 00:00:02,000\n三\n2\n1\n\n2\n00:00:03,000 --> 00:00:04,000\n好';
    expect(parse(text).lines).toEqual(['1:1 三', '1:2 2', '1:3 1', '2:1 好']);
  });
});

describe('WebVTT', () => {
  test('略過檔頭、註解、樣式與字幕代號', () => {
    const text = `WEBVTT - 母湯
Kind: captions

STYLE
::cue { color: red }

NOTE 拍謝
這行也是註解

片頭
00:01.000 --> 00:02.000 align:start
這樣真的母湯

NOTE
凍蒜

00:00:03.500 --> 00:00:05.000
拍謝
打擾了`;
    expect(parse(text)).toEqual({ format: 'vtt', cues: 2, lines: SRT_LINES });
  });
});

describe('行內標籤', () => {
  const only = (line: string, header = '') => {
    const [parsed] = parseText(`${header}00:01.000 --> 00:02.000\n${line}`, 'auto').lines;
    if (!parsed) throw new Error(line);
    return parsed;
  };

  test('標籤與說話者名字略過，位置以原始那一行計', () => {
    const line = only('<v 母湯哥>這樣<i>母湯</i>喔', 'WEBVTT\n\n');
    expect(line.chars.join('')).toBe('這樣母湯喔');
    expect(columnOf(line, 0)).toBe(8);
    expect(columnOf(line, 2)).toBe(13);
    expect(columnOf(line, 4)).toBe(19);
  });

  test('逐字時間標記不會留下來', () => {
    expect(only('母<00:00:01.500>湯', 'WEBVTT\n\n').chars.join('')).toBe('母湯');
  });

  test('SRT 常見的標籤與位置碼', () => {
    expect(only('{\\an8}<font color="#fff">母湯</font>').chars.join('')).toBe('母湯');
    expect(only('<笑>母湯').chars.join('')).toBe('<笑>母湯');
  });

  test('純文字裡的角括號原樣保留', () => {
    expect(parse('a <b> 母湯').lines).toEqual(['-:1 a <b> 母湯']);
  });

  test('罕用字算一個字', () => {
    const line = only('𪜶講母湯');
    expect(line.chars).toHaveLength(4);
    expect(columnOf(line, 2)).toBe(3);
  });
});
