/** 讀取 OpenDocument 試算表。行為與 reference/ods.py 一致。 */
import { strFromU8, unzipSync } from 'fflate';
import { SaxesParser } from 'saxes';

export type Row = Record<string, string>;

/** 回傳「工作表名稱 → 各列」；第一列當欄名，空儲存格為空字串。 */
export function readOds(bytes: Uint8Array): Map<string, Row[]> {
  const content = unzipSync(bytes, { filter: (f) => f.name === 'content.xml' })['content.xml'];
  if (!content) throw new Error('ods 裡沒有 content.xml');

  const sheets = new Map<string, Row[]>();
  let rows: Row[] = [];
  let header: string[] | null = null;
  let cells: string[] = [];
  let paragraphs: string[] = [];
  let text = '';
  let repeat = 1;
  let officeValue: string | null = null;
  let inCell = false;
  let paragraphDepth = 0;

  const parser = new SaxesParser();
  parser.on('error', (e) => {
    throw e;
  });
  parser.on('opentag', ({ name, attributes }) => {
    const attr = (key: string): string | undefined => attributes[key];
    switch (name) {
      case 'table:table':
        rows = [];
        header = null;
        sheets.set(attr('table:name') ?? '', rows);
        break;
      case 'table:table-row':
        cells = [];
        break;
      case 'table:table-cell':
      case 'table:covered-table-cell':
        inCell = true;
        paragraphs = [];
        repeat = Number(attr('table:number-columns-repeated') ?? '1');
        officeValue = attr('office:value') ?? null;
        break;
      case 'text:p':
        if (inCell && paragraphDepth++ === 0) text = '';
        break;
      case 'text:s':
        text += ' '.repeat(Number(attr('text:c') ?? '1'));
        break;
      case 'text:line-break':
        text += '\n';
        break;
      case 'text:tab':
        text += '\t';
        break;
    }
  });
  parser.on('text', (t) => {
    if (paragraphDepth > 0) text += t;
  });
  parser.on('closetag', ({ name }) => {
    if (name === 'text:p' && inCell) {
      if (--paragraphDepth === 0) paragraphs.push(text);
    } else if (name === 'table:table-cell' || name === 'table:covered-table-cell') {
      let value = paragraphs.join('\n');
      // 數值儲存格可能只有屬性值，沒有文字節點
      if (value === '' && officeValue !== null) value = officeValue.replace(/\.0$/, '');
      // 行尾的大量重複空格略過
      if (value !== '' || repeat < 50) for (let i = 0; i < repeat; i++) cells.push(value);
      inCell = false;
    } else if (name === 'table:table-row') {
      while (cells.length > 0 && cells.at(-1) === '') cells.pop();
      if (cells.length === 0) return;
      if (!header) header = cells;
      else rows.push(Object.fromEntries(header.map((h, i) => [h, cells[i] ?? ''])));
    }
  });
  parser.write(strFromU8(content)).close();
  return sheets;
}
