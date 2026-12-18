export function parseSince(value: string, now = Date.now()): number | null {
  const text = value.trim().toLowerCase();
  if (!text) return null;
  const span = /^(\d{1,4})\s*([hdw])$/.exec(text);
  if (span) {
    const unit = span[2] === "h" ? 3_600_000 : span[2] === "d" ? 86_400_000 : 7 * 86_400_000;
    return now - Number(span[1]) * unit;
  }
  if (text === "today" || text === "yesterday") {
    const day = new Date(now);
    day.setHours(0, 0, 0, 0);
    if (text === "yesterday") day.setDate(day.getDate() - 1);
    return day.getTime();
  }
  if (/^\d{12,}$/.test(text)) return Number(text);
  // A bare YYYY-MM-DD is the one form Date.parse reads as UTC midnight; read it as the local day's start.
  const parsed = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T00:00` : value.trim());
  return Number.isFinite(parsed) ? parsed : null;
}

const WHOLE_DAY = /^(?:today|yesterday|\d{4}-\d{2}-\d{2})$/;

/** A form naming a day means its last instant, so `since` and `until` on one day span the whole day. */
export function parseUntil(value: string, now = Date.now()): number | null {
  const at = parseSince(value, now);
  if (at === null || !WHOLE_DAY.test(value.trim().toLowerCase())) return at;
  const end = new Date(at);
  end.setHours(23, 59, 59, 999);
  return end.getTime();
}
