/*
 * A connection key: what an app's "Homeday AI Worker" menu shows once, and `homeday-ai-worker add` takes.
 *   hdw1.<base64url of {"u": endpoint URL, "t": secret token, "n": app name}>
 * The token alone is the secret: the app keeps only its hash, and every call carries it as a Bearer token.
 */
export function makeKey({ url, token, name }) {
  return `hdw1.${Buffer.from(JSON.stringify({ u: url, t: token, n: name || "" }), "utf8").toString("base64url")}`;
}

export function parseKey(key) {
  const text = String(key || "").trim();
  const match = text.match(/^hdw1\.([A-Za-z0-9_-]+)$/);
  if (!match) throw new Error("คีย์ไม่ถูกต้อง: ต้องขึ้นต้นด้วย hdw1. (คัดลอกจากเมนู Homeday AI Worker ในระบบ)");
  let data;
  try { data = JSON.parse(Buffer.from(match[1], "base64url").toString("utf8")); } catch { throw new Error("คีย์ไม่ถูกต้อง: อ่านไม่ได้"); }
  const url = String(data?.u || "");
  const token = String(data?.t || "");
  if (!/^https?:\/\/[^\s]+$/.test(url)) throw new Error("คีย์ไม่ถูกต้อง: ไม่มีที่อยู่ของระบบ");
  if (url.startsWith("http://") && !/^http:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?\//.test(url)) throw new Error("คีย์ไม่ถูกต้อง: ระบบต้องใช้ https");
  if (token.length < 20) throw new Error("คีย์ไม่ถูกต้อง: ไม่มี token");
  return { url, token, name: String(data?.n || "").slice(0, 80) };
}
