export interface DayRange {
  start: string;
  end: string;
}

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_WORD = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|jun(?:e)?|jul(?:y)?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const SEASONS: Record<string, [number, number]> = { spring: [3, 5], summer: [6, 8], autumn: [9, 11], fall: [9, 11], winter: [12, 14] };

const pad = (n: number) => String(n).padStart(2, "0");
const ymd = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const daysIn = (y: number, m: number) => new Date(Date.UTC(y, m, 0)).getUTCDate();

function monthIndex(word: string): number {
  const w = word.toLowerCase().slice(0, 3);
  return MONTHS.findIndex((m) => m.startsWith(w)) + 1;
}

/** Month `m` may run past 12: month 14 of 2026 is February 2027. */
function monthRange(y: number, from: number, to: number): DayRange {
  const endYear = y + Math.floor((to - 1) / 12);
  const endMonth = ((to - 1) % 12) + 1;
  return { start: ymd(y, from, 1), end: ymd(endYear, endMonth, daysIn(endYear, endMonth)) };
}

/** The span of days a fact's own words name ("in April 2026", "on 2026-03-14", "spring 2025"); null when it names none. */
export function factDates(text: string): DayRange | null {
  const found: DayRange[] = [];
  for (const m of text.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) found.push({ start: m[0], end: m[0] });
  for (const m of text.matchAll(new RegExp(`\\b${MONTH_WORD}\\.? (\\d{1,2})(?:st|nd|rd|th)?,? (\\d{4})\\b`, "gi"))) {
    const day = ymd(Number(m[3]), monthIndex(m[1]!), Number(m[2]));
    found.push({ start: day, end: day });
  }
  for (const m of text.matchAll(new RegExp(`\\b(\\d{1,2}) ${MONTH_WORD}\\.?,? (\\d{4})\\b`, "gi"))) {
    const day = ymd(Number(m[3]), monthIndex(m[2]!), Number(m[1]));
    found.push({ start: day, end: day });
  }
  if (!found.length) {
    for (const m of text.matchAll(new RegExp(`\\b${MONTH_WORD}\\.? (?:of )?(\\d{4})\\b`, "gi"))) {
      const month = monthIndex(m[1]!);
      found.push(monthRange(Number(m[2]), month, month));
    }
  }
  if (!found.length) {
    for (const m of text.matchAll(/\b(spring|summer|autumn|fall|winter)(?: of)? (\d{4})\b/gi)) {
      const [from, to] = SEASONS[m[1]!.toLowerCase()]!;
      found.push(monthRange(Number(m[2]), from, to));
    }
  }
  if (!found.length) {
    for (const m of text.matchAll(/\b(?:in|since|during|of|from|until|by) ((?:19|20)\d{2})\b/gi)) found.push({ start: `${m[1]}-01-01`, end: `${m[1]}-12-31` });
  }
  if (!found.length) return null;
  const valid = found.filter((r) => !Number.isNaN(Date.parse(r.start)) && !Number.isNaN(Date.parse(r.end)));
  if (!valid.length) return null;
  return { start: valid.map((r) => r.start).sort()[0]!, end: valid.map((r) => r.end).sort().at(-1)! };
}

