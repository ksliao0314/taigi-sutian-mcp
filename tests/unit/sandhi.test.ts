/** 連讀變調的規則：docs/03-romanization.md 第 9 節。例子是教育部辭典〈臺羅標注說明〉與《學拼音有撇步》舉的 */
import { describe, expect, test } from 'vitest';
import { piecesOf, speak } from '../../src/core/sandhi.ts';

const spoken = (text: string) => speak(piecesOf(text)).text;

describe('前字變調、後字本調', () => {
  test.each([
    ['sim-kuann', 'sīm-kuann'],
    ['sió-tī', 'sio-tī'],
    ['sè-kan', 'sé-kan'],
    ['tshut-miâ', 'tshu̍t-miâ'],
    ['thih-bé', 'thí-bé'],
    ['lâi-óng', 'lāi-óng'],
    ['guā-kháu', 'guà-kháu'],
    ['bo̍k-kue', 'bok-kue'],
    ['gue̍h-niû', 'guè-niû'],
  ])('%s → %s', (base, changed) => expect(spoken(base)).toBe(changed));

  test('沒有停頓的幾個詞連在一起變', () => expect(spoken('guá beh khì')).toBe('gua be khì'));

  test.each([
    ['標點', 'sim-kuann, sim-kuann', 'sīm-kuann, sīm-kuann'],
    ['斜線', 'a-bú / kin-á-ji̍t / lâi', 'ā-bú / kīn-a-ji̍t / lâi'],
    ['換行', 'guá\nlí', 'guá\nlí'],
  ])('%s是停頓', (_, base, changed) => expect(spoken(base)).toBe(changed));
});

describe('特別的規則', () => {
  test.each([
    ['仔前', 'sun-á', 'sūn-á'],
    ['仔前', 'í-á', 'i-á'],
    ['仔前', 'tàn-á', 'tan-á'],
    ['仔前', 'tik-á', 'ti̍k-á'],
    ['仔前', 'hio̍h-á', 'hiō-á'],
    ['仔前', 'phīnn-á', 'phīnn-á'],
    ['三連音', 'kim-kim-kim', 'ki̋m-kīm-kim'],
    ['三連音：第 2、3、4 聲照一般的規則', 'suí-suí-suí', 'sui-sui-suí'],
    ['再變調', 'beh khì', 'be khì'],
    ['再變調', 'koh lâi', 'ko lâi'],
    ['例外：而且', 'jî-tshiánn', 'jì-tshiánn'],
    ['輕聲前唸本調，輕聲不變', 'āu--ji̍t', 'āu--ji̍t'],
    ['輕聲前唸本調，輕聲不變', 'tsáu--tshut-khì', 'tsáu--tshut-khì'],
    ['輕聲前唸本調，輕聲不變', 'tsia̍h-pá --ah', 'tsià-pá --ah'],
  ])('%s：%s → %s', (_, base, changed) => expect(spoken(base)).toBe(changed));
});

test('大小寫、標點和不是拼音的字原樣保留', () => {
  expect(spoken('Tâi-pak tshī, OK!')).toBe('Tāi-pa̍k tshī, OK!');
  expect(spoken('「天」sim-kuann')).toBe('「天」sīm-kuann');
  expect(spoken('')).toBe('');
});
