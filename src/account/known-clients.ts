/** 常見的幾家 AI 工具。任意網址都能自稱是一個 AI 工具，只有這幾家不必另外限制次數 */
const KNOWN_CLIENTS = /(^|\.)(claude\.ai|claude\.com|chatgpt\.com|openai\.com)$/;
const LOOPBACK = /^(localhost|127(\.\d+){3}|\[::1\])$/;

export function isKnownClient(url: string): boolean {
  const { protocol, hostname } = parse(url) ?? {};
  return protocol === 'https:' && KNOWN_CLIENTS.test(hostname ?? '');
}

/** 交給這台電腦上的程式：本機位址，或程式自己登記的網址開頭（如 cursor://） */
export function isOwnComputer(url: string): boolean {
  const { protocol, hostname } = parse(url) ?? {};
  if (protocol === undefined) return false;
  return /^https?:$/.test(protocol) ? LOOPBACK.test(hostname ?? '') : true;
}

function parse(url: string): URL | null {
  try {
    return new URL(url);
  } catch {
    return null;
  }
}
