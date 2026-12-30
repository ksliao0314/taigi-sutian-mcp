/**
 * 拆解官方檔「羅馬字」欄：一格可並列多個讀法，讀法後可有漢字說明。
 * 文白註記寫在整格最前面，涵蓋同一格的全部讀法：【白】hué/hé 的兩個讀法都是白讀，
 * 官網也是把「白」標在整組讀音前面（例：詞目 1211「火」）。
 */

export interface RawReading {
  /** 拼音原文，不含註記與說明 */
  tl: string;
  /** 註記：文、白、俗；沒有則為空字串 */
  register: string;
  /** 讀法後面的漢字說明，如 Báng-kah(艋舺) 的「艋舺」 */
  note: string | null;
}

export function splitReadings(field: string): RawReading[] {
  const out: RawReading[] = [];
  let register = '';
  for (const part of field.split(/[/、]/)) {
    const marks = /^\s*((?:【[^】]*】)*)/.exec(part)?.[0] ?? '';
    if (marks) register = [...marks.matchAll(/【([^】]*)】/g)].map((m) => m[1]).join('');
    let tl = part.slice(marks.length).trim();
    let note: string | null = null;
    // 括號裡是漢字才是說明；siang-ko(-á) 的括號是可省略的音節，屬於拼音
    const tail = /[(（](\p{Script=Han}+)[)）]$/u.exec(tl);
    if (tail) {
      note = tail[1] ?? null;
      tl = tl.slice(0, tail.index).trim();
    }
    if (tl) out.push({ tl, register, note });
  }
  return out;
}
