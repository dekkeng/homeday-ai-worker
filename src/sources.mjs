/** Web addresses in text, without trailing punctuation. */
const URL_RE = /https?:\/\/[^\s"'<>)\]}`]+/g;
export const urlsIn = (text) => [...new Set((String(text || "").match(URL_RE) || []).map((url) => url.replace(/[.,;:!?]+$/, "")))];

/**
 * Checks addresses an answer cites by opening them (for an engine that does not say which pages its search
 * returned): the ones that answer below 400 count as seen. At most 30, 5 at a time, 8 seconds each.
 */
export async function verifyUrls(urls, fetcher = fetch) {
  const list = [...new Set(urls)].slice(0, 30);
  const ok = [];
  let next = 0;
  const one = async () => {
    while (next < list.length) {
      const url = list[next++];
      try {
        let response = await fetcher(url, { method: "HEAD", redirect: "follow", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0 homeday-ai-worker" } });
        if (response.status === 405 || response.status === 403) response = await fetcher(url, { method: "GET", redirect: "follow", signal: AbortSignal.timeout(8000), headers: { "User-Agent": "Mozilla/5.0 homeday-ai-worker" } });
        if (response.status < 400) ok.push(url);
      } catch { /* not reachable: not counted */ }
    }
  };
  await Promise.all(Array.from({ length: Math.min(5, list.length) }, one));
  return ok;
}
