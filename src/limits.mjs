/** A plan's usage limit, in Claude Code's or Codex's words. */
export const LIMIT_RE = /usage limit|rate.?limit|limit reached|hit your limit|out of (extra )?usage|resets? (at )?\d|try again (in|at)/i;

/**
 * When the plan's limit resets, from the message: "…|1765000000" (seconds), "resets 3pm" / "try again at 3:30 PM"
 * (this computer's clock, the next such time) or "try again in 2 hours 5 minutes". "" when it does not say.
 */
export function resetTime(text, now = new Date()) {
  const epoch = text.match(/\|(\d{10})\b/);
  if (epoch) return new Date(Number(epoch[1]) * 1000).toISOString();
  const span = text.match(/try again in\s+(?:(\d+)\s*(?:days?|d)\s*)?(?:(\d+)\s*(?:hours?|hrs?|h)\s*)?(?:(\d+)\s*(?:minutes?|mins?|m)\b)?/i);
  if (span && (span[1] || span[2] || span[3])) {
    const ms = ((Number(span[1] || 0) * 24 + Number(span[2] || 0)) * 60 + Number(span[3] || 0)) * 60_000;
    return new Date(now.getTime() + ms).toISOString();
  }
  const clock = text.match(/(?:resets?|try again)\s+(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i);
  if (!clock) return "";
  let hour = Number(clock[1]) % 12;
  if (clock[3].toLowerCase() === "pm") hour += 12;
  const at = new Date(now);
  at.setHours(hour, Number(clock[2] || 0), 0, 0);
  if (at.getTime() <= now.getTime()) at.setDate(at.getDate() + 1);
  return at.toISOString();
}
