import { host } from "./log.mjs";

/** One call to an app's worker endpoint (PROTOCOL.md): POST JSON with the connection's Bearer token. */
export async function call(connection, action, body = {}) {
  const response = await fetch(connection.url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${connection.token}`, "User-Agent": "homeday-ai-worker" },
    body: JSON.stringify({ action, ...body }),
    redirect: "error",
    signal: AbortSignal.timeout(action === "input" ? 180_000 : 30_000),
  });
  const data = await response.json().catch(() => ({}));
  if (response.status === 401) {
    const error = new Error(data.error || "คีย์ถูกยกเลิกหรือไม่ถูกต้อง");
    error.revoked = true;
    throw error;
  }
  if (!response.ok) throw new Error(data.error || `${host(connection.url)} ตอบกลับ ${response.status}`);
  return data;
}
