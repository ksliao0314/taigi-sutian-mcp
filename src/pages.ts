/**
 * 說明頁、隱私權說明、圖示等固定的檔案。建置時收進 build/site.json，和程式一起部署，
 * 不用平台的靜態檔服務（docs/09-decisions.md P48）。
 */

export interface PageFile {
  type: string;
  etag: string;
  /** 文字檔 */
  text?: string;
  /** 圖檔 */
  base64?: string;
}

/** 看過頁面的瀏覽器，一年內只用加密連線開這個網址。只限這個網址，不影響同網域的其他網站 */
export const HTTPS_ONLY = 'max-age=31536000';

// no-transform：請 Cloudflare 不要改寫頁面。網域若開了流量分析，平台會自動插入追蹤程式
const HEADERS = {
  'Cache-Control': 'public, max-age=0, must-revalidate, no-transform',
  'Content-Security-Policy':
    "default-src 'none'; style-src 'self'; img-src 'self'; script-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': HTTPS_ONLY,
  'X-Content-Type-Options': 'nosniff',
};

/** 沒有這個檔案時回傳 null */
export function servePage(files: Record<string, PageFile>, request: Request): Response | null {
  const { pathname } = new URL(request.url);
  const headers = new Headers(HEADERS);
  const file = Object.hasOwn(files, pathname) ? files[pathname] : undefined;
  if (!file) {
    // /index.html、/privacy.html、/privacy/ 都帶到正式的網址
    const plain = pathname.replace(/(?:\/index)?\.html$|(?<=.)\/$/, '') || '/';
    if (plain === pathname || !Object.hasOwn(files, plain)) return null;
    headers.set('Location', plain);
    return new Response(null, { status: 307, headers });
  }
  if (request.method !== 'GET' && request.method !== 'HEAD') {
    headers.set('Allow', 'GET, HEAD');
    return new Response(null, { status: 405, headers });
  }
  headers.set('Content-Type', file.type);
  headers.set('ETag', file.etag);
  // 平台壓縮過的回應，瀏覽器帶回來的 ETag 前面會多 W/
  const known = request.headers.get('If-None-Match')?.split(',') ?? [];
  if (known.some((tag) => tag.trim().replace(/^W\//, '') === file.etag)) {
    return new Response(null, { status: 304, headers });
  }
  const body = file.base64 === undefined ? file.text : bytesOf(file.base64);
  return new Response(request.method === 'HEAD' ? null : body, { headers });
}

function bytesOf(base64: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(base64), (char) => char.charCodeAt(0));
}
